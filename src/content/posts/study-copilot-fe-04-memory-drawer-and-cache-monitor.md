---
title: '前端 04 · M4 工作台：学习者长期记忆抽屉、冲突历史审计、延迟无感刷新与缓存命中监控条'
published: 2027-01-01T00:45:00+08:00
updated: 2027-01-02T21:25:00+08:00
description: '拆解 Haolo Space 伴学导师 M4 前端工作台实战（React + TypeScript + Vite）：设计可折叠的长期记忆管理抽屉（4 分类色标、内联手动添加、一键软遗忘与已覆盖历史审计）、针对异步后台抽取的 3.5 秒无感延迟刷新机制，以及回答卡片顶部的 KV Cache 命中率与上下文治理监控条。'
tags: [前端, Study Copilot, React, TypeScript, 长期记忆, Context Engineering, CSS]
category: 伴学Agent实战
draft: false
---

> [!TIP]
> **教材学习卡 · 伴学前端 04（M4 长期记忆抽屉与缓存监控条）**
> - **前置依赖**：[前端 03：HITL 审批面板与同源同步](/blog/posts/study-copilot-fe-03-hitl-approval-and-local-sync/) · [并行后端 04：KV Cache 前缀治理与长期记忆引擎](/blog/posts/study-copilot-be-04-context-governance-and-memory/)
> - **本篇产出**：可控可遗忘的长期记忆管理抽屉、冲突历史审计视图、异步抽取 3.5 秒无感延迟刷新机制与回答卡顶部缓存监控条。
> - **理论对照**：[② 06 订阅粒度与渲染优化](/blog/posts/agent-frontend-roadmap-06-subscription-granularity/) · [③ 02 Prompt 与 Context 工程](/blog/posts/agent-fullstack-roadmap-02-prompt-context-engineering/) · [③ 13 记忆系统与个性化](/blog/posts/agent-fullstack-roadmap-13-memory-personalization-and-graph-rag/)

很多 AI 应用在做「长期记忆」和「上下文压缩」时，习惯把它们完全藏在后端黑盒里。但在真实的产品体验中，**看不见、管不了的“长期记忆”反而最容易引发用户的反感与不信任**：

- 如果后台快模型某次误判了一句提问，把用户其实已经很熟的知识点记成了「薄弱点」，却没有任何入口让用户看到或一键遗忘，之后的每次讲解都会被迫啰嗦重复基础概念；
- 如果后端明明做了 KV Cache 稳定前缀治理、挂载了 3 条个人记忆、遮蔽了 2 段超长旧工具输出，但界面上毫无反馈，用户根本感受不到 Agent 为什么变快了、为什么越来越懂自己。

因此，**Haolo Space AI 伴学导师 M4 前端**围绕两个核心原则来设计：**把长期记忆变成透明、可控、可审计的轻量抽屉；把上下文治理指标做成克制、不打断阅读的等宽监控条**。

---

## 1. M4 前端文件改动地图

继续坚持「零新增运行时依赖、严格复用亮/暗双主题语义令牌」的工程策略，本次共扩展 5 个既有前端文件：

| 文件（`ai-lab/frontend/src/`） | M4 新增能力 |
| --- | --- |
| `api/types.ts` | 扩展 `AgentUsage.cached_tokens`；新增 `StudyMemoryCategory`、`StudyMemoryItem`、`StudyMemoryCounts`、`StudyMemoriesResp`、`StudyContextStats`；在 `StudyStatusResp`、`StudyRunDetail` 与 SSE `done` 帧中补齐 M4 字段 |
| `api/study.ts` | 新增 `listStudyMemories(includeHistory)`、`createStudyMemory(...)` 与 `deleteStudyMemory(memoryId)` 三个强鉴权请求方法 |
| `features/study/useStudy.ts` | 新增记忆抽屉状态机、与评测抽屉互斥切换、历史回放指标还原，以及针对后台异步抽取的 **3.5 秒延迟无感刷新** |
| `features/study/StudyView.tsx` | 顶部工具栏 `🧠 长期记忆` 入口与活跃计数角标、可折叠长期记忆管理抽屉、执行时间线 `memory / context` 阶段徽标，以及每轮回答顶部的缓存与上下文监控条 |
| `styles/study.css` | 响应式 RAM 自适应记忆卡片网格、独立受限滚动域、4 分类色标、已覆盖虚线弱化态与 `tabular-nums` 等宽数字样式 |

---

## 2. 状态管理与异步记忆的「3.5 秒延迟无感刷新」

M4 后端有一个刻意为之的架构取舍：**长期记忆抽取是在 SSE 回答完成（`done`）之后，通过 `asyncio.create_task` 在后台异步跑快模型落库的**，以换取 0ms 额外首字延迟。

这就给前端出了一个很有意思的状态同步题：
- 收到 SSE `done` 帧的那一瞬间，后台快模型大概率还在推理，如果前端立刻 `GET api/study/memories`，查到的还是旧计数；
- 如果为此开一个高频 `setInterval` 轮询，既浪费带宽又污染后端日志。

在 `useStudy.ts` 中，我们用了一个非常轻巧的单次防抖延迟刷新方案：

