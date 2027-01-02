---
title: '后端 03 · 虚拟线程并发调度、Critic 反思仲裁与防踢皮球熔断'
published: 2026-12-23T22:15:00+08:00
updated: 2027-01-02T21:40:00+08:00
description: '实现 AgentStudio 核心编排引擎：用 Java 21 虚拟线程按依赖层并发调度子 Agent，透传 X-Agent-Parent-Run 联动网关熔断，处理单路超时降级、Critic 定向返工收敛闸门，以及人工接管后的局部下游重跑。'
tags: [后端, AgentStudio, Multi-Agent, 并发, Critic, Java, Spring Boot]
category: MultiAgent协同实战
draft: false
---

> [!NOTE]
> [上一篇：后端 02 上下文隔离与共享黑板](/blog/posts/agent-studio-be-02-isolation-and-blackboard/) · [下一篇：后端 04 分层归因评测与协同调优](/blog/posts/agent-studio-be-04-eval-and-cost-attribution/) · [对应前端 01](/blog/posts/agent-studio-fe-01-plan-and-multilane-stream/) · [模型网关父子熔断](/blog/posts/model-gateway-iteration-01-agent-observability/) · [理论对照：③ 03 Loop 工程](/blog/posts/agent-fullstack-roadmap-03-loop-engineering/) · [③ 14 安全与模型运维](/blog/posts/agent-fullstack-roadmap-14-agent-security-and-model-ops/)

把规划图和共享黑板立住后，真正让多 Agent 系统在生产环境稳稳跑起来的，是中间层的**调度与仲裁引擎**：

- 并行跑 3 个子 Agent 时，其中 1 个调外部接口超时 45 秒怎么办？整场研究直接报错报废吗？
- Critic 评审发现报告里某条数据没算对，是把所有子 Agent 全部重跑一遍，还是只定向打回 `verifier` 返工？
- 万一 `Critic` 每次都能挑出新毛病、`Verifier` 改完又过不了，两个角色互相踢皮球把费用刷爆怎么办？
- 人类在前端接管改写了一个子任务的黑板产物，怎么做到只重跑受影响的下游节点，而不浪费前面已查好的 3 份证据？

这篇在 `SupervisorEngine` 与 `CriticArbiter` 里把这四个高频生产难题一次拆干净。

### 后端文件地图

| 类 / 文件 | 职责 |
| --- | --- |
| `supervisor/SupervisorEngine.java` | 按拓扑层并发调度 Sub-Agent、单路降级容错与局部下游重跑 |
| `supervisor/SubAgentRunner.java` | 单泳道执行器，透传 `X-Agent-Parent-Run` 与单任务 `tokenQuota` |
| `supervisor/CriticArbiter.java` | 规则预检 + 独立模型反方核验、生成定向返工单与防踢皮球硬上限 |
| `supervisor/TakeoverService.java` | 接收人工修改的黑板产物并计算 DAG 受影响下游子图触发局部重跑 |

## 1. 按层虚拟线程并发与单路降级容错（`SupervisorEngine`）

用户确认任务规划图后，`StudyPlanValidator.validateAndLayer()` 已经把任务切成了有序拓扑层（例如第 1 层是 3 个并行 `researcher`/`verifier`，第 2 层是唯一的 `synthesizer`）。

`SupervisorEngine` 使用 Java 21 虚拟线程并发推进同一层的任务，但绝不用 `allOf().join()` 一出错就把整场研究直接炸掉——而是为每个子任务独立包裹超时（45 秒）与异常兜底：

```java
@Service
public final class SupervisorEngine {
    private static final Duration TASK_TIMEOUT = Duration.ofSeconds(45);
    private static final int MAX_REWORK_PER_TASK = 2;

    private final ExecutorService vtExecutor = Executors.newVirtualThreadPerTaskExecutor();

    private void runParallelLayer(String studyId, List<StudyPlan.TaskSpec> layer) {
        List<CompletableFuture<Void>> futures = layer.stream()
                .map(task -> CompletableFuture.runAsync(() -> executeSingleTask(studyId, task), vtExecutor))
                .toList();
        futures.forEach(CompletableFuture::join); // 单任务内部已捕获异常转 degraded，不会连坐同层兄弟
    }

    private void executeSingleTask(String studyId, StudyPlan.TaskSpec task) {
        if (!budgetGuard.tryConsumeHandoff(studyId)) {
            markDegraded(studyId, task, "达到整场研究全局 Handoff 上限，已触发收敛保护");
            return;
        }
        eventHub.emit(studyId, "lane.started", Map.of(
                "laneId", task.taskId(), "role", task.role(), "title", task.title()));
        try {
            // 关键：透传 X-Agent-Parent-Run = studyId，让模型网关把所有子任务费用合并计入根预算
            ArtifactPayload payload = CompletableFuture
                    .supplyAsync(() -> subAgentRunner.run(studyId, task), vtExecutor)
                    .orTimeout(TASK_TIMEOUT.toMillis(), TimeUnit.MILLISECONDS)
                    .join();

            int baseVer = blackboardStore.latestVersion(studyId, task.outputArtifactKey());
            var saved = blackboardStore.appendVersion(
                    studyId, task.outputArtifactKey(), baseVer, task.role(),
                    task.taskId(), payload, "Sub-Agent 完成提交");
            taskRepo.updateStatus(studyId, task.taskId(), "done");
            eventHub.emit(studyId, "blackboard.updated", Map.of(
                    "laneId", task.taskId(), "artifactKey", saved.artifactKey(), "version", saved.version()));
        } catch (Exception ex) {
            // 单路失败优雅降级：写一条诚实标注缺口的降级占位产物，不拖垮其他成功泳道
            markDegraded(studyId, task, "子任务执行超时或工具异常: " + rootMessage(ex));
        }
    }
}
```

