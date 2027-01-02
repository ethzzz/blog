---
title: '00 · 项目总览：AgentDesk 自主 Agent 工作台（Spring Boot + React 双系列与事件协议）'
published: 2026-12-23T21:10:00+08:00
updated: 2027-01-02T21:35:00+08:00
description: '用 Java 21 + Spring Boot 3.5 + MySQL 8.4 + React 19 打造生产级自主 Agent 工作台：对齐 10 个 REST 接口与 9 类 SSE 事件协议，拆分为后端 5 篇与前端 4 篇，完整覆盖运行时、审批续跑、记忆压缩、MCP 沙箱与 Eval 迭代闭环。'
tags: [AgentDesk, AI全栈, Agent, Spring Boot, React, MCP, 总览]
category: AgentDesk全栈实战
draft: false
---

> [!NOTE]
> 这是「AgentDesk 自主 Agent 工作台」的共享总览（L3 自主 Agent 旗舰项目）。合集页：[AgentDesk 全栈实战](/blog/agent-desk/) · [下载完整 Docker 源码包](/blog/agent-desk/source.tar.gz) · [配套模型网关](/blog/model-gateway/) · [前端机制专题](/blog/agent-frontend-roadmap/) · [理论深化：Agent 全栈开发路线](/blog/agent-fullstack-roadmap/)

## 0. 五行命令把完整工程跑起来

本系列配套的完整 Spring Boot 3 + React 19 + MySQL 8.4 参考源码位于 `lab/agent-desk/`（默认内置免密钥确定性模拟大脑，支持 5 类完整场景与一键接入模型网关）：

```bash
curl -fL https://haolo.cloud/blog/agent-desk/source.tar.gz -o agent-desk.tar.gz
tar -xzf agent-desk.tar.gz
cd agent-desk
docker compose up -d --build --wait
node smoke.mjs
```

启动完成后访问 `http://127.0.0.1:8797/` 即可在浏览器体验流式事件、Artifact 分页、高危写操作挂起审批（批准/改参/驳回重提）、Steer 中途纠偏、长期记忆管理、Trace 抽屉与 Trajectory Eval 回归台。

很多教程里的「Agent 项目」本质上只是一个套壳聊天框加两段 `if/else` 工具调用——同步请求转圈 20 秒、刷新页面对话丢失、工具吐出 50KB JSON 直接把模型撑傻、写操作没审批就误改线上数据，更谈不上出问题后怎么回放 Trace 和量化迭代。

**AgentDesk** 是一个面向研发与知识协作的**生产级自主 Agent 工作台**。用户在工作台下达一个多步骤任务（例如「核对最近一次发版的接口变更，用沙箱脚本验算字段兼容性，并在确认后帮我创建一条回归测试工单」），系统能做到：

1. **过程全透明流式推送**：思考片段、工具调用、入参、结果、耗时与 Token 预算按统一事件流实时送达浏览器，支持刷新页面断点续传与服务端真取消；
2. **高危写操作挂起审批（HITL）**：查资料、跑只读沙箱自动放行，写工单或调外部写接口前自动落盘 Checkpoint 并暂停释放线程，用户在前端修改参数后批准、或驳回并给理由让 Agent 换方案继续跑；
3. **长任务不失忆、不爆窗**：工具大输出自动转存 `Artifact` 按需分页回读，超过上下文预算阈值触发结构化摘要压缩（Compaction），并维护用户可见可删的长期记忆；
4. **安全接入外部生态**：后端作为 MCP Client 动态挂载多个外部工具源，命令/脚本在无公网 Docker 沙箱执行，外部返回数据全量走间接提示注入隔离；
5. **内置 Trace 调试与 Eval 迭代台**：每次运行留存完整 Span 树，线上 Badcase 一键转轨迹评测用例，用量化回归曲线驱动 v1 → v2 → v3 持续演进。

本系列按 **共享总览 + Spring Boot 后端 5 篇 + React 19 前端 4 篇** 组织，前后端严格围绕同一份接口与事件协议并行演进。

## 1. 系统分层架构与工程边界

