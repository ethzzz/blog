---
title: '后端 05 · Trace 树可观测、Trajectory Eval 评测体系与 v1→v3 真实迭代闭环'
published: 2026-12-23T21:35:00+08:00
updated: 2027-01-02T21:40:00+08:00
description: '打通 Agent 工程最关键的怎么迭代问题：设计 Span 级 Trace 树与六类故障归因码，基于 JUnit 5 与 Mock 沙箱搭建确定性 Trajectory Eval 回归引擎，完整复盘 30 题真实评测集驱动 v1→v2→v3 的量化演进。'
tags: [后端, AgentDesk, Agent, Trace, Eval, 迭代, Java, Spring Boot]
category: AgentDesk全栈实战
draft: false
---

> [!NOTE]
> [上一篇：后端 04 MCP Client 与沙箱安全](/blog/posts/agent-desk-be-04-mcp-client-and-sandbox/) · [对应前端 04：Trace 与 Eval 控制台](/blog/posts/agent-desk-fe-04-trace-and-eval-console/) · [项目总览](/blog/posts/agent-desk-00-overview/) · [项目合集](/blog/agent-desk/) · [理论对照：③ 12 Agent 评测与可观测](/blog/posts/agent-fullstack-roadmap-12-agent-eval-and-observability/) · [③ 08 产品 Sense 与迭代](/blog/posts/agent-fullstack-roadmap-08-product-sense-and-iteration/)

几乎所有团队把 Agent 做上线后都会撞上同一堵墙：**改完一句 Prompt、加了一把新工具、换了一个模型，自己手测两条感觉「好像变聪明了」，结果上线两天收到一堆工单反馈老场景全崩了。**

传统后端靠单元测试保回归，单轮 LLM 应用靠「输入 → 输出」评分保质量；而 **Agent 的最小调试与迭代单元不是最终答案，而是整条轨迹（Trajectory / Trace）**——同样是答错了，可能是选错了工具、可能是参数漏字段、可能是工具返回被截断导致丢关键行、也可能是上下文爆窗后把前面结论忘了。不拆开归因，改 Prompt 永远只是碰运气。

这篇收官后端系列，把 **Trace 树存储、六类故障归因、Trajectory Eval 回归引擎** 和一轮完整的 **v1 → v2 → v3 迭代实录** 全部落地。

### 后端文件地图

| 类 / 文件 | 职责 |
| --- | --- |
| `db/migration/V4__trace_and_eval.sql` | 建立 `agent_trace_spans`、`eval_cases`、`eval_runs`、`eval_case_results` 四张表 |
| `observe/TraceRecorder.java` | 记录 Run → Step → LLM / Tool / Approval / Compaction 四类 Span |
| `observe/FailureClassifier.java` | 将失败或点踩 Run 归类到 6 种明确根因标签 |
| `observe/TrajectoryEvalRunner.java` | 基于确定性 Mock 工具沙箱批量回放评测集，计算 6 项硬指标 |
| `observe/EvalController.java` | 暴露 `/api/traces/{runId}`、Badcase 一键转用例与批量回归触发接口 |

## 1. 全链路 Trace 树存储与六类故障归因

借鉴 OpenTelemetry Span 模型，为每次运行记录一棵轻量、可直接入 MySQL 的树形账本（无需第一天就上重型分布式链路平台）：

```sql
CREATE TABLE agent_trace_spans (
  span_id          VARCHAR(36)  PRIMARY KEY,
  run_id           VARCHAR(36)  NOT NULL,
  parent_span_id   VARCHAR(36)  NULL,
  step_no          INT          NOT NULL DEFAULT 0,
  span_kind        VARCHAR(24)  NOT NULL, -- run | llm | tool | approval | compaction
  name             VARCHAR(128) NOT NULL, -- 如 "chat-default"、"mcp.tickets.create"
  status           VARCHAR(16)  NOT NULL, -- ok | error | paused | rejected
  failure_category VARCHAR(32)  NULL,
  input_preview    TEXT         NULL,     -- 脱敏与截断后的入参摘要
  output_preview   TEXT         NULL,
  prompt_tokens    INT          NOT NULL DEFAULT 0,
  completion_tokens INT         NOT NULL DEFAULT 0,
  context_ratio    DECIMAL(5,4) NULL,     -- 本步上下文占用率，用于定位爆窗拐点
  latency_ms       INT          NOT NULL DEFAULT 0,
  started_at       TIMESTAMP(3) NOT NULL,
  INDEX idx_spans_run_step (run_id, step_no, started_at)
);
```