### 为什么单路降级比全局失败重要得多？

深度研究往往依赖 3~4 个不同外部源（知识库、监控指标、工单、沙箱）。现实线上某个外部源偶发抖动太常见了。优雅降级把失败子任务标记为 `degraded`，写入一条带 `openQuestions: ["因监控接口超时，缺少该时段 QPS 实测数据"]` 的诚实占位产物，既保住了其余 3 路辛苦查回的成果，又在前端点亮「人工接管」按钮，让用户决定是直接采纳降级报告还是手动补一段数据局部重跑。

## 2. Critic 反思仲裁与「防踢皮球」硬收敛闸门（`CriticArbiter`）

当 `Synthesizer` 读完全量最新黑板产物生成初稿（`report` v1）后，调度器把初稿连同所有上游黑板 `evidenceRefs` 交给 `CriticArbiter`。

为了避免把 Critic 做成「花钱买一句夸奖」或「无限吹毛求疵」，我们采用 **「确定性规则预检 + 独立反方模型核验」** 两步仲裁：

1. **规则预检（0 Token、耗时 < 5ms）**：
   - 核对报告中每一个引用角标 `[ev_xxx]` 是否真实存在于黑板 `evidenceRefs` 中；
   - 核对每个被标记为 `degraded` 的子任务缺口是否在报告「局限与待核实」章节如实披露（防止 `Synthesizer` 偷偷把缺失维度编圆了）；
   - 若规则预检直接抓出硬伤，省掉一次 Critic 模型调用，直接生成定向返工单！
2. **独立模型反方核验**：
   - 只检查三件事：**逻辑矛盾**（例如 A 泳道说成本降 28%，结论段写成了降 50%）、**越界推断**（证据只测了单节点却宣称集群无瓶颈）、**漏答核心约束**；
   - 若判定不通过，必须返回**具体到 `targetTaskId` 的返工单**（`ReworkOrder(targetTaskId, defect, fixInstruction)`），而不是笼统说「重写整份报告」。

### 三道防踢皮球熔断锁

```java
public record CriticDecision(
        boolean approved,
        int score,                         // 0~100
        List<ReworkOrder> reworkOrders,    // 定向打回的具体子任务
        List<String> unresolvedWarnings    // 触顶强制收敛时留给人类复核的清单
) {}
```

调度器拿到 `CriticDecision` 后严格按三条红线执行：
1. **单子任务返工硬上限 `MAX_REWORK_PER_TASK = 2`**：某子任务已返工满 2 次仍被 Critic 挑刺，不再循环——转为收敛并把分歧写进 `unresolvedWarnings` 交由人类拍板；
2. **全局 Handoff 上限 `max_handoffs = 12`** 与 **模型网关 `X-Agent-Parent-Run` 总费用上限**：任一触顶立即停止返工，基于当前最新版本产物封稿；
3. **只重跑被打回的局部**：如果 Critic 只打回了 `task_verify_cost`，调度器只重跑 `task_verify_cost`（带上 `fixInstruction` 生成 `cost_model` v2）与下游 `synthesizer`（生成 `report` v2），其余 2 个已通过的 `researcher` 泳道零重复消耗！

## 3. 人工接管与局部下游重跑（`TakeoverService`）

当用户在前端看到某泳道跑偏或变成 `degraded`，提交 `POST /api/studies/{id}/tasks/{taskId}/takeover`（传入修改后的 `ArtifactPayload` 与 `expectedBaseVersion`）时：

1. 先经 `BlackboardStore.appendVersion(..., "human_takeover", ...)` 过乐观锁 CAS 写入新版本（若后台刚好同时写完，返回 `409 Conflict` 提示用户先看最新版）；
2. 将该子任务状态标记为 `taken_over`；
3. 在任务 DAG 上做一次从 `taskId` 出发的 BFS 找出所有受影响的下游节点（通常是 `synthesizer`），**仅把这些下游节点重置为 `pending` 并唤醒 `SupervisorEngine` 局部续跑**，几秒钟内产出融合人类修正的新版报告 `v(N+1)`！

## 验收清单

- [ ] 模拟 3 路并行子任务中 1 路外部工具休眠 50 秒触发超时，验证该泳道标记 `degraded` 且推送 `lane.degraded`，其余 2 路正常完成并最终产出诚实标注缺口的报告。
- [ ] 故意让 `verifier` 首次返回一处与问题矛盾的估算，验证 `CriticArbiter` 仅定向打回 `verifier` 返工生成 `v2` 并触发 `synthesizer` 更新报告，未打回的 `researcher` 零重跑。
- [ ] 将测试 Critic 桩设为永远返回 `approved = false`，验证单任务返工满 2 次后立刻强制收敛结束，绝不死循环。
- [ ] 通过模型网关控制台查询该 `studyId`（`X-Agent-Parent-Run`），确认父任务与全部子任务调用费用已正确聚合。

[下一篇 · 后端 04：多 Agent 分层归因评测、成本拆分与 v1→v3 协同调优](/blog/posts/agent-studio-be-04-eval-and-cost-attribution/)