```text
┌────────────────────────────────────────────────────────────────────────┐
│  React 19 + TypeScript 工作台 (ui/src/)                                │
│  多会话状态机 / Message Parts / JSON Schema 工具卡 / 审批与纠偏        │
│  实时预算条 / 长期记忆管理 / Trace 时间轴 / Eval 回归看板              │
└───────────────────────────────┬────────────────────────────────────────┘
                                │ REST (/api/*) + SSE (Last-Event-ID)
┌───────────────────────────────▼────────────────────────────────────────┐
│  Spring Boot 3.5 Agent 后端 (cloud.haolo.agentdesk)                    │
│  ├── runtime/    ReAct 循环、步数/Token/超时闸门、取消注册表、SSE 广播 │
│  ├── checkpoint/ 运行态快照、HITL 审批挂起、CAS 幂等续跑、Steer 插话   │
│  ├── context/    Token 预算分区、Artifact 落盘、Compaction 与长期记忆  │
│  ├── tooling/    内置工具、MCP Client 动态路由、Docker 沙箱、安全隔离  │
│  └── observe/    Span Trace 树存储、Trajectory Eval 回归引擎           │
└───────┬───────────────────────┬────────────────────────┬───────────────┘
        │ X-Agent-Run-Id        │ stdio / Streamable HTTP│ --network=none
┌───────▼──────────┐   ┌────────▼────────┐      ┌────────▼──────────┐
│ 模型网关 (/v1/*) │   │ 外部 MCP Server │      │ 受限执行沙箱容器   │
│ 容灾与单Run熔断  │   │ 文档/工单/代码库 │      │ CPU/内存/超时硬限 │
└──────────────────┘   └─────────────────┘      └───────────────────┘
        │
┌───────▼────────────────────────────────────────────────────────────────┐
│  MySQL 8.4 (Flyway 管理)                                               │
│  sessions / runs / events / checkpoints / approvals / artifacts /      │
│  user_memories / trace_spans / eval_cases / eval_runs                  │
└────────────────────────────────────────────────────────────────────────┘
```

### 五条贯穿全书的工程铁律

1. **事件先落库、再推送**：SSE 只是传输通道，不是真相源；每条事件必先分配单调递增 `seq` 写入 `agent_events`，再广播给在线连接，刷新页面即可凭 `Last-Event-ID` 零丢失追平。
2. **等待人工绝不占线程**：遇到高危工具审批时立即写 Checkpoint、释放线程池与连接；审批回调通过数据库 CAS 状态锁原地续跑。
3. **身份与权限永远归服务端**：工具执行时的 `userId`、租户与白名单只从服务端会话读取，绝不信任模型生成的参数字段。
4. **外部观察一律视为不可信数据**：网页、知识库、MCP 工具返回全部包裹进数据边界并做大小截断，防止间接提示注入劫持写工具。
5. **没有评测基线就不算完成迭代**：改 Prompt、增减工具或换模型，必须过一遍 Trajectory Eval 对比通过率、平均步数与单 Run 成本。

## 2. 前后端共享 REST 契约

所有 `/api/*` 请求均携带服务端登录会话（Cookie 或 Bearer Token），错误体统一返回 `{ code, message, requestId }`：

