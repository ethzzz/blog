---
title: '00 · 项目总览：AgentStudio 多 Agent 深度研究与协同交付系统（Spring Boot + React 双系列）'
published: 2026-12-23T22:00:00+08:00
updated: 2027-01-02T21:35:00+08:00
description: '用 Java 21 + Spring Boot 3.5 + React 19 打造受控 Multi-Agent 深度研究与协同交付平台：先立清何时该用多 Agent 的三条硬判据，对齐多泳道 SSE 事件与共享黑板契约，再拆成后端 4 篇与前端 3 篇讲透并发协同、Critic 熔断与人工接管。'
tags: [AgentStudio, Multi-Agent, AI全栈, Spring Boot, React, 架构, 总览]
category: MultiAgent协同实战
draft: false
---

> [!NOTE]
> 这是「AgentStudio 多 Agent 协同系统」的共享总览（L4 高阶多 Agent 旗舰项目）。合集页：[AgentStudio 多 Agent 协同](/blog/agent-studio/) · [前置单 Agent 旗舰：AgentDesk](/blog/agent-desk/) · [模型网关底座](/blog/model-gateway/) · [理论深化：③ 10 多 Agent 架构](/blog/posts/agent-fullstack-roadmap-10-multi-agent-architecture/) · [前端机制：AI Agent 前端实战](/blog/agent-frontend-roadmap/)

市面上很多 Multi-Agent 演示看起来很炫——四五个角色在屏幕里互相寒暄聊天，结果跑完一看：**Token 花了单 Agent 的 6 倍、耗时长了 3 倍、角色之间还在传话中把关键数字传丢了**。

在动手写任何多 Agent 代码前，先立住第一条清醒的工程共识：**能用单 Agent + 工具分组搞定的任务，坚决不上 Multi-Agent**。只有在同时撞上以下三条硬瓶颈时，拆成多 Agent 才真正划算：

1. **上下文隔离刚需**：一项深度调研要并行读 4 类文档、跑 2 段沙箱验算脚本，如果全塞进一个 Agent 的消息栈，中间探索噪音会迅速引发上下文腐烂；拆成子 Agent 后，每个子任务只在干净的短窗口里干活，**只把精简验证过的结论交回主干**。
2. **异构并行提速**：查资料、核指标、写验算脚本彼此独立，单 Agent 串行要 80 秒，3 个专职 Sub-Agent 并发 25 秒就能全部交卷。
3. **独立反方审校（防止自卖自夸）**：同一个模型在同一个上下文里「刚写完结论立刻自我检查」，往往会顺着自己的思路盲目肯定；单独拉起一个不带生成包袱的 `Critic` 角色，只拿着「原始证据 + 成品报告」逐条挑刺，幻觉拦截率会高出一截。

**AgentStudio** 就是围绕这三条真实诉求设计的**深度研究与协同交付系统**：用户输入一个高复杂度课题（如「评估订单事件总线从 Kafka 迁移到 RocketMQ 的成本、风险与灰度方案」），系统依次经历「**规划确认 → 并行专职执行 → 共享黑板沉淀 → Critic 反思仲裁 → 溯源成稿**」，并允许人类在任意子任务跑偏时**单节点接管与局部重跑**。

## 1. 系统分层架构与协同边界

```text
┌─────────────────────────────────────────────────────────────────────────┐
│  React 19 多泳道协同工作台 (ui/src/)                                    │
│  可编辑任务规划图 / 4路并行泳道流 / 共享黑板抽屉 / 单节点人工接管        │
│  报告逐段证据溯源 / 返工 Diff 审阅 / 分角色成本与耗时看板               │
└────────────────────────────────┬────────────────────────────────────────┘
                                 │ REST (/api/studies/*) + 多泳道 SSE
┌────────────────────────────────▼────────────────────────────────────────┐
│  Spring Boot 3.5 协同引擎 (cloud.haolo.agentstudio)                     │
│  ├── planner/     PlannerService（结构化 DAG 规划 + 人工确认挂起）       │
│  ├── supervisor/  SupervisorEngine（Java 21 虚拟线程按层并发调度）       │
│  │                ├── Researcher Sub-Agent（文档/日志检索，独立窗口）    │
│  │                ├── Verifier   Sub-Agent（沙箱脚本/数据验算，独立窗口） │
│  │                └── Critic     Arbiter  （独立反方核验 + 最多2轮返工） │
│  ├── blackboard/  BlackboardStore（版本化 Artifact + 乐观锁 CAS）        │
│  └── eval/        MultiAgentEvalRunner（四层归因评测 + 角色成本账本）    │
└────────┬────────────────────────────────────────────┬───────────────────┘
         │ X-Agent-Parent-Run + X-Agent-Run-Id        │ 隔离工具/沙箱
┌────────▼──────────────┐                    ┌────────▼───────────────────┐
│ 模型网关 (/v1/*)      │                    │ MCP / 知识库 / Docker 沙箱 │
│ 父子联动全局预算熔断  │                    │ 按角色分配最小工具子集     │
└───────────────────────┘                    └────────────────────────────┘
```

### 四条防止多 Agent 失控的架构红线

