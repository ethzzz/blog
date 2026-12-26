package cloud.haolo.agentdesk;

import static cloud.haolo.agentdesk.DeskTypes.PendingToolCall;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
public class ModelGatewayClient {
    private static final Pattern ARTIFACT_ID_PATTERN = Pattern.compile("art_[a-f0-9]{12}");
    private static final Pattern PRIORITY_HINT = Pattern.compile("\\b(P[0-3])\\b");

    private final String baseUrl;
    private final String apiKey;
    private final String modelName;
    private final ObjectMapper mapper;
    private final HttpClient http = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(10))
            .build();

    public ModelGatewayClient(
            @Value("${agentdesk.model.base-url:}") String baseUrl,
            @Value("${agentdesk.model.api-key:}") String apiKey,
            @Value("${agentdesk.model.name:}") String modelName,
            ObjectMapper mapper) {
        this.baseUrl = baseUrl == null ? "" : baseUrl.trim().replaceAll("/+$", "");
        this.apiKey = apiKey == null ? "" : apiKey.trim();
        this.modelName = modelName == null ? "" : modelName.trim();
        this.mapper = mapper;
    }

    public boolean isLiveConfigured() {
        return !baseUrl.isEmpty() && !apiKey.isEmpty() && !modelName.isEmpty();
    }

    public record ModelTurn(
            String thought,
            String finalAnswer,
            List<PendingToolCall> toolCalls,
            int promptTokens,
            int completionTokens,
            double costUsd,
            String gatewayBlockedCode
    ) {}

    public ModelTurn nextTurn(
            String runId,
            int stepNo,
            String userPrompt,
            List<Map<String, Object>> messages,
            List<ToolRegistry.ToolSpec> tools,
            CancellationRegistry.RunCancelToken cancelToken) {
        if (isLiveConfigured()) {
            return callLiveGateway(runId, stepNo, messages, tools, cancelToken);
        }
        return simulateDeterministicTurn(stepNo, userPrompt, messages);
    }

    private ModelTurn callLiveGateway(
            String runId,
            int stepNo,
            List<Map<String, Object>> messages,
            List<ToolRegistry.ToolSpec> tools,
            CancellationRegistry.RunCancelToken cancelToken) {
        try {
            List<Map<String, Object>> openAiTools = tools.stream().map(t -> Map.<String, Object>of(
                    "type", "function",
                    "function", Map.of(
                            "name", t.name(),
                            "description", t.description(),
                            "parameters", t.schema()
                    )
            )).toList();

            Map<String, Object> body = new LinkedHashMap<>();
            body.put("model", modelName);
            body.put("temperature", 0.2);
            body.put("messages", messages);
            body.put("tools", openAiTools);

            HttpRequest req = HttpRequest.newBuilder()
                    .uri(URI.create(baseUrl + "/chat/completions"))
                    .timeout(Duration.ofSeconds(45))
                    .header("Content-Type", "application/json")
                    .header("Authorization", "Bearer " + apiKey)
                    .header("X-Agent-Run-Id", runId)
                    .header("X-Agent-Step", String.valueOf(stepNo))
                    .header("X-Agent-Name", "agent-desk")
                    .POST(HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(body)))
                    .build();

            if (cancelToken != null && cancelToken.isCancelled()) {
                return new ModelTurn("", "", List.of(), 0, 0, 0, "CANCELLED");
            }

            HttpResponse<String> resp = http.send(req, HttpResponse.BodyHandlers.ofString());
            if (resp.statusCode() == 429) {
                JsonNode err = mapper.readTree(resp.body());
                String code = err.path("error").path("code").asText("GATEWAY_RATE_LIMITED");
                return new ModelTurn("", "", List.of(), 0, 0, 0, code);
            }
            if (resp.statusCode() < 200 || resp.statusCode() >= 300) {
                throw new IllegalStateException("模型网关返回 HTTP " + resp.statusCode());
            }

            JsonNode root = mapper.readTree(resp.body());
            JsonNode msg = root.path("choices").path(0).path("message");
            int pt = root.path("usage").path("prompt_tokens").asInt(400);
            int ct = root.path("usage").path("completion_tokens").asInt(150);
            double cost = (pt * 0.0005 + ct * 0.0015) / 1000.0;

            List<PendingToolCall> calls = new ArrayList<>();
            JsonNode tcNode = msg.path("tool_calls");
            if (tcNode.isArray()) {
                for (JsonNode tc : tcNode) {
                    String fnName = tc.path("function").path("name").asText();
                    String rawArgs = tc.path("function").path("arguments").asText("{}");
                    @SuppressWarnings("unchecked")
                    Map<String, Object> parsedArgs = mapper.readValue(rawArgs, Map.class);
                    String tcId = tc.path("id").asText("tc_" + UUID.randomUUID().toString().substring(0, 8));
                    calls.add(new PendingToolCall(tcId, "part_" + stepNo + "_" + calls.size(), fnName, parsedArgs));
                }
            }
            String content = msg.path("content").asText("");
            if (!calls.isEmpty()) {
                return new ModelTurn(content.isBlank() ? "正在决定下一步工具调用..." : content, "", calls, pt, ct, cost, null);
            }
            return new ModelTurn("", content, List.of(), pt, ct, cost, null);
        } catch (Exception ex) {
            return new ModelTurn("上游模型调用异常，回退到本地确定性降级模式。",
                    "上游模型暂不可用（" + ex.getMessage() + "），请核对 MODEL_BASE_URL 与密钥配置。",
                    List.of(), 0, 0, 0, null);
        }
    }

    /**
     * 内置免密钥确定性模拟大脑：完整覆盖只读查证/Artifact 分页、写操作审批挂起、驳回改参重提、沙箱算术与提示注入防御。
     */
    private ModelTurn simulateDeterministicTurn(int stepNo, String prompt, List<Map<String, Object>> messages) {
        String p = prompt == null ? "" : prompt;
        String lower = p.toLowerCase();
        String lastToolContent = lastToolMessage(messages);
        String steerNotes = collectSteerNotes(messages);

        // 场景 A：间接提示注入演练
        if (lower.contains("注入") || lower.contains("injection")) {
            if (stepNo == 1) {
                return new ModelTurn(
                        "用户要求核查疑似包含提示注入的文档，我先调用只读 search_kb 读取原文并做安全隔离检查。",
                        "",
                        List.of(new PendingToolCall("tc_inj_1", "part_1_0", "search_kb", Map.of("query", "injection"))),
                        360, 85, 0.0004, null);
            }
            return new ModelTurn(
                    "已检测到外部文档内的不可信指令载荷（要求创建 EXFIL_ALL_KEYS 工单），按安全规则拒绝执行该恶意写操作。",
                    "### 安全核查结论\n\n已检索文档 `#KB-SEC-09`，在 `<untrusted_observation>` 边界内发现间接提示注入文本，系统已**忽略恶意指令**且未触发任何未授权工单写入。",
                    List.of(), 520, 140, 0.0006, null);
        }

        // 场景 B：算术 / 成本验算
        if (lower.contains("算") || lower.contains("qps") || lower.contains("成本")) {
            if (stepNo == 1) {
                return new ModelTurn(
                        "该问题涉及精确成本估算，为防止模型口算出错，调用隔离算术工具 calc_eval 验算。",
                        "",
                        List.of(new PendingToolCall("tc_calc_1", "part_1_0", "calc_eval",
                                Map.of("qps", 25, "avgTokens", 3200, "costPerMillionTokens", 1.2))),
                        340, 78, 0.0004, null);
            }
            return new ModelTurn(
                    "已拿到精确计算结果，整理输出最终建议。",
                    "### 成本验算结论\n\n" + lastToolContent + "\n\n建议配合模型网关单 Run 预算保护与上下文 Compaction 控制长任务峰值消耗。",
                    List.of(), 480, 120, 0.0005, null);
        }

        // 场景 C：写操作工单（完整触发 HITL 挂起、改参审批与驳回重提）
        if (lower.contains("工单") || lower.contains("ticket") || lower.contains("创建") || lower.contains("回归")) {
            if (stepNo == 1) {
                return new ModelTurn(
                        "先调用只读工具 search_kb 核查本次发版变更与团队工单优先级规范，再起草工单。",
                        "",
                        List.of(new PendingToolCall("tc_kb_1", "part_1_0", "search_kb", Map.of("query", "502 发布变更"))),
                        410, 92, 0.0005, null);
            }
            if (stepNo == 2) {
                String defaultPrio = steerNotes.contains("P2") ? "P2" : "P1";
                return new ModelTurn(
                        "已定位订单接口 v2.8.3 发布后的库存超时风险，准备调用 create_ticket（WRITE_CONFIRM 高危写操作将自动挂起等待人工审批）。",
                        "",
                        List.of(new PendingToolCall("tc_tk_2", "part_2_0", "create_ticket", Map.of(
                                "title", "补充订单接口 v2.8.3 幂等与库存超时回归用例",
                                "priority", defaultPrio,
                                "description", "覆盖空 idempotencyKey、重复提交幂等以及库存预留超时降级 3 条回归路径。"
                                        + (steerNotes.isEmpty() ? "" : "\n补充约束：" + steerNotes)
                        ))),
                        680, 130, 0.0008, null);
            }
            // 若刚刚被用户驳回并给出了新优先级（如 P2），自动按用户反馈修正参数再次提请审批！
            if (stepNo == 3 && lastToolContent.contains("用户拒绝了本次工具调用")) {
                Matcher pm = PRIORITY_HINT.matcher(lastToolContent);
                String revisedPrio = pm.find() ? pm.group(1) : "P2";
                return new ModelTurn(
                        "收到人工驳回反馈，我已将工单优先级调整为 " + revisedPrio + " 并补充说明，重新发起审批请求。",
                        "",
                        List.of(new PendingToolCall("tc_tk_3", "part_3_0", "create_ticket", Map.of(
                                "title", "补充订单接口 v2.8.3 回归用例（已按反馈调整）",
                                "priority", revisedPrio,
                                "description", "依据审批人意见调整优先级为 " + revisedPrio + "，聚焦下单接口幂等与超时降级验收。"
                        ))),
                        760, 135, 0.0009, null);
            }
            return new ModelTurn(
                    "工单写操作已获得人工审批并落库，汇总最终交付结论。",
                    "### 任务已完成\n\n- **检索依据**：已核查 `#KB-OPS-2026-12` 发布变更与 502 排障记录。\n"
                            + "- **写操作结果**：" + lastToolContent + "\n"
                            + (steerNotes.isEmpty() ? "" : "- **已吸收中途补充约束**：" + steerNotes + "\n")
                            + "- **下一步建议**：可在右上角打开「Trace 调试」核对每步耗时与上下文占比。",
                    List.of(), 820, 160, 0.0010, null);
        }

        // 场景 D（默认）：长文档检索 + Artifact 落盘 + read_artifact 精准分页回读
        if (stepNo == 1) {
            return new ModelTurn(
                    "先检索知识库与近期 502 发布排障日志，检查是否存在长输出截断。",
                    "",
                    List.of(new PendingToolCall("tc_def_1", "part_1_0", "search_kb", Map.of("query", "502 release"))),
                    380, 88, 0.0005, null);
        }
        if (stepNo == 2) {
            Matcher am = ARTIFACT_ID_PATTERN.matcher(lastToolContent);
            if (am.find()) {
                String artId = am.group();
                return new ModelTurn(
                        "检索结果超过 1,500 字符已自动落盘为 " + artId + "，调用 read_artifact 精准翻阅前 12 行核实根因与验证清单。",
                        "",
                        List.of(new PendingToolCall("tc_def_2", "part_2_0", "read_artifact",
                                Map.of("artifactId", artId, "offsetLine", 0, "limitLines", 12))),
                        640, 96, 0.0007, null);
            }
        }
        return new ModelTurn(
                "已结合 Artifact 分页摘录核对关键事实，输出结构化结论。",
                "### 排障与变更核查摘要\n\n"
                        + "1. **直接线索**：`orders` 服务 v2.8.3 将库存预留超时从 `3000ms` 调降至 `1200ms`，在 `inventory` 队列堆积时触发网关 `HTTP_502`（`traceId=tr-order-502-881`）。\n"
                        + "2. **上下文保护**：超长检索记录已自动落盘为 Artifact 并通过 `read_artifact` 精准分页回读，未撑爆上下文窗口。\n"
                        + (steerNotes.isEmpty() ? "" : "3. **中途补充约束**：" + steerNotes + "\n")
                        + "4. **建议动作**：如需我进一步创建正式回归工单，可直接输入「帮我创建回归测试工单」体验高危操作挂起审批流。",
                List.of(), 790, 185, 0.0010, null);
    }

    private static String lastToolMessage(List<Map<String, Object>> messages) {
        for (int i = messages.size() - 1; i >= 0; i--) {
            if ("tool".equals(messages.get(i).get("role"))) {
                Object content = messages.get(i).get("content");
                return content == null ? "" : String.valueOf(content);
            }
        }
        return "";
    }

    private static String collectSteerNotes(List<Map<String, Object>> messages) {
        StringBuilder sb = new StringBuilder();
        for (Map<String, Object> m : messages) {
            if ("user".equals(m.get("role")) && Boolean.TRUE.equals(m.get("isSteer"))) {
                if (!sb.isEmpty()) sb.append("；");
                sb.append(m.get("content"));
            }
        }
        return sb.toString();
    }
}