| 领域 | 端点 | 方法 | 核心请求与返回 |
| --- | --- | --- | --- |
| 会话 | `/api/sessions` | `GET` / `POST` | 查询当前用户会话列表；新建会话并返回 `sessionId` |
| 启动运行 | `/api/runs` | `POST` | 入参 `{ sessionId, prompt, enabledTools?, maxSteps? }`；立即异步启动并返回 `{ runId, status: "running" }` |
| 事件流 | `/api/runs/{runId}/events` | `GET` (SSE) | 支持请求头 `Last-Event-ID`（或查询参数 `afterSeq`），回放缺失事件后无缝切入实时流 |
| 真取消 | `/api/runs/{runId}/cancel` | `POST` | 通知 `CancellationRegistry` 取消在途 LLM/工具调用，幂等返回 `{ status: "cancelled" }` |
| 人工审批 | `/api/runs/{runId}/approve` | `POST` | 入参 `{ approvalId, decision: "approve" \| "edit_and_approve" \| "reject", editedArgs?, reason? }`，CAS 续跑 |
| 中途纠偏 | `/api/runs/{runId}/steer` | `POST` | 入参 `{ instruction }`；写入待注入队列，Agent 在下一循环开头吸收新约束 |
| 工具与产物 | `/api/mcp/servers`、`/api/artifacts/{id}` | `GET` / `POST` | 管理外部 MCP Server 注册与健康状态；分页预览被截断的大工具输出 |
| 长期记忆 | `/api/memories`、`/api/memories/{id}` | `GET` / `DELETE` | 查看或删除系统为当前用户沉淀的跨会话记忆条目 |
| 观测与评测 | `/api/traces/{runId}`、`/api/evals/runs` | `GET` / `POST` | 拉取单次 Run 的完整 Span 树；从 Badcase 沉淀用例并触发批量回归评测 |

## 3. 前后端共享 SSE 事件协议（9 类标准事件）

这是把「Agent 过程可视化」做成一等公民的核心契约——**绝不把思考过程、工具状态和审批请求混在 Markdown 正文里让前端用正则硬抠**。每条 SSE 帧均带单调 `id: <seq>`，前端按 `event` 类型精准更新对应 `MessagePart`：

```text
id: 12
event: tool.call
data: {"runId":"run_01J...","seq":12,"step":2,"partId":"tc_02","tool":"mcp.tickets.create","risk":"WRITE_CONFIRM","args":{"title":"补充下单接口回归用例","priority":"P1"},"ts":1766495400120}
```

| `event` 类型 | 触发时机 | 关键载荷字段 | 前端状态机动作 |
| --- | --- | --- | --- |
| `run.started` | 新建运行进入循环 | `runId`, `sessionId`, `maxSteps`, `budgetTokens` | 切换会话为 `streaming`，初始化预算条 |
| `thought.delta` | 模型输出推理片段 | `step`, `partId`, `delta` | 增量追加到可折叠推理 Part |
| `tool.call` | 模型决定调用某工具 | `step`, `partId`, `tool`, `risk`, `args` | 渲染对应工具卡片（运行态） |
| `approval.required` | 命中 `WRITE_CONFIRM` 工具 | `approvalId`, `partId`, `tool`, `args`, `argsSchema`, `expiresAt` | 渲染可编辑审批卡，等待用户裁决 |
| `run.paused` | Checkpoint 落盘释放线程 | `runId`, `reason: "waiting_approval"`, `approvalId` | 切状态为 `paused_for_approval`，关闭 SSE 连接 |
| `tool.result` | 工具执行或驳回返回 | `step`, `partId`, `ok`, `summary`, `artifactId?`, `latencyMs` | 更新工具卡片为成功/失败态，挂接大产物预览入口 |
| `answer.delta` | 最终回复流式片段 | `partId`, `delta` | 经增量渲染闸门平滑写入正文 Part |
| `usage.updated` | 每步模型返回后 | `step`, `promptTokens`, `completionTokens`, `costUsd`, `contextRatio` | 刷新顶部步数、Token 与上下文占用进度条 |
| `run.finished` / `run.failed` | 正常收敛、取消或超限熔断 | `status` (`completed`/`cancelled`/`failed`), `errorCode?`, `totalMs`, `totalCostUsd` | 落定终态并关闭流，开放「查看 Trace / 反馈」入口 |

## 4. 双系列完整目录

### Spring Boot 后端系列（Java 21 / Spring Boot 3.5 / MySQL 8.4）