1. **禁止无边界自由群聊**：采用「**Supervisor 主从委派 + 局部 Critic 反思**」，所有任务流转由 Java 代码调度器掌控，绝不让 Agent 之间自由互相点名聊到天荒地老。
2. **数据只走黑板、不传聊天记录**：子 Agent 之间绝不互传原始对话历史，所有交接物必须通过 `BlackboardStore` 写入带 Schema 与版本号的结构化 Artifact。
3. **硬性收敛闸门**：单子任务最多被打回返工 `2` 轮，整场研究全局 Handoff 上限 `12` 次，且通过 `X-Agent-Parent-Run` 接入模型网关单父 Run 硬费用上限。
4. **允许降级与局部人工接管**：某一路子任务超时或失败不炸毁全场，标记 `degraded` 并在前端暴露「人工改写黑板产物 + 局部重跑下游」入口。

## 2. 前后端共享 REST 与多泳道 SSE 契约

### REST 端点

| 端点 | 方法 | 职责与核心字段 |
| --- | --- | --- |
| `/api/studies` | `POST` | 提交研究课题与全局预算，触发 Planner 生成初始任务 DAG，返回 `{ studyId, status: "planning" }` |
| `/api/studies/{id}/plan/confirm` | `POST` | 用户审阅并提交修改后的 `tasks[]`（支持增删子任务与改写验收标准），确认后进入并行执行 |
| `/api/studies/{id}/events` | `GET` (SSE) | 多泳道统一事件流，支持 `Last-Event-ID` 断点追平 |
| `/api/studies/{id}/artifacts` | `GET` | 查询共享黑板全量 Artifact 与历史版本列表 |
| `/api/studies/{id}/tasks/{taskId}/takeover` | `POST` | 人工接管指定子任务：携带 `baseVersion` 乐观锁改写黑板产物，并选择是否局部重跑受影响下游 |
| `/api/studies/{id}/report` | `GET` | 获取最终带证据角标的交付报告、各轮 Critic 修订 Diff 及分角色成本拆解 |
| `/api/studies/evals/runs` | `POST` | 触发多 Agent 四层归因回归评测，返回按角色拆分的指标对照 |

### 多泳道 SSE 事件协议（与 AgentDesk 兼容扩展）

为了在一条 SSE 连接里同时承接 Planner、多个并行 Sub-Agent 与 Critic 的流式输出，所有泳道事件统一携带 `laneId`（对应 `taskId` 或 `planner` / `critic` / `synthesizer`）与 `role`：

```text
id: 42
event: lane.tool_result
data: {"studyId":"st_01J...","seq":42,"laneId":"task_verify_cost","role":"verifier","ok":true,"summary":"沙箱测算 RocketMQ 集群月成本低 28%","artifactKey":"cost_model","artifactVersion":1}
```

| `event` 类型 | 触发时机 | 前端对应动作 |
| --- | --- | --- |
| `plan.ready` | Planner 生成任务 DAG 并挂起 | 打开可编辑规划确认面板 |
| `lane.started` / `lane.delta` / `lane.tool_call` / `lane.tool_result` | 某泳道子 Agent 推理与调工具 | 按 `laneId` 隔离路由进对应泳道卡片，互不阻塞 |
| `blackboard.updated` | 某角色向黑板写入新版本 Artifact | 刷新黑板版本计数与证据徽章 |
| `critic.review` | Critic 给出评审分与返工清单 | 高亮被打回泳道并显示返工原因（记录返工轮次 `1/2`） |
| `lane.degraded` | 子任务超时/失败降级 | 泳道标琥珀色并亮起「人工接管」按钮 |
| `study.finished` | 汇总完成、取消或触达全局预算 | 展示最终可溯源报告、返工 Diff 与角色成本条 |

## 3. 双系列完整目录

### Spring Boot 后端系列（Java 21 / Spring Boot 3.5 / MySQL 8.4）

| 篇目 | 主题与攻克的核心问题 | 核心模块（`cloud.haolo.agentstudio`） |
| --- | --- | --- |
| [后端 01 · Multi-Agent 架构选型、任务规划图与计划确认闸门](/blog/posts/agent-studio-be-01-patterns-and-planner/) | 对比 4 种协同模式、落地结构化 Planner DAG 校验、挂起等待人工确认规划后再启动执行 | `planner/PlannerService.java`、`StudyPlanValidator.java` |
| [后端 02 · 子 Agent 上下文隔离、版本化共享黑板与并发写冲突治理](/blog/posts/agent-studio-be-02-isolation-and-blackboard/) | 杜绝上下文污染与平方级 Token 爆炸：独立子窗口装配、结构化交接 Schema、黑板乐观锁 CAS 与版本历史 | `blackboard/BlackboardStore.java`、`SubAgentContextFactory.java` |
| [后端 03 · 虚拟线程并发调度、Critic 反思仲裁与防踢皮球熔断](/blog/posts/agent-studio-be-03-concurrency-critic-and-budget/) | 按依赖层并发跑子 Agent、`X-Agent-Parent-Run` 父子联动预算熔断、单路失败降级与 Critic 最多 2 轮收敛闸门 | `supervisor/SupervisorEngine.java`、`CriticArbiter.java` |
| [后端 04 · 多 Agent 分层归因评测、成本拆分与 v1→v3 协同调优](/blog/posts/agent-studio-be-04-eval-and-cost-attribution/) | 拆分 Planner/Sub-Agent/Critic/Synthesizer 四层归因与角色成本账本，复盘 20 题实测 v1→v3 降本 71% 提质演进 | `eval/MultiAgentEvalRunner.java`、`RoleCostLedger.java` |

