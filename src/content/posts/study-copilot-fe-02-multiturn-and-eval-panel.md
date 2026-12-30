---
title: '前端 02 · M2 工作台：多轮追问线程、改写过程透出、双精排切换与评测基线面板'
published: 2026-12-30T17:45:00+08:00
description: '拆解 NoteLab 伴学导师 M2 前端升级（React + TypeScript + Vite）：把单轮状态机演进为多轮追问线程，实现轮次级证据抽屉联动、改写词与四阶段耗时透出、规则/LLM 双精排切换以及懒加载评测基线对比面板。'
tags: [前端, Study Copilot, React, TypeScript, SSE, 状态机, 多轮对话]
category: 伴学Agent实战
draft: false
---

> [!NOTE]
> [上一篇：前端 01 M1 流式工作台与排版调优](/blog/posts/study-copilot-fe-01-workbench-and-typography/) · [对应后端篇：后端 02 多轮改写、Multi-RRF 与黄金评测](/blog/posts/study-copilot-be-02-hybrid-rrf-and-eval/) · [项目总览](/blog/posts/study-copilot-00-overview/) · [项目合集](/blog/study-copilot/)

后端上了多轮改写、Multi-RRF、LLM Listwise 精排和 30 题黄金评测，如果前端还停留在 M1 的「一问一答、再问就清空上轮」，用户根本感知不到系统变聪明了——甚至连「追问一句『那它怎么排查？』」都无从下手。

M2 的前端改造集中在四个文件（`api/types.ts`、`api/study.ts`、`features/study/useStudy.ts`、`features/study/StudyView.tsx` 与 `styles/study.css`），核心目标是**在不破坏 M1 已有历史回放、主题变量和排版对齐的前提下，让 M2 的每一项算法能力都可见、可控、可验证**。

---

## 1. 从单轮扁平态演进为多轮追问线程（`useStudy.ts`）

M1 阶段，Hook 里是 `activeQuery / steps / hits / answer / metrics` 这一组单轮扁平 `useState`。到了 M2，我们把它收拢为一个清晰的线程数组 `turns: StudyTurn[]`：

```ts
export interface StudyTurn {
  localId: string
  runDbId: number | null
  query: string
  rewrittenQuery: string
  category: string
  phase: StudyPhase
  errorMsg: string
  steps: StudyStepRecord[]
  hits: StudyHit[]
  grounded: boolean | null
  answer: string
  metrics: StudyMetrics | null
}
```

### 两个容易写错的状态细节

1. **用 `turnsRef` 构造 `history`，避开闭包旧值与重复依赖**：
   每次发送追问时，我们把最近 3 轮已完成的问答压缩为 `ChatMessage[]`（助手回答截断至 480 字，控制带宽与 Token）传给后端 `POST api/study/runs`。通过 `turnsRef.current` 读取最新线程快照，既避免 `runQuery` 回调因为依赖 `turns` 在每个流式 `token` 帧上频繁重建，又保证了连续追问绝不丢上一轮上下文。
2. **明确区分「追问」与「开启新话题」**：
   - 底部输入框直接回车：沿用当前 `turns` 上下文发送追问，后端自动触发多轮指代改写；
   - 点击首页预设示范卡片：`runQuery(p.query, p.category, true)` 传入 `fresh = true`，清空旧上下文从第 1 轮开始；
   - 点击左侧历史记录回放：把历史详情装载为第 1 轮，同时**直接挂载多轮上下文**——用户可以打开昨天查过的一条虚拟线程记录，直接在下面顺口追问「那在 JDK 24 里还有这个问题吗？」。

---

## 2. 轮次级证据抽屉联动与四阶段透明时间线（`StudyView.tsx`）

多轮问答一展开，左侧会有第 1 轮、第 2 轮、第 3 轮，每轮各自有 5 条引用 `[1]`–`[5]`。如果右侧证据抽屉永远只显示最后一轮，用户往上翻看第 1 轮回答时点 `[2]` 就会对不上号！

我们通过 `activeTurnId` + `selectTurn(localId, ref)` 把左右两栏精准绑定：
- 默认跟随最新发起的轮次；流式收到 `retrieval` 事件时，自动把右侧焦点切到该轮的第 `[1]` 条证据；
- 用户点击任意历史轮次卡片，或点击某轮正文中的 `[2]` 角标时，调用 `selectTurn(turn.localId, 2)`，右侧抽屉顶部标题即时切换为 `📎 原文引用证据 · 第 1 轮 (5)` 并框选高亮对应卡片。

### 把「黑盒检索」变成肉眼可见的工程过程

