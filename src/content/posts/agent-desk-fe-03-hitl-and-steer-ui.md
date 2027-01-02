---
title: '前端 03 · 信任与控制流：高危审批参数 Diff、拒批纠偏、中途插话与记忆管理'
published: 2026-12-23T21:50:00+08:00
updated: 2027-01-02T21:40:00+08:00
description: '把 Agent 的可控性落到每一处交互细节：构建基于 JSON Schema 的可编辑审批卡与参数 Diff 高亮、409 冲突同步、续跑流无缝接回、运行中 Steer 插话条，以及实时预算条与透明长期记忆面板。'
tags: [前端, AgentDesk, Agent, HITL, React, TypeScript, 交互设计]
category: AgentDesk全栈实战
draft: false
---

> [!NOTE]
> [上一篇：前端 02 Message Parts 与工具卡片](/blog/posts/agent-desk-fe-02-parts-and-tool-cards/) · [下一篇：前端 04 Trace 与 Eval 控制台](/blog/posts/agent-desk-fe-04-trace-and-eval-console/) · [对应后端 02](/blog/posts/agent-desk-be-02-checkpoint-and-hitl/) · [对应后端 03](/blog/posts/agent-desk-be-03-context-and-memory/) · [理论对照：② 09 信任、审批与控制](/blog/posts/agent-frontend-roadmap-09-trust-approval-and-control/)

决定用户敢不敢把真实工作交给 Agent 的，往往不是模型多聪明，而是**出岔子前人类能不能看得清、改得动、停得住**。

在普通对话框里，模型一旦开始执行，底部输入框变灰、用户只能干瞪眼，这在多步 Agent 场景里是非常糟糕的体验。这一篇围绕「**信任与控制（Trust & Control）**」落地四块关键交互：可编辑参数的审批卡、运行中 Steer 插话条、实时预算与上下文仪表条、以及透明可控的长期记忆面板。

### 前端文件地图

| 文件（`ui/src/`） | 职责 |
| --- | --- |
| `features/approval/ApprovalCard.tsx` | JSON Schema 动态编辑表单、AI 原始值 vs 人工修改值 Diff 标注、三态提交与 409 同步 |
| `features/composer/SteerInputBar.tsx` | 运行中从「禁用」切为「中途插话纠偏（Steer）」+「停止任务」控制栏 |
| `features/header/BudgetStatusBar.tsx` | 展示步数进度、上下文占用率（70% 预警与压缩提示）及本次 Run 实时费用 |
| `features/memory/MemoryDrawer.tsx` | 长期记忆透明抽屉，支持按分类查看与一键删除 |

## 1. 高危审批卡：先看清、能改参、敢驳回（`ApprovalCard.tsx`）

后端在命中 `WRITE_CONFIRM` 工具后会先后推送 `approval.required` 与 `run.paused`。前端渲染的审批卡不是简单的「确定 / 取消」弹窗，而是一份**带字段级编辑能力与 Diff 高亮的操作审阅单**：

1. **按 `argsSchema` 自动生成表单控件**：字符串、枚举（`enum` 渲染下拉框）、布尔值、数字与数组分别映射受控输入，必填项带星标并在点击提交前做本地预检。
2. **字段级 Diff 视觉对比**：一旦用户改了某个字段（例如把模型填的 `priority: "P0"` 改成了 `"P2"`），该字段右上角立刻出现 `已修改（原值: P0）` 胶囊标签，同时主按钮文案自动从「批准执行」切换为「**修改参数并放行**」——让用户明确感知自己改了哪里。
3. **驳回必须留一句理由**：点击「驳回」展开一行紧凑输入框（支持快捷标签如「优先级过高」「先不要写入，仅输出方案」），提交 `decision: "reject"` 后把人类意图喂回 Agent 调整方案，而不是让整个任务白跑。
4. **单飞提交锁 + 409 冲突恢复 + 自动重接 SSE**：