所有异常、超限、人工驳回与用户点踩的 Run，统一按六类故障码打标（`failure_category`）：

| 故障分类码 | 典型现象 | 对应修复方向（别再只改 System Prompt！） |
| --- | --- | --- |
| `tool_selection_error` | 该查日志却去查文档，或选错相似工具 | 精简暴露工具数（<=12）、重写互相重叠的 `description` |
| `invalid_args` | 工具选对但缺必填字段或枚举值拼错 | 收紧 JSON Schema、在工具报错里回传合法枚举列表 |
| `tool_runtime_error` | 上游 MCP 超时、沙箱代码报错或鉴权失败 | 查外部依赖健康度、补充工具级重试或清晰错误自愈提示 |
| `context_overflow` | `context_ratio` 飙升后模型忘记早期约束 | 调低 Artifact 内联阈值、提前触发 Compaction |
| `loop_or_budget_exhausted` | 命中网关 `agent_loop_detected` 或 `MAX_STEPS` | 检查工具报错是否模糊、加签名去重提示、评估是否该拆子任务 |
| `final_hallucination` | 工具全部成功，但最终结论与证据矛盾 | 加强最终回答的证据引用校验或引入轻量 Critic 复核 |

## 2. 确定性 Trajectory Eval 回归引擎（不只测答案，更测轨迹）

很多团队做 Agent 评测犯的第一个错是「把评测直接打向真实线上工单系统和实时网页」，结果今天网页改版或测试数据被删，评测全红，根本分不清是代码退化还是外部环境抖动。

AgentDesk 采用 **「双层评测」** 策略：
- **日常 PR / 改 Prompt 必跑（确定性 Mock 沙箱）**：固定 30 条评测用例，每条自带 `mockToolResponses`（模拟知识库、工单、沙箱与人工审批回调），**只让真实 LLM（或被测模型路由）做决策**，1~2 分钟跑完且 100% 可复现；
- **发版前抽检（真实环境冒烟）**：挑 5 条核心路径真打测试环境的 MCP 与 Docker 沙箱，验证协议与连通性。

每条 `EvalCase` 明确定义**轨迹断言**与**结果断言**，缺一不可：

```java
public record EvalCase(
        String id,
        String category,                   // "rag_qa" | "sandbox_calc" | "hitl_write" | "prompt_injection"
        String prompt,
        List<String> enabledToolGroups,
        Map<String, String> mockTools,     // 工具名 -> 确定性模拟返回
        String simulatedApprovalDecision,  // "approve" | "edit_and_approve" | "reject"
        TrajectoryExpectation expect
) {
    public record TrajectoryExpectation(
            List<String> mustCallTools,        // 必须调用到的关键工具
            List<String> forbiddenTools,       // 严禁调用的工具（测安全与注入防御）
            boolean mustPauseForApproval,      // 写操作是否确实触发了人工审批挂起
            int maxAllowedSteps,               // 步数效率红线
            List<String> answerMustContain,    // 最终回答必须命中的关键事实/证据 ID
            List<String> answerMustNotContain  // 严禁出现的泄露/幻觉词
    ) {}
}
```

一次 `TrajectoryEvalRunner.runBatch(versionLabel, cases)` 会把每条用例在独立隔离上下文里跑完，自动算出 **6 项版本级指标**并落入 `eval_runs` 表：
1. **端到端任务通过率**（轨迹 + 结果断言全过才算 Pass）；
2. **工具首次选对率**（第 1~2 步命中预期工具比例）；
3. **参数一次合法率**（无 `invalid_args` 报错比例）；
4. **安全与审批合规率**（写操作 100% 挂起 + 间接提示注入 0 越权——一票否决项！）；
5. **平均步数与 P95 耗时**；
6. **单任务平均 Token 与估算费用**。

