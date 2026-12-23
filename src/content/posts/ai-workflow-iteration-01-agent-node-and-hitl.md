---
title: '迭代 01 · 混合编排进阶：在 DAG 引擎中新增 Agent 节点与人工审批挂起续跑'
published: 2026-12-23T21:00:00+08:00
description: '基于 Flowdesk 真实 Spring Boot DAG 引擎与 React Flow 画布，讲解 Workflow 嵌套 Agent 节点与 Human-in-the-loop 挂起审批的实现细节：无线程占用的 Checkpoint 暂停、CAS 防重续跑与前端参数修改放行。'
tags: [项目实战, AI全栈, Agent, 工作流, Java, Spring Boot, React Flow]
category: AI工作流实战
draft: false
---

> [!NOTE]
> 这是「AI 工作流自动化平台（Flowdesk）」的首篇增量迭代（基于 [项目总览](/blog/posts/ai-workflow-00-overview/) 与 [后端 03 并行与分支调度](/blog/posts/ai-workflow-be-03-engine/)、[后端 05 失败恢复](/blog/posts/ai-workflow-be-05-recovery/)）。合集页：[AI 工作流自动化平台](/blog/ai-workflow/) · [日志排障 Agent 演进](/blog/posts/ai-log-workshop-iteration-01-fixed-pipeline-to-agent/)

做完 Flowdesk v1 后，很多学习者会问一个直击本质的问题：**既然有了 Agent，还需要 DAG 工作流吗？或者反过来，有了 DAG 工作流，为什么还要在里面嵌 Agent？**

真实生产业务往往同时包含「必须 100% 确定执行的骨架」和「需要动态探索的局部」——以升级版客服工单场景为例：

```text
[start 接收工单]
       │
       ▼
[agent 智能核查节点]  ← 局部自主：按工单内容动态查订单状态 / 历史故障 / SLA 政策（1~4 步），拟定处理方案
       │
       ▼
[condition 是否涉及退款或升级 P0？]
     ├── yes ──▶ [approval 人工审批节点]  ← 挂起并释放线程；值班经理可改草稿、批准或驳回
     │              ├── approved ──▶ [http 执行派单/通知] ──▶ [end 完结]
     │              └── rejected ──▶ [text 记录驳回原因转常规队列] ──▶ [end 完结]
     └── no  ──▶ [text 直接生成常规回复] ──▶ [end 完结]
```

如果把整条链路做成纯自由 Agent，合规审批和条件分流极容易被模型跳过；如果只用 v1 的单次 `ai` 节点，它又没法在回复前自己决定查哪几张业务表。**外层 DAG 管确定性与审计、局部 `agent` 节点管动态检索推理、写操作前由 `approval` 节点挂起把关**，这就是企业级 AI 工程最稳健的「混合编排（Hybrid Orchestration）」。

这篇迭代直接基于现有 `cloud.haolo.flow` 源码（`Workflow.java`、`Engine.java`、`FlowController.java`）和 React Flow 前端，拆解这两个新节点的完整全栈改造。

## 1. 扩展图模型与端口校验（`Workflow.java`）

打开 `Workflow.java`，v1 的 `KINDS` 只包含 7 种节点。我们在不破坏原有图结构与拓扑分层的前提下做三处最小扩展：

1. **新增两种节点类型**：`KINDS` 扩充为 `Set.of("start", "ai", "agent", "http", "condition", "approval", "map", "text", "end")`。
2. **给 `approval` 节点赋予双出口端口**：和 `condition` 的 `yes`/`no` 一致，`approval` 节点的连线出口强制为 `approved` 与 `rejected`，且在 `layers()` 校验阶段就保证两条出边都已接好——防止审批人点完「驳回」流程悬空无处可去。
3. **给 `Step` 增加内部轨迹与审批载荷**：为 `Step` 补充可选字段 `subSteps`（记录 `agent` 节点内部的多步工具调用）与 `decision`（记录 `approval` 节点最终走的分支端口 `approved` 或 `rejected`）。

```java
// Workflow.java 端口校验增量片段
boolean isCondition = byId.get(edge.source()).kind().equals("condition");
boolean isApproval  = byId.get(edge.source()).kind().equals("approval");
if (isCondition) {
    check("yes".equals(edge.port()) || "no".equals(edge.port()), "条件节点出口仅支持 yes / no");
} else if (isApproval) {
    check("approved".equals(edge.port()) || "rejected".equals(edge.port()), "审批节点出口仅支持 approved / rejected");
} else {
    check("out".equals(edge.port()), "常规节点出口必须为 out");
}
```

而在 `Engine.evaluate()` 匹配上游边时，只需让 `approval` 节点把 `decision`（`approved`/`rejected`）与 `output`（批准后的最终文本）分离即可：

