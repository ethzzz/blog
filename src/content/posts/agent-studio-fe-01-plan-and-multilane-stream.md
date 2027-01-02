---
title: '前端 01 · 可编辑规划图确认与多泳道并发 SSE 渲染治理'
published: 2026-12-23T22:25:00+08:00
updated: 2027-01-02T21:40:00+08:00
description: '拆解 Multi-Agent 前端最核心的两个界面挑战：执行前的可编辑子任务规划确认面板，以及 4 路 Sub-Agent 并行推流下如何靠按 laneId 隔离订阅 + 跨泳道合帧批处理守住 60fps 零卡顿。'
tags: [前端, AgentStudio, Multi-Agent, React, TypeScript, SSE, 性能优化]
category: MultiAgent协同实战
draft: false
---

> [!NOTE]
> [项目总览与多泳道协议](/blog/posts/agent-studio-00-overview/) · [下一篇：前端 02 单节点人工接管与黑板浏览](/blog/posts/agent-studio-fe-02-takeover-and-blackboard-ui/) · [对应后端 01](/blog/posts/agent-studio-be-01-patterns-and-planner/) · [对应后端 03](/blog/posts/agent-studio-be-03-concurrency-critic-and-budget/) · [理论对照：② 06 订阅粒度](/blog/posts/agent-frontend-roadmap-06-subscription-granularity/) · [② 12 长列表与调度](/blog/posts/agent-frontend-roadmap-12-long-list-and-scheduling/)

单 Agent 的前端本质上是一条线性时间流；而到了 **Multi-Agent 工作台**，前端立刻面临两个全新的交互与性能挑战：

1. **执行前怎么让人类把关方向？** 不能只是把 Planner 的计划打印成一段纯文本，必须做成一张**可增、可删、可改验收标准、带依赖关系可视化**的规划确认面板；
2. **多路并发推流怎么不把浏览器卡死？** 当 3~4 个 Sub-Agent 同时通过一条 SSE 推送 `lane.delta`（每秒总计 200+ 帧），如果所有泳道共用同一个数组 state，整个工作台会陷入剧烈重渲染风暴。

这篇围绕 `PlanEditorModal` 与 `MultiLaneStreamStore`，把 Multi-Agent 前端的规划态与并发流骨架立起来。

### 前端文件地图

| 文件（`ui/src/`） | 职责 |
| --- | --- |
| `features/plan/PlanEditorModal.tsx` | 展示 Planner 生成的分层任务卡，支持增删子任务、改写验收标准与客户端环检测 |
| `store/multiLaneStore.ts` | 按 `laneId` 拆分的归一化泳道状态树 + `lastSeq` 断线续传去重 |
| `stream/multiLaneBatcher.ts` | 跨多泳道的统一 `requestAnimationFrame` 合帧器（每帧最多 1 次 store 提交） |
| `features/lanes/LaneBoard.tsx` | 并行泳道卡片网格（角色徽章、实时工具动态、返工轮次与降级告警） |

## 1. 可编辑规划图确认面板（`PlanEditorModal.tsx`）

收到 `plan.ready` 后，页面进入 `waiting_plan_confirm` 状态并展示按拓扑层排好的子任务卡片：

- **可编辑字段**：每个子任务卡片支持修改「任务目标（`goal`）」「验收标准（`acceptanceCriteria`）」「执行角色（`researcher` / `verifier`）」以及「删除该子任务」（`synthesizer` 终层汇总节点锁定不可删）；
- **增补子任务**：点击「+ 增加并行调研维度」可快速插入一个新子任务，自动挂入 `synthesizer` 的前置依赖列表；
- **前端即时环检测与上限提示**：复用轻量 Kahn 拓扑检查，用户若超过 8 个子任务或选出循环依赖，提交按钮即时置灰并给出中文提示；
- **幂等确认与无缝切流**：点击「确认计划并并行启动」发送 `POST /api/studies/{id}/plan/confirm`（按钮单飞锁防连点），拿到 `200` 后立刻保持/续接 `/api/studies/{id}/events` 切入多泳道实时视图。

