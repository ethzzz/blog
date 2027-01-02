---
title: '前端 03 · M3 工作台：Agent 工具轨迹卡、交互式自测卡、可编辑 HITL 审批面板与同源 LocalStorage 同步'
published: 2026-12-30T19:05:00+08:00
updated: 2027-01-02T21:25:00+08:00
description: '拆解 Haolo Space 伴学导师 M3 前端实战（React + TypeScript + Vite）：零推翻复用 M0 统一 SSE 契约，增量落地智能路由/Agent 切换、工具轨迹卡、即点判题随堂自测卡、支持跨刷新恢复的可编辑 HITL 闪卡审批面板，以及与 Haolo Space 速查卡工具完全对齐的同源 LWW LocalStorage 同步。'
tags: [前端, Study Copilot, React, TypeScript, HITL, LocalStorage, SSE]
category: 伴学Agent实战
draft: false
---

> [!TIP]
> **教材学习卡 · 伴学前端 03（M3 工具卡片、HITL 审批与同源同步）**
> - **前置依赖**：[前端 02：多轮追问与评测基线面板](/blog/posts/study-copilot-fe-02-multiturn-and-eval-panel/) · [并行后端 03：LangGraph 1.3 状态图与 HITL 审批](/blog/posts/study-copilot-be-03-langgraph-hitl-and-lww-sync/)
> - **本篇产出**：零推翻扩展 SSE 状态机承接工具轨迹卡、即点判题自测卡、跨刷新恢复的可编辑 HITL 审批卡及同源 LWW LocalStorage 同步器。
> - **理论对照**：[② 07 Agent 事件协议](/blog/posts/agent-frontend-roadmap-07-agent-event-protocol/) · [② 08 工具卡片与 Schema](/blog/posts/agent-frontend-roadmap-08-tool-cards-and-schema/) · [② 09 信任、审批与控制](/blog/posts/agent-frontend-roadmap-09-trust-approval-and-control/)

很多 Agent 项目做到「接工具 + 人工审批（HITL）」这一步时，前端往往会迎来一次惨烈重写：原先按普通 Chat 写的流式状态机根本塞不下「挂起中」「审批表单」「恢复流式输出」「跨页刷新继续审批」这些新状态。

而在 **Haolo Space AI 伴学导师 M3** 中，由于我们在 M0 就把 8 类统一 SSE 帧契约定好了，M2 又把多轮线程收拢成了清晰的 `StudyTurn[]`，这一次我们只新增了 1 个同源同步模块（`notelabMemorySync.ts`），并在既有 5 个文件上增量扩展，就干净利落地承接了全部 LangGraph + HITL 交互体验。

---

## 1. M3 前端文件改动地图

| 文件（`ai-lab/frontend/src/`） | M3 新增能力 |
| --- | --- |
| `api/types.ts` | 新增 `StudyToolCall`、`StudyQuizCard`、`StudyFlashcardDraft`、`StudyPendingApproval` 与 4 类 M3 SSE 事件联合类型 |
| `api/study.ts` | `streamStudyRun` 支持 `agent_mode` 透传；新增 `streamStudyResume(runId, payload, onEvent)` 对接审批恢复 SSE 流 |
| `lib/notelabMemorySync.ts` | **同源 LWW + 墓碑本地同步器**：审批写入成功后安全合入 `localStorage("notelab.memory.v1")` 并广播 `notelab:memory-changed` |
| `features/study/useStudy.ts` | 统一 `applySseEvent` 分发器、`waiting_approval` 阶段、`resumeApproval` 并发锁、历史记录 `⏸` 挂起单一键恢复 |
| `features/study/StudyView.tsx` | 顶部 `智能路由 / Agent 工具` 开关、`QuizCardsBlock` 自测卡、`ApprovalFlashcardsCard` 可编辑审批卡、工具轨迹卡与复习直达条 |
| `styles/study.css` | 基于现有 CSS 变量扩展工具卡、自测卡正误态、审批卡编辑表单与同步成功提示条（亮/暗主题零硬编码） |

---

## 2. 一套 `applySseEvent` 吃下「首轮运行」与「审批恢复」两条流

M3 最核心的前端设计决定，是把 `streamStudyRun`（`POST api/study/runs`）和 `streamStudyResume`（`POST api/study/runs/:id/resume`）的流式帧消费**收拢到同一个 `applySseEvent(tid, ev)` 分发函数里**。

这样一来，无论是首轮执行过程中推送的 `step_status / tool_call / tool_result / quiz_cards / approval_required`，还是人类点下「批准」后恢复流里推回来的 `tool_result / token / done`，都会自动落到同一条 `StudyTurn` 上：

```ts
case 'approval_required':
  patchTurn(tid, (t) => ({
    ...t,
    runUuid: ev.run_id || t.runUuid,
    phase: 'waiting_approval',
    pendingApproval: {
      run_id: ev.run_id,
      version: ev.version,
      action_type: ev.action_type,
      tool_name: ev.tool_name,
      call_id: ev.call_id,
      idempotency_key: ev.idempotency_key,
      items: ev.items || [],
    },
  }))
  setPhase('waiting_approval')
  break
```

