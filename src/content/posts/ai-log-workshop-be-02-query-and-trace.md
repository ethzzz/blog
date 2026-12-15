---
title: '后端 02 · 自然语言转查询、两轮自动追查与证据校验'
published: 2026-12-01T09:10:00+08:00
updated: 2026-12-15T20:55:00+08:00
description: '拆解 Spring Boot 排障编排核心：约束模型输出查询条件、按 traceId/requestId 发起两轮追查、合并时间线，并用后端代码拦住虚构证据引用。'
tags: [后端, AI应用, Spring Boot, 日志查询, 结构化输出]
category: AI日志排障实战
draft: false
---

> [!NOTE]
> [上一篇：后端 01 启动与日志源](/blog/posts/ai-log-workshop-be-01-setup-and-sources/) · [下一篇：后端 03 权限与回归](/blog/posts/ai-log-workshop-be-03-regression-and-ops/) · [对应前端 02](/blog/posts/ai-log-workshop-fe-02-report-and-timeline/) · [项目合集](/blog/ai-log-workshop/)

排障工作台的后端核心不是「把一堆日志塞给大模型让它自由发挥」，而是把研发真实查日志的动作固化成**受约束的编排管线**：自然语言规划查询 → 执行首轮排查 → 从错误日志提取关联 ID 做第二轮追查 → 合并去重时间线 → 输出并核验带证据 ID 的报告。

### 排障请求入口

```http
POST /api/investigations
Content-Type: application/json

{"question":"最近 30 分钟，创建订单接口为什么返回 502？","service":"","minutes":null}
```

演练模式使用固定参考时钟，确保任何时候复跑都能命中演练日志；接入真实日志源后，「最近 N 分钟」自动以服务端当前时间计算。

## 1. 从自然语言到受约束的首轮查询

`WorkbenchController.java` 先校验问题非空、长度上限以及显式提交的 `service` / `minutes` 合法性，再交给 `Investigator.java` 规划首轮查询：

1. **模型规划与规则回退**：配置了真实模型时，`ModelClient.plan` 要求模型返回固定六字段 JSON：`service`、`level`、`keyword`、`traceId`、`requestId`、`minutes`。演练模式或模型不可用时，自动切到 `Investigator.localPlan`，用规则从已知服务名、显式请求标识和时间表达中提取条件。 [结构化模型输出](https://developers.openai.com/api/docs/guides/structured-outputs)
2. **显式覆盖永远优先**：用户在前端下拉框明确选定了 `service` 或 `minutes` 时，无条件覆盖模型提取的结果。例如界面选择「服务 = `gateway`」而问题里写着「查 `orders`」，首轮查询依然只查 `gateway`。
3. **防模型捏造请求 ID**：模型输出的 `traceId` 或 `requestId` 必须能在原始 `question` 文本中真实出现，否则直接丢弃该过滤条件，避免模型编造一个不存在的 ID 导致查空。
4. **环境与服务白名单兜底**：环境名永远取自服务端配置，服务名必须落在 `LOG_SERVICES` 白名单内，最终装配成 `LogTypes.Query` 交给 `LogSource` 执行。

## 2. 从错误样本触发第二轮跨服务追查

首轮查询往往只能看到入口症状（例如网关的 `HTTP_502`）。如果首轮命中了带关联标识的错误日志，编排器会在**相同时间窗口**内自动发起第二轮追查：

| 轮次 | 过滤条件 | 目的 |
| --- | --- | --- |
| 首轮初查 | `service=gateway`、`keyword=502` | 锁定入口故障样本，提取关联标识 |
| 二轮追查 | `traceId=demo-order-502`（放开服务与关键词） | 还原同一条链路上的网关、订单与库存日志 |

两个关键细节保证了追查既全面又不串链：
- **放开服务与关键词限制**：下游服务的线索可能是普通 `INFO` / `WARN` 日志（例如库存队列排队），如果沿用首轮的 `502` 关键词就会漏掉真正原因。
- **缺关联标识绝不硬拼**：优先用 `traceId`，缺失时退回 `requestId`；若两者都没有，编排器不会把同一秒相邻的无关日志强行拼成一条链路，而是直接基于已有日志进入诊断并标出证据不足。 [OpenTelemetry 日志关联字段](https://opentelemetry.io/docs/specs/otel/logs/data-model/)

## 3. 日志投影、时间线合并与证据防幻觉校验

两轮查询返回的日志行都经由 `LogSource` 投影为统一的 `Entry`。每条记录的 `id` 由服务、时间、级别、错误码、关联 ID 和脱敏后消息共同计算，因此首轮和追查命中的同一条网关日志可以幂等去重并按时间排序合并成一条时间线。

生成 `Finding` 报告时，后端用硬校验把模型关进证据笼子里：
- **只允许引用本轮真实日志 ID**：真实模型只能从本次送入它的脱敏日志中挑选 `evidenceIds`。后端逐个核对引用集合是否全部落在 `logs[]` 中、必填字段是否完整。
- **结论级别必须与证据匹配**：如果报告结论为 `likely`（初步定位），后端强制要求 `evidenceIds` 至少包含一条 `WARN` 或 `ERROR` 日志；遇到只有网关 504 且缺少下游日志的场景，输出 `insufficient`（证据不足）；查询结果为空则直接返回 `no_match`（无匹配）。
- **非法引用自动降级**：一旦模型输出不存在的日志 ID、JSON 格式破损或上游超时，编排器记录 `modelStatus: "fallback"` 并平滑回退到规则报告，前端仍然拿到结构完整、可点击定位的响应。

## 4. 接上真实模型并验证降级

在私有实例的 `.env` 中补充兼容 OpenAI Chat Completions JSON 模式的端点参数：

```dotenv
MODEL_BASE_URL=https://你的模型网关/v1
MODEL_API_KEY=你的测试密钥
MODEL_NAME=支持JSON输出的模型ID
WORKBENCH_TOKEN=你的访问密钥
```

验证真实模型时建议按顺序测三件事：
1. 先保留演练日志，验证模型能否正确把自然语言规划成服务名与时间窗口。
2. 显式传入 `service: "gateway"` 同时在问题里写「查 orders」，验证首轮仍执行 `gateway`。
3. 故意把 `MODEL_BASE_URL` 指向不可达地址，验证响应仍返回 200 且 `modelStatus` 变为 `"fallback"`；把日志源指向不可达地址时，确认接口明确返回 `502` 异常而不是假装「无匹配」。

## 验收

- [ ] 调用 `POST /api/investigations` 排查默认 502 场景，`steps` 包含两轮查询，第二轮携带 `traceId=demo-order-502`，且时间线不包含同一时间窗内另一请求的缓存超时日志。
- [ ] `finding.evidenceIds` 中的每一个 ID 都能在同次响应的 `logs` 数组里找到对应记录。
- [ ] 网关 504 场景返回 `finding.status === "insufficient"`；无匹配关键词场景返回 `no_match` 且 `logs` 为空。
- [ ] 模型不可达时平滑回退到规则报告（`modelStatus: "fallback"`），日志源不可达时返回 502 错误响应。

[下一篇 · 后端 03：权限边界、脱敏合规与故障回归验收](/blog/posts/ai-log-workshop-be-03-regression-and-ops/)
