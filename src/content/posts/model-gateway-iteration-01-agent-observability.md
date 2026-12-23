---
title: '迭代 01 · 面向 Agent 场景升级：Run 级成本聚合、死循环熔断与 Tool Call 健康监控'
published: 2026-12-23T20:40:00+08:00
description: '把模型网关从单次调用视角升级为 Agent 运行时底座：透传 X-Agent-Run-Id 协议、实现单 Run 步数/费用/死循环熔断、独立持久化 Run 账本、监控 Tool Call 畸形率，并补齐 React 19 Run 追踪视图。'
tags: [模型网关, AI全栈, Agent, 可观测, 熔断, Node.js, React]
category: 模型网关实战
draft: false
---

> [!NOTE]
> 这是「模型网关实战」的首篇增量迭代（基于 [v1 架构总览](/blog/posts/model-gateway-00-overview/) 与 [后端 03 配额审计](/blog/posts/model-gateway-be-03-quota-cost-and-audit/)、[后端 04 健康监控](/blog/posts/model-gateway-be-04-monitoring-testing-and-deploy/)）。合集页：[模型网关实战](/blog/model-gateway/) · [项目实践](/blog/projects/)

在 v1 基线里，模型网关已经把「单次 LLM 调用」的容灾、限流与按日成本治理做得很扎实。可一旦下游接进来的不再是单轮问答，而是会自主循环调工具的 **Agent**，上线第一周往往就会遇到三类全新的事故：

1. **失控死循环瞬间打穿预算**：某个 Agent 在调用工具报错后反复重试同一组参数，3 分钟发出 60 次 `POST /v1/chat/completions`；传统的「项目日预算」和「全局 60 秒 RPM」要么来不及拦，要么把同一项目下其他正常用户一起拖死。
2. **账单与排障彻底失焦**：`calls` 表里躺着几千条平铺的 HTTP 请求，你能看到今天花了 \$12，却完全不知道是哪一次 Agent 任务（Run）在第几步把上下文滚到 80K Token。
3. **静默的 Tool Calling 退化**：上游模型返回 HTTP `200`，传统健康探活一片绿灯，但实际上该模型在 `tool_calls` 场景下频繁输出残缺 JSON 或因 `finish_reason: "length"` 被截断，导致 Agent 不断报错重试。

这篇迭代在不破坏 v1 `/v1/*` 协议兼容性的前提下，把网关从**请求级代理**升级为 **Agent 友好的模型治理底座**。

## 1. 零侵入的 Agent 上下文透传契约

不能为了接入网关就要求所有 Agent 放弃标准 OpenAI / Anthropic SDK。最稳妥的办法是用一组**可选 HTTP 请求头**把 Agent 运行态透传给网关：

| 请求头 | 必填 | 含义与格式约束 | 网关用途 |
| --- | --- | --- | --- |
| `X-Agent-Run-Id` | 推荐 | 单次 Agent 任务唯一标识（如 `run_01JFQ...`，正则 `^[a-zA-Z0-9._-]{8,64}$`） | 聚合多步调用、计算单 Run 步数与费用、触发单 Run 熔断 |
| `X-Agent-Step` | 可选 | 当前循环步数（正整数，如 `1`、`2`） | 还原 Run 内步骤顺序，识别异常重放 |
| `X-Agent-Name` | 可选 | Agent 标识（如 `log-investigator`、`agent-desk`） | 按 Agent 维度归因成本与 Tool Call 失败率 |
| `X-Agent-Parent-Run` | 可选 | 父 Run ID（多 Agent 委派场景下由 Sub-Agent 透传） | 将子 Agent 消耗一并挂到根任务树下 |

同时约定响应头回传，让调用方与前端无需额外查询即可拿到当前任务预算余量：

| 响应头 | 含义 |
| --- | --- |
| `X-Agent-Run-Steps` | 该 Run 已完成步数 / 上限（如 `4/12`） |
| `X-Agent-Run-Cost-Usd` | 该 Run 当前累计估算费用（美元） |
| `X-Agent-Run-Guard` | `ok` / `warning` / `blocked` |