### React 19 前端系列（TypeScript / Vite / Zustand）

| 篇目 | 主题与攻克的核心问题 | 核心模块（`ui/src/`） |
| --- | --- | --- |
| [前端 01 · 可编辑规划图确认与多泳道并发 SSE 渲染治理](/blog/posts/agent-studio-fe-01-plan-and-multilane-stream/) | 规划前人工增删改子任务、按 `laneId` 拆独立订阅槽 + 统一帧合批器，保障 4 路并行流式 60fps 零卡顿 | `features/plan/PlanEditorModal.tsx`、`store/multiLaneStore.ts` |
| [前端 02 · 单节点人工接管、共享黑板版本浏览与局部重跑](/blog/posts/agent-studio-fe-02-takeover-and-blackboard-ui/) | 子任务跑偏或降级时人工改写黑板产物（带 `baseVersion` 冲突提示）并仅重跑受影响下游节点 | `features/takeover/TakeoverDrawer.tsx`、`features/blackboard/BlackboardInspector.tsx` |
| [前端 03 · 报告逐段证据溯源、返工 Diff 审阅与多角色成本看板](/blog/posts/agent-studio-fe-03-citation-diff-and-cost-view/) | 结论角标一键回溯到对应子 Agent 与工具证据、Critic 返工前后 Diff 对比、五角色 Token 与耗时拆解条 | `features/report/GroundedReportViewer.tsx`、`ReportDiffView.tsx` |

## 与核心理论路线的逐章对照表

| 实战篇目 | 协同核心机制 | 对应理论深化章节 |
| --- | --- | --- |
| [后端 01 · 协同模式与规划闸门](/blog/posts/agent-studio-be-01-patterns-and-planner/) | 选型判据、Planner DAG 与人工确认闸门 | [③ 10 多 Agent 架构与编排](/blog/posts/agent-fullstack-roadmap-10-multi-agent-architecture/) |
| [后端 02 · 上下文隔离与共享黑板](/blog/posts/agent-studio-be-02-isolation-and-blackboard/) | 子 Agent 独立短窗口与版本化 CAS 黑板 | [③ 02 Context 工程](/blog/posts/agent-fullstack-roadmap-02-prompt-context-engineering/) · [③ 10 多 Agent 架构](/blog/posts/agent-fullstack-roadmap-10-multi-agent-architecture/) |
| [后端 03 · 并发调度、Critic 与预算](/blog/posts/agent-studio-be-03-concurrency-critic-and-budget/) | 虚拟线程并发、反思返工上限与全局预算熔断 | [③ 03 Loop 工程与故障控制](/blog/posts/agent-fullstack-roadmap-03-loop-engineering/) · [③ 14 安全与模型运维](/blog/posts/agent-fullstack-roadmap-14-agent-security-and-model-ops/) |
| [后端 04 · 归因评测与成本核算](/blog/posts/agent-studio-be-04-eval-and-cost-attribution/) | 多角色 Token 归因与多 Agent 评测基线 | [③ 12 Agent 评测与可观测](/blog/posts/agent-fullstack-roadmap-12-agent-eval-and-observability/) |
| [前端 01 · 规划编辑与多泳道并发流](/blog/posts/agent-studio-fe-01-plan-and-multilane-stream/) | 按 `laneId` 粒度订阅与 60fps 帧合批渲染 | [② 06 订阅粒度](/blog/posts/agent-frontend-roadmap-06-subscription-granularity/) · [② 12 长列表与调度](/blog/posts/agent-frontend-roadmap-12-long-list-and-scheduling/) |
| [前端 02 · 单节点接管与黑板审阅](/blog/posts/agent-studio-fe-02-takeover-and-blackboard-ui/) | 人工改写产物、版本冲突保护与局部重跑 | [② 09 信任、审批与控制](/blog/posts/agent-frontend-roadmap-09-trust-approval-and-control/) |
| [前端 03 · 证据溯源、Diff 与成本视图](/blog/posts/agent-studio-fe-03-citation-diff-and-cost-view/) | 引用回溯、Critic 返工 Diff 与多角色成本拆解 | [② 13 工作台总装与现代协议](/blog/posts/agent-frontend-roadmap-13-workbench-capstone-and-protocols/) |

[进入后端 01](/blog/posts/agent-studio-be-01-patterns-and-planner/) · [进入前端 01](/blog/posts/agent-studio-fe-01-plan-and-multilane-stream/) · [返回项目合集](/blog/agent-studio/) · [理论深化：③ 10 多 Agent 架构](/blog/posts/agent-fullstack-roadmap-10-multi-agent-architecture/)