| 篇目 | 主题与攻克的核心问题 | 核心模块（`cloud.haolo.agentdesk`） |
| --- | --- | --- |
| [后端 01 · Spring Boot Agent Runtime、三道硬闸门与可续传 SSE 事件流](/blog/posts/agent-desk-be-01-runtime-and-sse/) | ReAct 循环、步数/Token/超时闸门、先落库再推 SSE、`Last-Event-ID` 断线追平与服务端真取消 | `runtime/AgentRuntimeService.java`、`EventStore.java`、`SseHub.java` |
| [后端 02 · Checkpoint 状态机与 Human-in-the-loop 挂起、改参审批与中途纠偏](/blog/posts/agent-desk-be-02-checkpoint-and-hitl/) | 工具风险分级、无线程占用挂起落盘、批准/改参/驳回三种裁决、数据库 CAS 幂等续跑与 Steer 队列 | `checkpoint/CheckpointStore.java`、`ApprovalService.java`、`SteerQueue.java` |
| [后端 03 · 上下文工程与双层记忆：工具裁剪、预算压缩与长期记忆治理](/blog/posts/agent-desk-be-03-context-and-memory/) | 解决长任务爆窗与上下文腐烂：Artifact 落盘分页回读、预算分区、Compaction 摘要压缩与长期记忆冲突更新 | `context/ContextBudgetManager.java`、`ArtifactStore.java`、`MemoryService.java` |
| [后端 04 · MCP Client 动态工具路由、受限执行沙箱与间接提示注入防线](/blog/posts/agent-desk-be-04-mcp-client-and-sandbox/) | 统一工具注册表、MCP stdio/HTTP 动态接入与摘除、无公网 Docker 沙箱、防间接提示注入与 SSRF 纵深防御 | `tooling/UnifiedToolRegistry.java`、`McpClientManager.java`、`SandboxExecutor.java` |
| [后端 05 · Trace 树可观测、Trajectory Eval 评测体系与 v1→v3 真实迭代闭环](/blog/posts/agent-desk-be-05-trace-eval-and-iteration/) | Span 树归因、JUnit 5 + Mock 确定性轨迹评测引擎，以及 30 题真实 Badcase 驱动 v1→v2→v3 演进复盘 | `observe/TraceRecorder.java`、`TrajectoryEvalRunner.java` |

### React 19 前端系列（TypeScript / Vite / Zustand）

| 篇目 | 主题与攻克的核心问题 | 核心模块（`ui/src/`） |
| --- | --- | --- |
| [前端 01 · fetch + ReadableStream 消费层、Last-Event-ID 断线续传与多会话状态机](/blog/posts/agent-desk-fe-01-stream-and-session-fsm/) | 抗分块截断解码、帧批处理调度、多会话并发不串流、刷新续传与双端真取消 | `stream/AgentStreamClient.ts`、`store/sessionMachine.ts` |
| [前端 02 · Message Parts 模型、细粒度订阅与 JSON Schema 动态工具卡片](/blog/posts/agent-desk-fe-02-parts-and-tool-cards/) | 消息拆 Part 建模、单 Part 订阅防卡顿、Schema 工具卡注册表、Artifact 懒加载与长列表治理 | `model/parts.ts`、`components/ToolCardRegistry.tsx` |
| [前端 03 · 信任与控制流：高危审批参数 Diff、拒批纠偏、中途插话与记忆管理](/blog/posts/agent-desk-fe-03-hitl-and-steer-ui/) | 可编辑参数审批卡与 409 冲突同步、驳回理由注入、运行中 Steer 插话、预算条与长期记忆面板 | `features/approval/ApprovalCard.tsx`、`features/memory/MemoryDrawer.tsx` |
| [前端 04 · Trace 时间轴调试台、Badcase 一键入库与 Eval 回归对比看板](/blog/posts/agent-desk-fe-04-trace-and-eval-console/) | 逐步 Span 耗时与上下文占比可视化、点踩一键沉淀评测集、多版本回归对比看板 | `features/trace/TraceDrawer.tsx`、`features/eval/EvalDashboard.tsx` |

## 5. 建议学习与联调路径

1. **先打通主链路（后端 01–02 + 前端 01–03）**：先把「流式事件 → 工具调用 → 挂起审批 → 改参续跑」这条最核心的 Agent 生命线跑顺，解决 80% 的真实交互与并发问题。
2. **再补工程深度（后端 03–04 + 前端 02）**：把长任务上下文压缩、长期记忆、MCP 动态工具和沙箱安全接进来，让 Agent 能处理真实生产复杂度而不翻车。
3. **最后立住迭代飞轮（后端 05 + 前端 04）**：搭起 Trace 树与 Trajectory Eval 回归台，学会拿数据而不是靠感觉迭代 Agent。