下游如果是 **Java Spring Boot** 写的 Agent（例如后续的日志调查 Agent 或 AgentDesk），只需在 `RestClient` 发起每轮模型调用时顺手带上这几个请求头即可，完全不改 OpenAI 请求体结构：

```java
// Spring Boot Agent 调用模型网关的透传示例
ResponseEntity<String> resp = restClient.post()
        .uri("/v1/chat/completions")
        .header("Authorization", "Bearer " + gatewayProjectKey)
        .header("X-Agent-Run-Id", runContext.runId())
        .header("X-Agent-Step", String.valueOf(stepNo))
        .header("X-Agent-Name", "log-investigator")
        .body(openAiRequestBody)
        .retrieve()
        .toEntity(String.class);
```

没有携带 `X-Agent-Run-Id` 的普通对话流量自动跳过 Run 级逻辑，保证 100% 向后兼容。

## 2. 后端升级一：SQLite 独立 Run 账本（与明细裁剪解耦）

延续 v1 在 [后端 03](/blog/posts/model-gateway-be-03-quota-cost-and-audit/) 确立的原则：**明细表 `calls` 会按 2,000 条滚动裁剪，绝不能直接 `GROUP BY run_id` 算账单**。在 `server/db/` 新增版本化迁移，为 `calls` 补上关联列并新建独立聚合表 `agent_runs`：

```sql
ALTER TABLE calls ADD COLUMN agent_run_id TEXT;
ALTER TABLE calls ADD COLUMN agent_step INTEGER;
ALTER TABLE calls ADD COLUMN agent_name TEXT;
ALTER TABLE calls ADD COLUMN tool_call_status TEXT; -- none | valid | malformed_json | truncated

CREATE INDEX IF NOT EXISTS idx_calls_agent_run ON calls(agent_run_id, created_at);

CREATE TABLE IF NOT EXISTS agent_runs (
  run_id TEXT PRIMARY KEY,
  parent_run_id TEXT,
  project_id TEXT NOT NULL,
  agent_name TEXT NOT NULL DEFAULT 'default',
  status TEXT NOT NULL DEFAULT 'active', -- active | completed | circuit_broken
  guard_reason TEXT,
  step_count INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  tool_error_count INTEGER NOT NULL DEFAULT 0,
  total_latency_ms INTEGER NOT NULL DEFAULT 0,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_agent_runs_project_time
  ON agent_runs(project_id, last_seen_at DESC);
```

数据写入时机严格遵循「**请求落盘即原子累加**」：每次上游返回（无论普通 JSON 还是 SSE 结束帧），在同一事务里插入 `calls` 并执行 `INSERT INTO agent_runs ... ON CONFLICT(run_id) DO UPDATE`。哪怕 3 天后 `calls` 明细已被清理，每个 Run 的步数、总 Token、总费用与熔断原因依然完整可查。

## 3. 后端升级二：单 Run 熔断与死循环检测（`server/proxy/quota.ts`）

Agent 失控时最危险的特征是**短时间高频重复**。在 `createQuotaGuard()` 中新增 `checkAgentRunGuard()` 前置钩子，按项目维度支持三项可配策略：

- `maxStepsPerRun`（默认 `15`）：单个 `X-Agent-Run-Id` 允许调用模型的最大次数，兜底防 Agent 业务层忘了设步数上限。
- `maxCostPerRunUsd`（默认 `0.50`）：单次任务估算费用硬上限，防止单条复杂提问把整天项目预算吃光。
- `repeatLoopThreshold`（默认 `3`）：对请求体末尾的 `role: "tool"` 结果与上一轮 `assistant.tool_calls` 提取签名摘要（`toolName + canonicalArgsHash`）；若同一 Run 内连续 3 步发出完全相同的工具调用签名，判定进入死循环，直接拦停。