### 两个不可偷懒的交互细节

1. **刷新页面或服务端 `pm2 restart` 后依然能无缝继续审批**：
   左侧历史侧栏在映射 `StudyHistoryItem` 时，对 `status === 'waiting_approval'` 的记录自动加上 `⏸ ` 前缀与「待审批」提示。用户第二天重新打开页面、甚至服务器刚重启完，只要点开这条历史记录，`onOpenHistory` 就会把后端落盘的 `run_uuid`、`pending_approval`（含乐观锁 `version` 与 `idempotency_key`）原样装回当前轮次，审批面板立刻重新浮现，点下「批准」即可接着从 SQLite Checkpoint 原地续跑。
2. **前端并发防连点 + 后端 CAS 双重兜底**：
   点击审批按钮前先检查 `if (!target || !pa || target.resuming) return`，立刻把 `resuming: true` 置上并禁用全部输入框和按钮；即使极端场景下多个标签页同时打开同一张审批单并发点击，后端的乐观锁 `version` CAS 也会返回 `409 Conflict` 并清晰展示错误提示，绝不会双写。

---

## 3. 三类 M3 交互卡片的组件设计（`StudyView.tsx`）

### 3.1 工具调用轨迹卡（`.st-tool-card`）

每次 Agent 自主调用工具，界面都会在回答上方展示结构化轨迹卡，而不是把工具调用藏进黑盒：
- 标出工具名（如 `🛠️ get_my_study_progress`、`🛠️ propose_flashcards`）与毫秒耗时；
- 对写操作自动亮出 `HITL 写确认` 徽标，若命中服务端幂等保护则展示 `幂等去重` 徽标；
- 展示人类可读的结果摘要（例如「读取学习进度：已完成 12 节 / 进行中 2 节」「已按 LWW+墓碑安全合并写入 2 张速查卡」）。

### 3.2 交互式随堂自测卡（`QuizCardsBlock`）

当用户让伴学导师「围绕 RAG 混合检索出 3 道随堂测验题考考我」时，后端 `generate_quiz_card` 通过 `quiz_cards` 事件下发结构化题组，前端直接渲染为可交互卡片：
- 4 选 1 按钮组（`A / B / C / D`），点击选项即刻判定正误（绿框标出正确答案、红框标出错选）；
- 自动展开基于博客原文的解析，并附带原文直达外链 `来源：... ↗`；
- 容器顶层加上 `onClick={(e) => e.stopPropagation()}`，避免作答点击向上冒泡误触发多轮证据抽屉切换。

### 3.3 可编辑 HITL 速查卡审批面板（`ApprovalFlashcardsCard`）

真正的 Human-in-the-Loop 不该只有冰冷的「同意 / 拒绝」两个按钮——模型提炼的闪卡标题、答案或标签经常需要学习者微调一两句才顺手。

我们在审批面板里为每张草案卡片提供了完整的就地编辑能力：
- **逐张勾选**：不想存哪张直接取消勾选，底部按钮实时统计「`✅ 批准并写入 N 张速查卡`」，勾选数为 0 时自动禁用提交；
- **全字段编辑**：支持直接修改标题（标注为逻辑去重键）、正面问题、背面答案与逗号分隔标签；
- **精准意图区分**：通过 `edited` 布尔态自动区分本次提交是原样 `approve` 还是人工精修后的 `edit_and_approve`，同时提供 `✕ 驳回取消` 安全退出挂起态；
- **信息透明**：头部显示乐观锁版本号 `v1`，并在操作前明确告知用户「将严格执行 `pull → LWW + 墓碑合并 → push`，绝不覆盖已有摘录、闪卡、片段与习惯」。

---

## 4. 最容易漏掉的跨端一致性：`notelabMemorySync.ts`

这一步看似不起眼，却是区分「Demo 能跑」和「线上真好用」的分水岭。

Haolo Space 的主站（`notelab-c`）和 AI 试验场（`ai-lab`）都部署在同一主域名 `https://haolo.cloud` 下，共享同一个浏览器的 `localStorage`。Haolo Space 速查卡工具（`/tools/flashcards`）为了做到毫秒级首屏与离线可用，把全部个人记忆条目缓存在 `localStorage("notelab.memory.v1")` 里，并监听 `notelab:memory-changed` 事件。

如果不做前端同源同步，会发生什么？
> 用户在 `/ailab/#/study` 批准写入了 2 张新闪卡（云端 MySQL 已经更新），随后切到隔壁标签页早已打开的 `/tools/flashcards` 复习——如果隔壁页没刷新直接编辑了一张老卡，它可能会拿着旧的本地 `localStorage` 快照做同步，甚至让用户觉得「刚刚存的卡怎么没马上看到？」