```ts
case 'done': {
  const nextPhase: StudyPhase = ev.status === 'waiting_approval' ? 'waiting_approval' : 'done'
  patchTurn(tid, (t) => ({
    ...t,
    // ...
    metrics: {
      retrievalMode: ev.retrieval_mode,
      rerankMode: ev.rerank_mode,
      grounded: ev.grounded,
      ttftMs: ev.ttft_ms,
      totalMs: ev.total_ms,
      usage: ev.usage || {},
      cachedTokens: ev.cached_tokens ?? ev.usage?.cached_tokens ?? 0,
      contextStats: ev.context_stats,
    },
  }))
  if (ev.id) setActiveId(ev.id)
  setPhase(nextPhase)
  void reloadHistory()
  if (nextPhase === 'done' && ev.grounded) {
    if (memTimerRef.current !== null) window.clearTimeout(memTimerRef.current)
    memTimerRef.current = window.setTimeout(() => {
      memTimerRef.current = null
      void refreshMemories(showSupersededRef.current)
    }, 3500)
  }
  break
}
```

这里有三个小而关键的工程细节：
1. **用 `showSupersededRef` 防闭包陈旧**：3.5 秒后回调触发时，如果用户刚好勾选了「显示已覆盖历史」，读取 Ref 而不是旧闭包值，不会把历史列表刷新没；
2. **仅在 `grounded && done` 时触发，并覆盖前序定时器**：库外拒答或挂起审批态不会触发无效请求；连续追问时前一个定时器会被 `clearTimeout` 清理；组件卸载时在 `useEffect` cleanup 中同样释放；
3. **顶栏两个抽屉天然互斥**：点开 `🧠 长期记忆` 时自动收起 `📊 评测基线`（反之亦然），防止两个信息密度都很高的面板同时撑开、把下方问答主视口挤成一条细缝。

---

## 3. 长期记忆管理抽屉的交互与布局设计

在 `StudyView.tsx` 与 `study.css` 中，学习者长期记忆抽屉紧贴顶栏展开，设计遵循 **Haolo Space 统一布局规范**：

### 3.1 顶部工具栏入口与状态一眼可读

在 `📊 评测基线` 旁放置 `🧠 长期记忆` 胶囊按钮，内嵌等宽数字角标（`s.memoryCounts.active`）。页面首次 `ensureLoaded()` 调完 `GET api/study/status` 时就会顺带拿到 `memories_summary`，**不用额外多发一次请求就能立刻亮出当前活跃记忆总数**。

### 3.2 内联快捷添加 + 冲突自动软覆盖

展开抽屉后，上方是一条极简的一行式添加表单（`.st-mem-form`）：
- **分类下拉**：`学习偏好` / `薄弱点` / `已掌握` / `学习目标`；
- **主题词输入**：例如 `AQS`、`Netty`、`讲解风格`；
- **内容输入**：支持回车直接提交（严格判断 `!e.nativeEvent.isComposing` 防止中文输入法选词回车误提交）；
- 提交后走后端同一套 `apply_memory_operations()`，因此用户手动录入一条 `已掌握 · AQS` 时，旧的 `薄弱点 · AQS` 会被自动软覆盖并移入历史审计链。

### 3.3 自适应网格 + 独立受限滚动域

面对可能积累到十几、几十条的长期记忆，如果直接让抽屉无限增高，对话区会被彻底挤出屏幕。我们用两行 CSS 解决了响应式排布与视口保护：

```css
.st-mem-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr));
  gap: 8px;
  max-height: 230px;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-right: 2px;
}
```

- 宽屏自动排成 2–3 列紧凑卡片，窄屏（移动端）自动折为单列，绝不横向溢出；
- `max-height: 230px` + `overscroll-behavior: contain` 把滚动锁死在抽屉内部，滚到底部也不会带着主对话流乱滚；
- 四类记忆使用克制的低饱和半透明底色 + 高对比文字（薄弱点琥珀色、已掌握翠绿色、学习偏好紫罗兰色、学习目标天蓝色），在亮/暗双主题下都清晰可辨。

### 3.4 软覆盖历史审计与一键遗忘

默认只展示活跃记忆，每张活跃卡右上角提供单点 `遗忘` 按钮；勾选抽屉顶部的「显示已覆盖历史」后，前端向 `api/study/memories?include_history=1` 拉取全量历史，已失效记录自动套用 `.is-superseded`（虚线边框 + `opacity: 0.62`），并根据 `superseded_by` 字段准确区分显示 **`已由新记忆覆盖`** 或 **`已遗忘`**，底部用等宽时间标注 `生效` 与 `失效` 时刻。

---

## 4. 每轮回答顶部的 KV Cache 与上下文治理监控条

为了让用户和开发者都能直观看到 M4 后端上下文工程的实际效果，我们在每轮回答卡头部做了两处克制升级：

1. **右侧摘要行追加缓存命中率**：
   当 `promptTokens > 0 && cachedTokens > 0` 时，在原有耗时与 Token 指标后自然拼接 `· 缓存 68%`（全量启用 `font-variant-numeric: tabular-nums` 防止数字跳动）。