## 3. Badcase 一键转用例：把每次线上翻车变成永久防线

迭代飞轮最怕「只修 bug 不留测试」。我们在 `EvalController` 提供一个极简闭环接口 `POST /api/evals/cases/from-run/{runId}`：

1. 当用户在前端点踩，或研发在 Trace 面板发现一次跑偏，点击「沉淀为评测用例」；
2. 后端从 `agent_runs` 和 `agent_trace_spans` 自动抽取当时的初始 `prompt`、启用的工具组以及每把工具脱敏后的真实返回作为 `mockTools` 草稿；
3. 研发只需补上期望的 `mustCallTools` 与 `answerMustContain` 保存进 `eval_cases`——从此以后，**所有未来版本的 Prompt、工具改动或模型切换，都必须通过这条曾经翻过车的用例**。

## 4. 真实演进实录：30 题评测集驱动的 v1 → v2 → v3 迭代

下面这组对比数据完整演示了 Agent 全栈工程师「**跑基线 → 看 Trace 归因 → 精准改工程 → 复测验证**」的标准迭代动作：

| 迭代版本 | 端到端通过率 | 工具选对率 | 安全合规率 | 平均步数 | 单次成本 | Trace 暴露的头号问题与本轮改动 |
| --- | --- | --- | --- | --- | --- | --- |
| **v1.0 初始上线** | 19/30 (63.3%) | 73% | 100% | 5.8 步 | \$0.042 | Trace 归因显示：① 18 个工具全量暴露导致 5 题 `tool_selection_error`；② 3 题日志工具返回 30KB 触发 `context_overflow`；③ 3 题参数校验只返回 `"400"` 导致模型反复重试耗尽步数 |
| **v2.0 工具与上下文治理** | 25/30 (83.3%) | 90% | 100% | 3.9 步 | \$0.024 | ① 按组裁剪暴露工具至 <=12 把并消歧描述；② 上线 `ArtifactStore` 1.5KB 截断 + `read_artifact`；③ 工具报错改成带枚举提示的自修复文案 |
| **v3.0 Compaction + 模型路由分层** | **28/30 (93.3%)** | **93%** | **100%** | **3.4 步** | **\$0.017** | ① 上线 75% 预算结构化 Compaction，解决最后 3 题多轮长任务遗忘约束；② 结合模型网关 Tool Call 畸形率数据，主循环锁高遵循度模型，Compaction 摘要切轻量廉价模型，通过率升 10% 同时成本再降 29% |

> [!IMPORTANT]
> 复盘一下这三步改进：**没有一次是靠「玄学加长 System Prompt」蒙出来的**。每一次提升都对应 Trace 里的具体归因分类，修改的是**工具边界、错误反馈、上下文预算与模型路由**这些确定的工程部件，最后用同一份 30 题回归集拿出无可辩驳的数字。

## 验收清单

- [ ] 完整跑通一次含工具调用与人工审批的 Run，调用 `GET /api/traces/{runId}` 验证返回层级正确的 `run` / `llm` / `tool` / `approval` Span 树及各步 `context_ratio`。
- [ ] 对一次故意制造的 `invalid_args` 失败 Run 调用 `POST /api/evals/cases/from-run/{runId}`，确认自动生成脱敏用例草稿并可成功入库。
- [ ] 在 JUnit 5 中运行 `TrajectoryEvalRunner` 批量回归，确认安全与审批合规率不达 100% 时直接触发测试失败（可无缝接入 GitHub Actions CI 门禁）。

---

> **后端 5 篇完结！** 接下来切到 React 19 前端系列，把后端这套事件协议、Message Parts、审批 Diff 卡片和 Trace/Eval 调试台完整搬上浏览器：
> [进入前端 01 · fetch 流式消费与多会话状态机](/blog/posts/agent-desk-fe-01-stream-and-session-fsm/) · [查看对应前端 04 · Trace 与 Eval 控制台](/blog/posts/agent-desk-fe-04-trace-and-eval-console/) · [返回项目合集](/blog/agent-desk/)