```ts
export interface AgentRunPolicy {
  maxStepsPerRun: number;
  maxCostPerRunUsd: number;
  repeatLoopThreshold: number;
}

export function evaluateAgentRunGuard(
  run: AgentRunSnapshot | null,
  signature: string | null,
  recentSignatures: string[],
  policy: AgentRunPolicy,
): { allowed: true } | { allowed: false; code: string; detail: string } {
  if (run && run.stepCount >= policy.maxStepsPerRun) {
    return {
      allowed: false,
      code: "agent_run_step_limit_exceeded",
      detail: `Run ${run.runId} reached max steps (${policy.maxStepsPerRun})`,
    };
  }
  if (run && run.costUsd >= policy.maxCostPerRunUsd) {
    return {
      allowed: false,
      code: "agent_run_cost_limit_exceeded",
      detail: `Run ${run.runId} exceeded cost cap ($${policy.maxCostPerRunUsd})`,
    };
  }
  if (signature && policy.repeatLoopThreshold >= 2) {
    const tail = recentSignatures.slice(-(policy.repeatLoopThreshold - 1));
    if (
      tail.length === policy.repeatLoopThreshold - 1 &&
      tail.every((item) => item === signature)
    ) {
      return {
        allowed: false,
        code: "agent_loop_detected",
        detail: `Repeated identical tool call signature ${policy.repeatLoopThreshold} times`,
      };
    }
  }
  return { allowed: true };
}
```

### 为什么必须在网关层也做一道熔断？

很多团队觉得「Agent 后端自己已经写了 `for (int step = 0; step < 8; step++)`，网关没必要重复做」。实际生产中常见两类绕过：

1. **外层重试放大**：前端自动重连或消息队列消费重试，把一次 8 步循环连续触发了 5 遍；只要外层复用同一个 `X-Agent-Run-Id`，网关立刻识别总步数超限。
2. **多 Agent 递归委派**：父 Agent 把任务派给子 Agent，子 Agent 又把同类任务派回去；携带 `X-Agent-Parent-Run` 时，网关可同时对根 Run 累计步数与费用，彻底堵死互相踢皮球。

熔断触发后，网关返回 HTTP `429`（携带精确错误码如 `agent_loop_detected`），并将 `agent_runs.status` 标记为 `circuit_broken`——下游 Agent 收到该错误码后**不应盲目重试**，而应立即停止循环并向用户返回已收集的部分证据或降级结论。

## 4. 后端升级三：Tool Calling 健康度监测（`server/store/monitor.ts`）

同样是 HTTP `200`，对普通聊天可用，对 Agent 可能完全不可用。网关在解析非流式响应体或组装 SSE 流尾帧时，顺带对工具调用片段做一次轻量结构体检（不额外调模型，耗时 < 0.2ms）：

| 检测状态 (`tool_call_status`) | 判定条件 | 工程含义 |
| --- | --- | --- |
| `none` | 本次响应未触发 `tool_calls` | 普通对话或最终总结步 |
| `valid` | 所有 `tool_calls[].function.arguments` 均为合法 JSON 对象且 `finish_reason !== "length"` | 健康工具调用 |
| `malformed_json` | `JSON.parse(arguments)` 抛错，或缺少函数名 | 上游模型遵循指令能力下降，Agent 必然解析失败 |
| `truncated` | 响应含工具调用但 `finish_reason === "length"` | `max_tokens` 不足导致参数被腰斩 |

把 `malformed_json + truncated` 占总工具调用的比例纳入「按上游目标统计的尝试级监控」：

- 当某上游在最近 50 次工具调用中畸形率超过 **10%** 时，在监控面板高亮告警；
- 在智能自动调度（`auto` 策略）中，若请求体携带了 `tools` 字段，可给 Tool Call 畸形率高的目标追加惩罚权重，让 Agent 流量自动避开「聊天很便宜但调工具老出错」的模型。