我们的解法非常干净：
1. 后端在 `propose_flashcards` 写入云端成功后，把本次新写入的规范化条目 `written_items` 与远端 `tombstones` 随 `tool_result` SSE 帧一并下发；
2. 前端 `useStudy.ts` 收到 `tool_result` 后，立即调用 `mergeApprovedFlashcardsIntoLocal(written_items, tombstones)`；
3. [notelabMemorySync.ts](https://github.com/ethzzz/ai-lab) 按与 `notelab-c/packages/shared/syncStore.ts` 完全一致的逻辑键 `kind:title`、LWW 时间戳与墓碑规则合入本机 `localStorage("notelab.memory.v1")`，随后触发：

```ts
window.localStorage.setItem(
  'notelab.memory.v1',
  JSON.stringify({ items: mergedItems, tombstones, syncedAt: Date.now() }),
)
window.dispatchEvent(new Event('notelab:memory-changed'))
```

4. 回答卡片底部同步亮出绿色提示条：「✅ 已同步云端与本机记忆库（当前共 N 条） · [打开 Haolo Space 速查卡开始复习 ↗](/tools/flashcards)」，真正打通「学 → 测 → 审 → 存 → SM-2 复习」的闭环。

---

## 5. 构建与线上回归验收

- **TypeScript 与生产构建**：`cd frontend && npx tsc --noEmit && npm run build` 0 报错通过，78 个模块打包进 `app/static/dist/`（`index-Cerf9s71.js` + `index-Cu13_f9s.css`）；
- **单进程同步发布**：执行 `sync-deploy.sh ai-lab` 将前端静态产物与 FastAPI 后端同步发布至 `https://haolo.cloud/ailab/#/study`；
- **线上界面核验**：
  - 顶部正常展示 `548 篇 · 12352 切片`、`智能路由 / Agent 工具` 双态切换、`规则精排 / LLM 精排` 与 `📊 评测基线 · R@5 96%`；
  - 首页 4 张预设示范卡已更新为 M3 场景（HITL 速查卡、随堂 3 题自测、学习进度规划、库外拒答测试）；
  - 亮/暗双主题下工具轨迹卡、自测卡正误高亮、审批表单输入控件及同步提示条视觉统一、无样式溢出。

下一阶段 **M4**，我们将把注意力转向 **Context Engineering 与长期记忆**：治理多轮 Prompt 前缀缓存命中率（`cached_tokens`）、对历史大段工具输出做 Observation 遮蔽，并构建支持软覆盖与一键遗忘的个人薄弱点长期画像。

### 典型排错反例提醒

- **反例 · 只写云端不同步同源 `localStorage`**：如果审批通过后仅依赖后端写入云端存档、前端未通过 `notelabMemorySync.ts` 执行本地 LWW 合并并广播 `notelab:memory-changed`，用户顺手点开 `/tools/flashcards` 时不仅看不到刚存的闪卡，旧标签页的离线缓存还可能反向把新卡覆盖掉。

### M3 前端过关验收清单

- [ ] **工具轨迹结构化渲染**：Agent 调用只读/写提案工具时，工作台按统一卡片展示工具名称、耗时与摘要结果，而不是把原始 JSON 倾倒进正文。
- [ ] **随堂自测即时判题**：点击选项立即高亮正误与解析，不触发多余网络请求。
- [ ] **HITL 审批可编辑且防连点**：用户在审批面板修改闪卡标题/正文或勾选剔除条目后提交，按钮立刻进入提交中禁用态，确认/拒绝两条路径均正常续跑 SSE。
- [ ] **跨页面刷新恢复审批**：在待审批挂起态下刷新浏览器，重新拉取历史详情仍能还原审批面板并继续提交。
- [ ] **同源 LWW 零覆盖同步**：审批入库后立即更新 `localStorage("notelab.memory.v1")` 并广播事件，跳转 `/tools/flashcards` 可即刻看到新卡且老摘录零丢失。

---

## 路线导航

- 上一篇（前端）：[前端 02 · M2 工作台：多轮追问线程、改写过程透出、双精排切换与评测基线面板](/blog/posts/study-copilot-fe-02-multiturn-and-eval-panel/)
- 下一篇（前端）：[前端 04 · M4 工作台：学习者长期记忆抽屉、冲突历史审计、延迟无感刷新与缓存命中监控条](/blog/posts/study-copilot-fe-04-memory-drawer-and-cache-monitor/)
- 对应后端篇：[后端 03 · M3 实战：LangGraph 1.3 状态图、SQLite Checkpoint 重启续跑、HITL 审批与 LWW 幂等写闪卡](/blog/posts/study-copilot-be-03-langgraph-hitl-and-lww-sync/)
- 项目总览：[00 · 项目总览：Haolo Space AI 伴学导师实战](/blog/posts/study-copilot-00-overview/)
- 项目合集：[Haolo Space AI 伴学导师实战](/blog/study-copilot/)
- 前端机制深化：[② 08 工具卡片与 Schema](/blog/posts/agent-frontend-roadmap-08-tool-cards-and-schema/) · [② 09 信任、审批与控制](/blog/posts/agent-frontend-roadmap-09-trust-approval-and-control/)