## 2. 4 路并发推流如何守住 60fps：`MultiLaneStreamStore`

在多泳道 SSE 里，每秒可能交错涌入 `laneId = task_1`、`task_2`、`task_3` 的文字增量。性能优化的关键不在堆 `useMemo`，而在**两条数据结构与调度铁律**：

1. **按 `laneId` 彻底拆开归一化存储**：每个泳道卡片 `LaneCard` 只订阅 `useStudyStore((s) => s.lanesById[laneId])`，`task_1` 吐字时，`task_2`、`task_3` 和顶部导航栏 **0 次重渲染**；
2. **跨泳道统一 rAF 合帧器（`multiLaneBatcher.ts`）**：把同一 16ms 帧窗口内到达的所有泳道的 `lane.delta` 先聚进一个 `Map<laneId, string>`，在单次 `requestAnimationFrame` 回调里一次批量写进 store——不管并发开 2 路还是 6 路，React 每秒最多只收到 **60 次**状态更新！

```ts
export function createMultiLaneBatcher(
  commitDeltas: (deltas: Map<string, string>) => void,
) {
  const pending = new Map<string, string>();
  let rafId: number | null = null;
  let timerId: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    if (pending.size === 0) return;
    const snapshot = new Map(pending);
    pending.clear();
    commitDeltas(snapshot);
  };

  return {
    enqueue(laneId: string, delta: string) {
      pending.set(laneId, (pending.get(laneId) ?? "") + delta);
      if (rafId === null) {
        rafId = requestAnimationFrame(flush);
        // 后台标签页 rAF 会节流，加 40ms 兜底防止积压
        timerId = setTimeout(flush, 40);
      }
    },
    flushNow: flush, // 结构化事件（lane.tool_call / critic.review）到达前强制先冲刷文本
  };
}
```

## 3. 泳道卡片的信息分层设计（`LaneBoard.tsx`）

4 个 Sub-Agent 同时跑时，如果把每个子 Agent 的千字流水账全部展开在主屏，用户根本看不过来。每个 `LaneCard` 默认采用**高密度摘要态**，点击才展开完整推理细节：

| 卡片区域 | 展示内容 | 状态视觉反馈 |
| --- | --- | --- |
| 顶栏 | 角色徽章（`Researcher` 蓝 / `Verifier` 青 / `Critic` 紫）+ 任务标题 | `running` 脉动点、`done` 绿勾、`rework (1/2)` 橙标、`degraded` 琥珀警告 |
| 中栏 | 当前正在执行的工具名 + 最近 3 行流式摘要（自动截断不撑高卡片） | 遇到 `critic.review` 打回时置顶展示 Critic 缺陷批注 |
| 底栏 | 已用 Token / 配额比例 + 黑板产物版本徽章（如 `cost_model v2`） | `degraded` 或 `done` 态显示「查看黑板 / 人工接管」快捷按钮 |

## 验收清单

- [ ] 提交研究课题后弹出 `PlanEditorModal`，删除 1 个子任务并修改另一任务的验收标准，点击确认后核对泳道网格仅渲染修改后的子任务集合。
- [ ] 同时开启 4 路模拟高速推流（每路 50 chunks/s，总计 200 chunks/s），用 Chrome Performance 面板录制 10 秒，确认主线程帧率稳定在 55~60fps 且无长任务（> 50ms）掉帧。
- [ ] 仅在 `task_1` 推流期间用 React DevTools Profiler 验证 `task_2`、`task_3` 卡片渲染次数为 `0`。

[下一篇 · 前端 02：单节点人工接管、共享黑板版本浏览与局部重跑](/blog/posts/agent-studio-fe-02-takeover-and-blackboard-ui/)