- `edge.port()` 匹配 `parent.decision()`（决定激活哪一条下游分支）；
- `{{approval_node_id}}` 与 `{{prev}}` 读取 `parent.output()`（把人工修改后的最终工单文案传给后续 `http` 或 `end` 节点）。

## 2. 最容易踩死的坑：绝不要占着线程等人工审批

看看 v1 的 `Engine.java`：

```java
private final ExecutorService jobs = Executors.newFixedThreadPool(3);
private final ExecutorService workers = Executors.newFixedThreadPool(6);
private final Semaphore capacity = new Semaphore(9);
```

新手实现 Human-in-the-loop 审批节点时，最常见的致命写法是在 `evaluate()` 里放一个 `CompletableFuture` 阻塞等待人工回调。只要有 6 条工单同时停在审批中，`workers` 线程池就会被 **100% 占满**，全站所有新工作流直接吃 `429` 或彻底假死，而且应用一重启，内存里的等待句柄全部蒸发！

### 正确做法：Checkpoint 挂起 + 释放线程 + CAS 续跑

Flowdesk v1 的 `Engine.java` 已经具备极好的断点续跑基因（`start()` 里遇到 `resume` 会把已成功的 `ok`/`skipped` 步骤装入 `done`，执行每一层时只跑 `!snapshot.containsKey(n.id())` 的节点）。我们把这套机制升级为真正的 **Checkpoint 挂起状态机**：

```text
running ──(命中 approval 节点)──▶ 落库 paused 快照 + 推送 WS 事件 + return 释放 capacity
                                          │
                                 (几分钟甚至几小时后)
                                          │
                  POST /api/runs/{id}/approve（CAS 抢占状态锁）
                                          │
                                          ▼
        approval 节点写为 ok(decision=approved/rejected, output=editedText)
                                          │
                                          ▼
                   重新 acquire capacity → 提交 jobs 续跑后续层级
```

在 `Engine.execute()` 中，进入每一层前先识别是否包含待审批节点：

```java
// Engine.java 挂起逻辑核心片段
for (var layer : layers) {
    var snapshot = Map.copyOf(done);
    var pending = layer.stream().filter(n -> !snapshot.containsKey(n.id())).toList();
    if (pending.isEmpty()) continue;

    // 1. 先检查本层是否有已被激活的 approval 节点
    Optional<Block> approvalNode = pending.stream()
            .filter(n -> n.kind().equals("approval"))
            .filter(n -> isActivated(n, graph.incoming(n.id()), snapshot))
            .findFirst();

    if (approvalNode.isPresent()) {
        Block gate = approvalNode.get();
        String draft = renderDraftForApproval(gate, graph.incoming(gate.id()), snapshot, input);
        done.put(gate.id(), Step.paused(gate.id(), gate.label(), draft));
        // 持久化全部前置快照 + 暂停态审批节点，并通过 WebSocket 通知前端
        store.update(owner, id, "waiting_approval", done.values());
        events.publish(owner, id, "waiting_approval", gate.id());
        // 关键：直接 return！finally 自动 release(capacity)，零线程占用
        return;
    }

    // 2. 常规并发层执行逻辑（沿用 v1）...
}
```

> [!WARNING]
> **注意并发同层的处理细节**：如果审批节点与另一个普通节点处在同一拓扑层，更稳妥的策略是在 `Workflow.layers()` 中要求 `approval` 节点单独占一层，或先跑完同层普通节点落盘后再进入 `waiting_approval`，避免续跑时出现半层重复执行副作用。

### 审批回调接口：用数据库 CAS 挡住双击与多人并发

新增端点 `POST api/runs/{id}/approve`：

```json
{
  "nodeId": "mgr_review",
  "decision": "approved",
  "editedOutput": "已核实订单 #8821 为库存超时，批准全额退款并派 P1 跟进。",
  "comment": "已电话确认客户诉求"
}
```

后端 `Engine.approve()` 必须做四重保护：

1. **状态与节点双重校验**：确认当前 Run 归属 `owner`、处于 `waiting_approval`，且 `nodeId` 正处于 `paused` 状态。
2. **数据库原子 CAS 抢占**：执行 `UPDATE workflow_runs SET state = 'running', steps_json = ? WHERE id = ? AND owner = ? AND state = 'waiting_approval'`，判断受影响行数必须等于 `1`；若为 `0`，说明已被另一个审批员或双击请求抢先处理，直接返回 `409 Conflict`。
3. **写回人工修正产物**：将审批节点的 `Step` 更新为 `state = "ok"`、`decision = req.decision()`、`output = editedOutput`（不超过 4,000 字上限，防止下游模板展开溢出）。
4. **重新入队续跑**：执行 `capacity.tryAcquire()` 获取执行配额并提交 `jobs.execute(...)`；若当前队列正好满载返回 `429`，事务回滚使状态保持 `waiting_approval`，审批员几秒后重试即可，绝不丢失进度。

## 3. 在 `Engine.evaluate()` 中落地受控 `agent` 节点