## 6. 与核心理论路线的逐章对照表

| 实战篇目 | 攻克的工程模块 | 对应理论深化章节 |
| --- | --- | --- |
| [后端 01 · Runtime 与 SSE](/blog/posts/agent-desk-be-01-runtime-and-sse/) | 自主循环、步数/预算闸门与 SSE 推流 | [③ 03 Loop 工程与故障控制](/blog/posts/agent-fullstack-roadmap-03-loop-engineering/) |
| [后端 02 · Checkpoint 与 HITL](/blog/posts/agent-desk-be-02-checkpoint-and-hitl/) | 零线程占用审批挂起、改参续跑与幂等 | [③ 05 主流框架与状态图编排](/blog/posts/agent-fullstack-roadmap-05-frameworks-langgraph-llamaindex-crewai/) |
| [后端 03 · 上下文与记忆](/blog/posts/agent-desk-be-03-context-and-memory/) | KV Cache 前缀治理、上下文压缩与长期记忆 | [③ 02 Context 工程](/blog/posts/agent-fullstack-roadmap-02-prompt-context-engineering/) · [③ 13 记忆系统](/blog/posts/agent-fullstack-roadmap-13-memory-personalization-and-graph-rag/) |
| [后端 04 · MCP Client 与沙箱](/blog/posts/agent-desk-be-04-mcp-client-and-sandbox/) | 动态工具发现、隔离沙箱与权限分级 | [③ 09 MCP 与 Skills 协议](/blog/posts/agent-fullstack-roadmap-09-mcp-and-skills-protocol/) · [③ 11 代码沙箱](/blog/posts/agent-fullstack-roadmap-11-code-sandbox-and-computer-use/) |
| [后端 05 · Trace 与 Eval 迭代](/blog/posts/agent-desk-be-05-trace-eval-and-iteration/) | Trace 树、Trajectory 回归与数据驱动迭代 | [③ 12 Agent 评测与可观测](/blog/posts/agent-fullstack-roadmap-12-agent-eval-and-observability/) · [③ 08 产品 Sense 与迭代](/blog/posts/agent-fullstack-roadmap-08-product-sense-and-iteration/) |
| [前端 01 · 流式与会话状态机](/blog/posts/agent-desk-fe-01-stream-and-session-fsm/) | 抗半包 SSE、取消竞态与多会话隔离 | [② 01 SSE 消费](/blog/posts/agent-frontend-roadmap-01-sse-fetch-readable-stream/) · [② 05 多会话状态机](/blog/posts/agent-frontend-roadmap-05-session-state-machine/) |
| [前端 02 · Message Parts 与工具卡](/blog/posts/agent-desk-fe-02-parts-and-tool-cards/) | 分片消息渲染与结构化工具卡片 | [② 04 Message Parts](/blog/posts/agent-frontend-roadmap-04-message-parts-model/) · [② 08 工具卡片](/blog/posts/agent-frontend-roadmap-08-tool-cards-and-schema/) |
| [前端 03 · HITL 审批与纠偏 UI](/blog/posts/agent-desk-fe-03-hitl-and-steer-ui/) | 审批改参、人机协同纠偏与防连点 | [② 09 信任、审批与控制](/blog/posts/agent-frontend-roadmap-09-trust-approval-and-control/) |
| [前端 04 · Trace 与 Eval 控制台](/blog/posts/agent-desk-fe-04-trace-and-eval-console/) | 调试工作台总装与回归对比看板 | [② 13 工作台总装与现代协议](/blog/posts/agent-frontend-roadmap-13-workbench-capstone-and-protocols/) |

[进入后端 01](/blog/posts/agent-desk-be-01-runtime-and-sse/) · [进入前端 01](/blog/posts/agent-desk-fe-01-stream-and-session-fsm/) · [返回项目合集](/blog/agent-desk/) · [进阶 L4：AgentStudio 多 Agent 协同](/blog/agent-studio/)