为了帮助学习者直观理解 M2 的执行链路，每轮卡片都透出三处关键反馈：
1. **改写词胶囊**：只要后端返回的 `rewritten_query` 与用户原始输入不同，提问卡下方立刻浮现一条轻量胶囊 `↪ 独立检索词：...`，一眼看清系统如何把「它」解析成了具体技术名词；
2. **四阶段彩色时间线**：步骤条按 `rewrite`（紫色圆点）→ `retrieve`（主题色）→ `rerank`（翡翠绿）→ `generate` 依次渲染，并按 `stage` 就地更新同一行（不堆叠重复步骤），同时标明每一步的毫秒耗时；
3. **指标栏升级**：回答头部从单一模式升级为 `MULTI_RRF / HEURISTIC · 首字 1180ms · 总计 4.2s · 2840 tok`，切到 LLM 精排时立即显示 `MULTI_RRF / LLM`。

---

## 3. 克制集成双精排开关与懒加载评测基线面板

很多 AI 工作台容易把工具条堆成密密麻麻的「飞机驾驶舱」。我们坚持只把真正影响体验和认知的两个能力放进顶部工具栏：

### 3.1 规则精排 / LLM 精排双态分段开关

```tsx
<div className="st-rerank-switch" role="group" aria-label="精排策略">
  <button
    type="button"
    className={`st-seg-btn ${s.rerankMode === 'heuristic' ? 'active' : ''}`}
    disabled={running}
    onClick={() => s.setRerankMode('heuristic')}
  >
    规则精排
  </button>
  <button
    type="button"
    className={`st-seg-btn ${s.rerankMode === 'llm' ? 'active' : ''}`}
    disabled={running}
    onClick={() => s.setRerankMode('llm')}
  >
    LLM 精排
  </button>
</div>
```

初始化时由 `GET api/study/status` 同步服务端默认配置（`heuristic`），请求进行中自动置灰禁用避免竞态；切换后下一次提问立即把 `rerank_mode` 透传给后端，方便当场对比 50ms 规则精排与 ~2.8s LLM 精排的排序差异。

### 3.2 懒加载可折叠「📊 评测基线」面板

- 首屏 `GET api/study/status` 只带回极轻量的 `eval_summary`（如 `R@5 96%`），不拉取整份评测明细，零首屏负担；
- 用户点击 `📊 评测基线 · R@5 96%` 时，才触发一次 `GET api/study/eval/latest` 并缓存在状态里，在工具条下方平滑展开四组配置的量化对比表（`Recall@1`、`Recall@5`、`MRR`、`多轮 R@5`、`库外拒答`、`误拒率`、`平均耗时`）；
- 所有新增样式（`.st-rerank-switch`、`.st-eval-panel`、`.st-eval-table`、`.st-followup-bar`）全部基于 `global.css` 的 CSS 变量（`--bg`、`--panel`、`--surface`、`--border`、`--text`、`--muted`、`--accent`），零硬编码色值，亮/暗双主题与移动端窄屏横向滚动天然适配。

---

## 4. 构建与线上回归验收

- **类型与构建门禁**：`cd frontend && npx tsc --noEmit && npm run build` 0 报错通过，77 个模块打包至 `app/static/dist/`（JS 产物 `327 kB`，gzip `105 kB`）；
- **单进程部署**：通过 `sync-deploy.sh ai-lab` 同步线上并在 `https://haolo.cloud/ailab/#/study` 验证通过：
  - 顶部正常展示 `546 篇 · 12318 切片`、`MULTI-RRF`、`规则精排 / LLM 精排` 与 `📊 评测基线` 对比表；
  - 连续多轮追问正确触发 `rewrite` 步骤并展示改写词胶囊，点击不同轮次右侧证据抽屉无缝切换；
  - 未登录访问 `GET /api/study/eval/latest` 依然被 Fail-Closed 门禁拦回 `401`。

下一阶段 **M3**，前端将直接复用这套稳定的 `StudySseEvent` 与多轮线程结构，增量挂载 LangGraph 工具调用卡片与**可编辑 HITL 闪卡审批卡片**，实现审批通过后同源写入 NoteLab SM-2 速查卡。

---

## 路线导航

- 上一篇（前端）：[前端 01 · M1 工作台：SSE 流式状态机、来源角标引用抽屉与 UI 排版实战调优](/blog/posts/study-copilot-fe-01-workbench-and-typography/)
- 下一篇（前端）：[前端 03 · M3 工作台：Agent 工具轨迹卡、交互式自测卡、可编辑 HITL 审批面板与同源 LocalStorage 同步](/blog/posts/study-copilot-fe-03-hitl-approval-and-local-sync/)
- 对应后端篇：[后端 02 · M2 实战：多轮改写、Multi-RRF 精排、30 题黄金评测与 429 容灾](/blog/posts/study-copilot-be-02-hybrid-rrf-and-eval/)
- 项目总览：[00 · 项目总览：NoteLab AI 伴学导师实战](/blog/posts/study-copilot-00-overview/)
- 项目合集：[NoteLab AI 伴学导师实战](/blog/study-copilot/)
