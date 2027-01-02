---
title: '前端 02 · 单节点人工接管、共享黑板版本浏览与局部重跑'
published: 2026-12-23T22:30:00+08:00
updated: 2027-01-02T21:40:00+08:00
description: '赋予用户在多 Agent 协同中的外科手术式控制权：搭建共享黑板版本抽屉与单节点人工接管表单，处理 baseVersion 乐观锁 409 冲突合并，并在提交后精准触发下游局部重跑而不浪费已完成的泳道。'
tags: [前端, AgentStudio, Multi-Agent, React, TypeScript, 黑板模式, 交互设计]
category: MultiAgent协同实战
draft: false
---

> [!NOTE]
> [上一篇：前端 01 规划图确认与多泳道并发流](/blog/posts/agent-studio-fe-01-plan-and-multilane-stream/) · [下一篇：前端 03 证据溯源、返工 Diff 与成本看板](/blog/posts/agent-studio-fe-03-citation-diff-and-cost-view/) · [对应后端 02](/blog/posts/agent-studio-be-02-isolation-and-blackboard/) · [对应后端 03](/blog/posts/agent-studio-be-03-concurrency-critic-and-budget/) · [理论对照：② 09 信任、审批与控制](/blog/posts/agent-frontend-roadmap-09-trust-approval-and-control/)

Multi-Agent 系统最让用户绝望的瞬间是：**4 个泳道跑了 40 秒，其中 3 个都拿回了非常扎实的证据，唯独第 4 个 `verifier` 因为外部数据源波动降级了或者口径算偏了——如果产品只提供一个「重新生成」按钮，前面 3 个泳道的时间和钱全打了水漂。**

这一篇实现 AgentStudio 最具实用价值的协同交互：**共享黑板版本浏览器（`BlackboardInspector`）** 与 **单节点人工接管（`TakeoverDrawer`）**，让人类像外科医生一样只修正出问题的那一个节点，然后局部重跑受影响的下游汇总。

### 前端文件地图

| 文件（`ui/src/`） | 职责 |
| --- | --- |
| `features/blackboard/BlackboardInspector.tsx` | 展示全量黑板产物与 `v1 → v2 → v3` 版本切换、证据摘录与作者角色标签 |
| `features/takeover/TakeoverDrawer.tsx` | 单节点接管编辑器（改摘要、增删 Claim、补外部证据）、`baseVersion` 409 冲突提示与局部重跑触发 |

## 1. 共享黑板版本浏览器（`BlackboardInspector.tsx`）

黑板是所有角色交接信息的唯一事实面，前端必须把它做成一个随时可查的透明侧边抽屉（调用 `GET /api/studies/{id}/artifacts`）：

- **左侧产物索引**：列出当前研究已产出的全部 `artifactKey`（如 `kafka_ops_facts`、`cost_model`、`migration_risks`），每个条目附带最新版本号（`v2`）和作者徽章（`researcher` / `verifier` / `human_takeover`）；
- **顶部版本切换器**：支持切回任意历史版本，一眼对比 `v1`（初版）与 `v2`（Critic 打回返工版或人工接管版）的 `changeNote` 与结论变化；
- **证据强关联预览**：每条 `Claim` 下方列出它绑定的 `evidenceIds` 徽章，点击直接展开对应 `EvidenceRef` 的来源工具、摘录片段以及 `Artifact` 原文跳转按钮，杜绝无根论断混入黑板。

## 2. 单节点人工接管与乐观锁 409 冲突恢复（`TakeoverDrawer.tsx`）

当某泳道处于 `degraded`、`done` 或 `rework` 状态时，用户点击泳道底部的「人工接管」滑出 `TakeoverDrawer`：

1. **结构化表单而非裸 JSON 框**：把当前最新版的 `ArtifactPayload` 渲染为可视化编辑区——顶部改 `summary`，中部逐条编辑/新增 `claims` 并为每条标注来源（人工补充默认自动挂入一条 `sourceTool: "human_verified"` 的证据引用，保证依然通过后端的证据完整性校验），底部可勾选消除已解决的 `openQuestions`。
2. **携带 `expectedBaseVersion` 防静默覆盖**：打开抽屉时记住当前读到的 `baseVersion`；用户点击「保存并局部重跑下游」时提交给 `POST /api/studies/{id}/tasks/{taskId}/takeover`。
3. **优雅处理 `409 Conflict`**：如果用户在编辑的 30 秒内，后台返工的子 Agent 刚好提交了更新的 `v(N+1)`，后端乐观锁 CAS 会返回 `409`。前端**绝不能直接清空用户刚打的几百字**，而是弹出一个双栏冲突提示条：「后台已更新到 v2，点击加载最新版并与你的草稿合并」，保留用户草稿供其核对后再重新提交！

```tsx
async function submitTakeover(reRunDownstream: boolean) {
  if (saving) return;
  setSaving(true);
  setConflictLatest(null);
  try {
    const res = await fetch(`/api/studies/${studyId}/tasks/${taskId}/takeover`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({
        expectedBaseVersion: loadedVersion,
        payload: draftPayload,
        changeNote: changeNote.trim() || "人工接管修正黑板产物",
        reRunDownstream,
      }),
    });

    if (res.status === 409) {
      // 拉取最新黑板版本给用户对照，同时完整保留当前 draftPayload 不丢编辑内容
      const latest = await fetchLatestArtifact(studyId, artifactKey);
      setConflictLatest(latest);
      return;
    }
    if (!res.ok) {
      const err = await res.json();
      setError(err.message ?? `提交失败 (${res.status})`);
      return;
    }

    // 200 OK：后端已将受影响下游（如 synthesizer）重置并触发局部续跑，前端保持/续接多泳道 SSE
    onTakeoverCommitted();
    if (reRunDownstream) {
      await reconnectStudyStream(studyId);
    }
  } finally {
    setSaving(false);
  }
}
```

提交成功后，泳道板上该子任务立刻亮起蓝紫色 `人工已接管` 徽章，而未受影响的另外 3 个泳道保持绿勾不动，只有受影响的 `Synthesizer` 泳道重新进入脉动运行态——几秒钟就能看到吸收了人类专家意见的新版报告！

## 验收清单

- [ ] 打开 `BlackboardInspector`，确认能够按 `artifactKey` 与版本号（`v1` / `v2`）切换查看历史产物与证据摘录。
- [ ] 对一个 `degraded` 泳道点击「人工接管」，补充 1 条事实结论并勾选「局部重跑下游」，确认其余 3 个已完成泳道零重跑、仅 `Synthesizer` 重新运行并更新最终报告。
- [ ] 故意传入过期的 `expectedBaseVersion` 触发后端 `409`，确认页面展示最新后台版本提示且用户未提交的表单内容完好保留。

[下一篇 · 前端 03：报告逐段证据溯源、返工 Diff 审阅与多角色成本看板](/blog/posts/agent-studio-fe-03-citation-diff-and-cost-view/)