2. **条件渲染的光学监控徽标条（`.st-ctx-bar`）**：
   只有本轮确实产生了缓存命中、记忆挂载、旧工具遮蔽、原子块压缩或上下文占用统计时才渲染，避免对简单拒答轮次制造视觉噪音：
   - `⚡ 缓存命中 X%`（悬停提示具体的 `cached_tokens / prompt_tokens` 原始数值）；
   - `🧠 挂载 N 条长期记忆`（对应时间线里的粉色 `记忆` 节点）；
   - `🎭 遮蔽 N 段旧工具` / `🗜️ 压缩 N 个原子块`（对应时间线里的青绿色 `上下文` 节点）；
   - `📏 上下文 2840/12000 tok (24%)`（悬停可见 Layer 1 静态前缀指纹 `prefix_hash`，方便开发期肉眼核对多轮前缀零漂移）。

点开左侧历史侧栏回看任意历史问答时，`onOpenHistory()` 也会从后端 `study_runs` 记录中完整还原当时的 `cachedTokens` 与 `contextStats`，做到实时流与历史回放体验完全一致。

---

## 5. 构建与线上交付验收

- **类型检查与 Vite 生产构建**：
  ```bash
  cd ai-lab/frontend
  npx tsc --noEmit && npm run build
  # ✓ 78 modules transformed.
  # ../app/static/dist/assets/index-J48Vdkgo.css   51.84 kB │ gzip:   9.30 kB
  # ../app/static/dist/assets/index-DT7KupmC.js   345.55 kB │ gzip: 111.26 kB
  # ✓ built in 870ms
  ```
- **服务端同步构建与发布**：执行 `sync-deploy.sh ai-lab` 将提交 `85895f7` 同步到生产环境并完成前端构建与 `pm2 restart ai-lab`，探活 `http://127.0.0.1:8002/` 返回 `200 OK`；
- **视觉与品牌一致性核验**：全部新增 UI 文案统一使用 **Haolo Space** 口径，数字指标全面采用 `tabular-nums`，所有面板与输入控件均复用 `global.css` 亮/暗语义变量、零颜色硬编码。

到这里，M4「上下文工程 + 长期学习者记忆」的前后端双线实战就全部收口了。下一阶段 **M5**，我们将转向学习体验纵深与生态联动——让用户在学习路线正文阅读时一键唤起携带当前章节上下文的伴学导师，把「看教材 → 问导师 → 记薄弱点 → 写速查卡复习」串成一条零摩擦闭环。

### 典型排错反例提醒

- **反例 · `done` 瞬间同步拉取导致“记忆抽屉看不到刚抽出的画像”**：M4 后端的记忆抽取在主回答完成后以异步后台任务执行（耗时通常 1–3 秒）；若前端只在收到 `done` 时立刻 `fetch('/api/study/memories')` 一次，用户刚聊完打开抽屉会误以为抽取失败。增加 3.5 秒防抖延迟无感刷新即可消除这段竞态窗口。

### M4 前端过关验收清单

- [ ] **记忆透明可控**：长期记忆抽屉按 4 分类色标展示，支持内联手动新增、一键软遗忘与展开「已覆盖历史」审计链。
- [ ] **异步无感刷新**：问答结束后自动在 3.5 秒窗口静默刷新记忆列表，且组件卸载或新提问时正确清理定时器防止竞态覆写。
- [ ] **上下文治理可视化**：回答卡片顶部清晰呈现 `KV Cache` 命中率、挂载记忆条数、遮蔽工具输出段数与压缩状态，数字使用 `tabular-nums` 对齐。
- [ ] **亮/暗双主题语义一致**：全部新增抽屉、徽章与表单复用全局语义 CSS 变量，无硬编码浅色/深色值。
- [ ] **构建零报错**：`npx tsc --noEmit && npm run build` 0 报错通过。

---

## 路线导航

- 上一篇（前端）：[前端 03 · M3 工作台：Agent 工具轨迹卡、交互式自测卡、可编辑 HITL 审批面板与同源 LocalStorage 同步](/blog/posts/study-copilot-fe-03-hitl-approval-and-local-sync/)
- 下一篇（前端）：[前端 05 · M5 工作台与跨站联动：多会话侧栏导出、rAF 流式防抖与学习中心阅读器 AI 伴学抽屉](/blog/posts/study-copilot-fe-05-streaming-ux-and-learn-drawer/)
- 对应后端篇：[后端 04 · M4 实战：KV Cache 稳定前缀治理、Observation 遮蔽、零孤儿原子块压缩与学习者长期记忆软覆盖](/blog/posts/study-copilot-be-04-context-governance-and-memory/)
- 项目总览：[00 · 项目总览：Haolo Space AI 伴学导师实战](/blog/posts/study-copilot-00-overview/)
- 项目合集：[Haolo Space AI 伴学导师实战](/blog/study-copilot/)
- 理论深化：[② 06 订阅粒度与渲染优化](/blog/posts/agent-frontend-roadmap-06-subscription-granularity/) · [③ 13 记忆系统与个性化](/blog/posts/agent-fullstack-roadmap-13-memory-personalization-and-graph-rag/)