```tsx
async function submitDecision(decision: "approve" | "edit_and_approve" | "reject") {
  if (submitting) return; // 防连点单飞锁
  setSubmitting(true);
  setErrorMsg(null);
  try {
    const res = await fetch(`/api/runs/${runId}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({
        approvalId: part.approvalId,
        decision,
        editedArgs: decision === "edit_and_approve" ? draftArgs : undefined,
        reason: decision === "reject" ? rejectReason.trim() : undefined,
      }),
    });

    if (res.status === 409) {
      // 多标签页并发：另一侧已审批完毕，直接带 lastSeq 重连事件流同步最新现场
      await reconnectRunStream(sessionId, runId);
      return;
    }
    if (!res.ok) {
      const err = await res.json();
      setErrorMsg(err.message ?? `提交失败 (${res.status})`);
      return;
    }

    // 200 OK：后端已 CAS 切换为 running 并开始续跑，前端立即无缝接回 SSE
    markApprovalSubmitted(part.id, decision);
    await reconnectRunStream(sessionId, runId);
  } finally {
    setSubmitting(false);
  }
}
```

## 2. 运行中途「插话纠偏」（`SteerInputBar.tsx`）

配合后端 02 的 `POST /api/runs/{runId}/steer`，底部输入框根据当前会话状态机自动切换形态：

- **`idle` 态**：常规任务输入框 + 工具组开关（如「知识库」「工单」「Python 沙箱」）+ 发送按钮；
- **`streaming` 态**：不把输入框置灰！而是将占位符切换为「*运行中可补充约束，将在 Agent 下一步生效（如：只看近 24 小时数据）*」，右侧并排「**插入指示**」与红色「**停止**」按钮；
- **`paused_for_approval` 态**：输入框提示「请先在上方审批卡完成裁决」，并附带快捷滚动锚点一键定位到待审批卡片，防止长对话里找不到卡在哪。

当后端在下一步循环开头消费掉队列并推回 `steer.applied` 事件时，消息流里立刻插入一条柔和的 `system_notice` 提示条（「已吸收你的补充约束，正在调整第 4 步执行」），形成极佳的协同手感。

## 3. 实时预算与上下文仪表条（`BudgetStatusBar.tsx`）

Agent 跑了多少步、上下文有没有快爆窗、花了多少钱，不能只藏在后台日志里。在会话顶栏常驻一条极轻量的状态条（仅订阅 `session.usage` 字段，零额外重渲染）：

| 指标 | 展示形态 | 阈值交互反馈 |
| --- | --- | --- |
| 步数进度 | `步数 3 / 10` | 达到 80% 变琥珀色提示即将触顶 |
| 上下文占用 | `上下文 58%` 细进度条 | 超过 70% 预警；触发后端 03 Compaction 后瞬间回落并弹出「已自动压缩早期历史，保留关键约束」轻提示 |
| 本次费用 | `\$0.014`（来自模型网关回传） | 悬停显示 `promptTokens` / `completionTokens` 拆分 |

## 4. 透明长期记忆面板（`MemoryDrawer.tsx`）

很多用户对 AI 的「长期记忆」既爱又怕——怕它记住一条错误的偏好以后每次都带偏。侧边栏提供「我的记忆」抽屉：

- 调用 `GET /api/memories` 按 `preference`（偏好）、`project_rule`（项目规范）、`workflow_habit`（流程习惯）分组展示；
- 每条记忆标明 `memory_key`、内容与来源时间，提供一键删除按钮（乐观更新 + `DELETE /api/memories/{id}`，失败自动回滚并提示）。

## 验收清单

- [ ] 触发写操作审批卡后修改其中 1 个参数，确认该字段展示原值 Diff 标签、按钮变为「修改参数并放行」，点击后无缝续接 SSE 流并看到工具使用新参数执行。
- [ ] 打开两个浏览器标签页同时停在同一审批卡，先在标签页 A 点批准，再在标签页 B 点批准，验证标签页 B 收到 `409` 后自动同步最新流状态且不报错崩溃。
- [ ] 在长任务第 2 步运行期间通过底部栏发送一条 Steer 约束，验证不中断当前工具，且第 3 步立刻遵循新约束。
- [ ] 在「我的记忆」抽屉删除一条记忆后刷新页面，确认列表与新会话上下文中均已彻底移除。

[下一篇 · 前端 04：Trace 时间轴调试台、Badcase 一键入库与 Eval 回归对比看板](/blog/posts/agent-desk-fe-04-trace-and-eval-console/)