相比 v1 的 `case "ai"`（单次调用返回分类词），新增的 `case "agent"` 允许在一个工作流节点内部执行**受控多步工具循环**，同时严守三条边界：

1. **工具白名单声明在节点配置里**：节点 `text` 解析出目标指令、允许工具（如 `["lookup_sla", "search_kb", "query_order"]`）和步数上限（硬上限 `4`，防止单个节点拖垮整条工作流）。
2. **接模型网关 Run 治理**：调用上游模型时透传 `X-Agent-Run-Id: flow-{runId}-{nodeId}` 与 `X-Agent-Step`，享受网关层的单节点费用与死循环熔断。
3. **子步骤留痕不撑爆主输出**：Agent 节点最终只向 DAG 下游吐出不超过 4,000 字的结构化结论（供 `{{agent_node}}` 模板展开）；中间每一步的思考摘要、工具名、入参、耗时则存入 `Step.subSteps`，供前端调试抽屉按需展开。

```java
case "agent" -> {
    var cfg = AgentNodeConfig.parse(node.text()); // tools, maxSteps(<=4), goalPrompt
    var agentRes = connectors.runScopedAgent(
            "flow-" + runId + "-" + node.id(),
            render(cfg.goalPrompt(), variables),
            cfg.allowedTools(),
            Math.min(cfg.maxSteps(), 4));
    // 保存 subSteps 供持久化与前端展开；返回给下游的仅是最终收敛结论
    subStepsCollector.addAll(agentRes.subSteps());
    yield agentRes.finalOutput();
}
```

## 4. React Flow 前端增量：画布扩展、审批抽屉与内部 Trace

保持 `ui/src/types.ts`、`Canvas.tsx` 和 `main.tsx` 的极简结构，只加三处高价值交互：

1. **两类新节点视觉与双句柄**：
   - `agent` 节点显示「Agent · 最多 N 步」徽章与挂载的工具标签；
   - `approval` 节点渲染琥珀色外框与底部左右两个出口句柄（`approved` 绿色 / `rejected` 红色），拖拽连线时自动写入对应 `port`。
2. **WebSocket 驱动的待审批抽屉**：
   - `api/events` 推来 `waiting_approval` 事件后，右侧运行面板自动高亮对应 `paused` 节点并展开「人工审批卡」：展示上游 `agent` 节点生成的草稿文本，提供一个**可直接编辑的多行文本框**，下方并排「批准并继续（支持修改后放行）」与「驳回走降级分支」两个按钮，提交期间锁按钮防连点。
3. **Agent 节点子轨迹手风琴**：
   - 在运行历史与实时监视里点击 `agent` 节点，除了展示节点总耗时与最终输出，下方可展开 `subSteps` 列表（Step 1 查了什么工具、耗时多少、返回摘要），彻底解决「工作流里黑盒节点出错不知查哪」的痛点。

## 5. 全链路验收清单

- [ ] **拓扑与端口校验**：画布上拖入 `approval` 节点，若只连了 `approved` 没连 `rejected`，保存版本时 `POST api/versions` 返回 `400` 并精准提示缺少分支。
- [ ] **零线程占用压测**：连续启动 12 条均包含 `approval` 节点的运行（超过 `capacity = 9` 与 `workers = 6`），全部快速推进并停在 `waiting_approval`；此时再发起一条不含审批的普通流程，仍可立即执行成功，证明挂起态零占用线程和信号量。
- [ ] **重启恢复与修改放行**：在某条运行处于 `waiting_approval` 时重启 Spring Boot 容器，重启后调用 `POST api/runs/{id}/approve` 修改草稿文案并批准，验证下游 `end` 节点拿到的是人工修改后的新文案，且运行最终变为 `success`。
- [ ] **并发审批防重**：对同一条 `waiting_approval` 运行同时并发发送两次 `POST api/runs/{id}/approve`，验证一次返回 `200` 触发续跑，另一次返回 `409`，下游 `http` 派单节点只执行一次。
- [ ] **Agent 节点子轨迹可见**：运行包含 `agent` 节点的工单分流流程，确认前端能展开查看节点内部多步工具调用记录，且总输出受 4,000 字边界约束。

---

> **全链路拼图就位**：至此，你已经通过现有项目的三次迭代打通了 **L0 模型网关 Agent 熔断**、**L2 固定管线→自主 Agent 演进**、以及 **L2 DAG + Agent + 人工审批混合编排**。下一阶段我们将基于 **Java Spring Boot + React**，立项打造完整的 **L3 自主 Agent 工作台旗舰项目**，把流式事件协议、长短记忆、MCP Client、沙箱与 Eval 平台全部串成一体。
> [返回工作流实战合集](/blog/ai-workflow/) · [返回模型网关 Agent 迭代](/blog/posts/model-gateway-iteration-01-agent-observability/) · [返回项目实践](/blog/projects/)