## 5. 前端升级：React 19 控制台新增 Run 追踪与异常告警

延续 v1「前后端共享 TS 契约」的做法，在 `server/admin-contract.ts` 中新增 `AgentRunSummary`、`AgentRunDetail` 与 `GET /admin/agent-runs`、`GET /admin/agent-runs/:runId` 接口定义，前端 `src/features/monitoring/` 与 `costs/` 增量扩展两块视图：

1. **Agent 运行追踪列表（Run Explorer）**：
   - 支持按项目、`agent_name`、`status`（重点筛出 `circuit_broken`）与单次费用排序；
   - 一眼定位「最烧钱的 Top 10 Run」和「最常触发死循环的 Agent」；
   - 点击任意 Run 打开右侧时间轴抽屉，按 `agent_step` 顺序展示每一步走的供应商、真实模型、TTFT、Token 增幅曲线（快速发现哪一步把上下文从 4K 突然撑到 40K）以及 `tool_call_status` 标记。
2. **项目策略表单扩展**：
   - 在原「项目配额与预算」抽屉里增加可折叠的「Agent 单 Run 保护」区域，配置 `maxStepsPerRun`、`maxCostPerRunUsd` 和 `repeatLoopThreshold`，配置变更照常进入 `audit.ts` 同事务审计。

## 6. 回归测试与用网关数据驱动 Agent 迭代

在 `test/` 下补充 4 条零外部依赖的确定性契约测试（`node --test` 直接模拟上游返回）：

- [ ] **步数熔断**：设置 `maxStepsPerRun = 3`，同一 `X-Agent-Run-Id` 连续发 4 次请求，第 4 次在转发上游前被拦截并返回 `429 agent_run_step_limit_exceeded`，上游模拟服务器实收仅 3 次。
- [ ] **死循环拦截**：连续 3 次请求尾部出现相同 `tool_call` 签名，第 3 次直接返回 `429 agent_loop_detected`，`agent_runs.status` 置为 `circuit_broken`。
- [ ] **畸形工具调用告警**：模拟上游返回半截 JSON 参数 `{"service":"orders"`，验证 `calls.tool_call_status = "malformed_json"` 且 `agent_runs.tool_error_count` 递增。
- [ ] **裁剪不丢账**：往 `calls` 写入超过 2,000 条记录触发滚动清理后，查询 `GET /admin/agent-runs/:runId` 仍返回准确的累计 Token 与估算费用。

### 怎么用这些指标反向迭代你的 Agent？

网关升级完成后，它不只是流量代理，更是 Agent 团队的「黑匣子」：

- **Token 曲线陡增**：在 Run 时间轴里看到第 2 步后 `prompt_tokens` 暴涨 10 倍，说明某个工具返回了未经裁剪的大 JSON——回 Agent 侧补工具输出截断与摘要（Context Engineering）。
- **Tool Call 畸形率飙升**：如果同一套 Prompt 在模型 A 畸形率 0.5%、在模型 B 畸形率 14%，用数据直接拍板把 `agent-default` 路由锁回模型 A，而不是盲目改 Prompt。
- **频繁命中 `agent_loop_detected`**：打开被熔断的 Run 抽屉，往往能看到工具报错文案含糊（例如只回了 `"400 bad request"`），模型不知道怎么修参数——把工具报错改成「指明哪个字段不合法 + 可选枚举值」，循环次数立刻下降。

---

> **延伸衔接**：这套 `X-Agent-Run-Id` 透传与治理契约，将直接作为下一阶段 **AI 日志排障自主 Agent**、**AI 工作流混合编排** 以及 **Spring Boot 自主 Agent 工作台** 的统一模型出口底座。
> [返回模型网关合集](/blog/model-gateway/) · [前往 AI 日志排障迭代 01](/blog/posts/ai-log-workshop-iteration-01-fixed-pipeline-to-agent/) · [返回项目实践](/blog/projects/)
