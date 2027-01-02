---
title: '前端 05 · M5 工作台与跨站联动：多会话侧栏导出、rAF 流式防抖与学习中心阅读器 AI 伴学抽屉'
published: 2027-01-01T02:20:00+08:00
updated: 2027-01-02T21:25:00+08:00
description: '拆解 Haolo Space 伴学导师 M5 前端双仓实战（ai-lab 提交 9c93bb3 + notelab-c 提交 afced76）：在伴学工作台落地多会话回放、批量导出 Markdown、16ms 乐观进度反馈、60fps rAF 流式渲染与步骤折叠，并在独立静态子应用 @notelab/learn 阅读器右侧集成同域直连 SSO 感知的 AI 伴学抽屉。'
tags: [前端, Study Copilot, React, TypeScript, SSE, Monorepo, 跨站联动]
category: 伴学Agent实战
draft: false
---

> [!TIP]
> **教材学习卡 · 伴学前端 05（M5 多会话导出、rAF 调度与学习中心联动）**
> - **前置依赖**：[前端 04：长期记忆抽屉与缓存监控条](/blog/posts/study-copilot-fe-04-memory-drawer-and-cache-monitor/) · [并行后端 05：多会话线程与章节上下文尾部注入](/blog/posts/study-copilot-be-05-sessions-and-chapter-bridge/)
> - **本篇产出**：多会话侧栏切换与一键导出 Markdown、60fps `rAF` 帧合批流式渲染、以及跨仓集成到 `/learn` 阅读器右侧的 SSO 感知 AI 伴学抽屉。
> - **理论对照**：[② 02 增量渲染](/blog/posts/agent-frontend-roadmap-02-incremental-rendering/) · [② 12 长列表与调度](/blog/posts/agent-frontend-roadmap-12-long-list-and-scheduling/) · [② 13 工作台总装与现代协议](/blog/posts/agent-frontend-roadmap-13-workbench-capstone-and-protocols/)

Agent 产品做到中后期，决定用户是「打开尝鲜一次就关」还是「每天学习都顺手挂着」的，往往不再是又多接了几个模型，而是两件非常具体的前端体验细节：

1. **伴学工作台本身够不够顺手**：长回答流式输出时页面卡不卡、点击发送有没有立即可见的阶段反馈、多轮追问结束后能不能把整串会话按主题切换或一键导出成 Markdown 笔记；
2. **能不能在“正在读教材的现场”直接发问**：如果每次看 `/learn` 教程遇到一个概念卡住，都要新开标签页切到 `/ailab/#/study` 再复制段落提问，大部分学习者在切换窗口的那两秒里就已经放弃追问了。

**M5 前端横跨两个独立仓库**（`ai-lab/frontend` 与 `notelab-c/apps/learn`），零新增 pm2 进程，把「读教材 → 侧栏随时问 → 会话同步沉淀 → 切完整工作台写速查卡 / 导出笔记」彻底连成了一条低摩擦闭环。

---

## 1. M5 双仓前端文件地图

| 仓库与路径 | M5 新增 / 升级能力 |
| --- | --- |
| `ai-lab/frontend/src/api/types.ts` & `study.ts` | 新增 `StudyChapterContext`、`StudySessionItem`、`StudySessionDetail` 与多会话 CRUD 客户端方法 |
| `ai-lab/frontend/src/features/study/useStudy.ts` | 侧栏升级为多轮会话回放、批量删除与 Markdown 导出；首帧乐观进度、60fps `rAF` Token 合批、`applyDeepLink()` 深链解析 |
| `ai-lab/frontend/src/AppLayout.tsx` | 复用 `Sidebar` 批量管理与导出按钮，路由进入 `/#/study?...` 时自动同步 URL 查询参数 |
| `ai-lab/frontend/src/features/study/StudyView.tsx` & `study.css` | 运行中实时展开 / 完成后单行折叠的执行轨迹条、流式呼吸脉冲点、学习中心联动章节横幅（含 3 个快捷提问按钮） |
| `notelab-c/apps/learn/src/lib/study-copilot.ts` | 学习模块→知识库分类映射、工作台深链构造器、同域直连 `/ailab/api/study/runs` 的 SSE 流式客户端（`redirect: 'manual'` 优雅捕 SSO 302） |
| `notelab-c/apps/learn/src/components/StudyCopilotDrawer.tsx` & `.module.css` | 阅读器右侧可折叠「AI 伴学」独立滚动抽屉（游客登录引导、3 个章节快捷指令、多轮流式问答、内联随堂测验与 HITL 审批跳转卡） |
| `notelab-c/apps/learn/src/components/StudyReader.tsx`、`App.tsx`、`StudyRoadmapView.tsx` | 阅读器顶栏新增 `✨ AI 伴学` 开关、透传登录态与当前正文、路线总览与详情页新增跨站原生 `<a>` 工作台入口 |

---

## 2. 压降感知延迟与 60fps `rAF` 流式防抖（`ai-lab`）

### 2.1 `< 16ms` 首帧乐观反馈

在 M1–M4 版本中，用户按下 Enter 后要等请求穿过 Nginx、FastAPI 预占额度并推回第一帧 `step_status`，界面上才开始出现步骤条；弱网环境下会有几百毫秒的“发呆感”。

M5 在 `useStudy.ts` 的 `runQuery()` 里做了零等待的同步首帧写入：在 `fetch` 发出前，立刻把 `{ stage: 'connect', label: '正在连接 Haolo Space 伴学导师并检索知识库…' }` 放进新轮次 `steps`，并在回答区亮起柔和的呼吸脉冲点 `.st-live-dot`；一旦服务端首条真实 `step_status` 抵达，再自动剔除临时的 `connect` 占位项。整个过程稳定在 **16ms（单帧）以内**。

### 2.2 为什么长文流式输出必须用 `requestAnimationFrame` 合批？

伴学回答通常包含多级标题、对比表格与多段代码块。如果服务端每秒推回 40–60 个 `token` SSE 帧，每来一个字符就调用一次 `setTurns()`，就会触发 40–60 次 `renderMd(turn.answer)` + `decorateCitations()` + 整棵 DOM Diff，在低配设备或长对话下很容易出现明显掉帧。

我们在 `useStudy.ts` 中加入了一个 25 行不到的 `rAF` 缓冲器：

```ts
const flushTokenBuffer = useCallback(() => {
  if (rafRef.current !== null) {
    window.cancelAnimationFrame(rafRef.current)
    rafRef.current = null
  }
  const { tid, text } = tokenBufRef.current
  if (!tid || !text) return
  tokenBufRef.current = { tid: '', text: '' }
  patchTurn(tid, (t) => ({ ...t, answer: t.answer + text }))
}, [patchTurn])

const enqueueTokenDelta = useCallback((tid: string, delta: string) => {
  if (!delta) return
  if (tokenBufRef.current.tid && tokenBufRef.current.tid !== tid) flushTokenBuffer()
  tokenBufRef.current = {
    tid,
    text: tokenBufRef.current.tid === tid ? tokenBufRef.current.text + delta : delta,
  }
  if (rafRef.current === null) {
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null
      flushTokenBuffer()
    })
  }
}, [flushTokenBuffer])
```

**最关键的一条纪律**：在收到 `done`、`approval_required`、`error` 或用户点击 `stopRun()` / 切换历史会话前，必须同步先调一次 `flushTokenBuffer()`，保证缓冲里残留的最后几个字符绝不丢失、也不会串写到下一条会话里。

### 2.3 步骤轨迹完成后折叠 & 多会话批量导出

- **单行折叠轨迹**：在 `StudyView.tsx` 中，每轮问答运行期间步骤时间线保持全展开供实时观察；一旦 `phase !== 'running'`，自动收拢成一行紧凑摘要（`⚡ 执行轨迹 · 4 步 · 920 ms · 展开详情 ▾`），让 4–5 轮的多轮对话依然清爽好读；
- **复用左侧栏批量管理与导出 MD**：把 `onBatchDeleteHistory` 和 `onBatchExportHistory` 接入 `AppLayout.tsx` 的 `studyPane` 后，伴学标签页零新增组件就拥有了搜索、全选/反选、批量删除以及导出结构化 `.md` 伴学笔记（包含联动章节、多轮问答与 `[1]` 来源链接）的能力。

---

## 3. 跨独立前端的同域无缝联动（`notelab-c/apps/learn`）

Haolo Space 学习中心（`@notelab/learn`）是 `notelab-c` Monorepo 下的独立纯静态 Vite 应用（部署在 `/var/www/notelab-learn`），而 `ai-lab` 是独立 FastAPI 服务（经 Nginx `/ailab/` 反代并挂载 SSO `auth_request`）。两者虽在不同仓库，却同属 `https://haolo.cloud` 同一主域。

### 3.1 同域直连 SSE 的 SSO 302 排雷：`redirect: 'manual'`

如果游客（未登录）在 `/learn` 阅读器里触发请求 `/ailab/api/study/runs`，Nginx 的 `auth_request` 门禁会拦截并返回 **HTTP 302 跳转到 `/login?next=...`**。默认的 `fetch` 会默默跟随跳转把登录页 HTML 当作响应体吐回来，结果 SSE 解析器直接报 JSON 语法错误。

解法非常干净——在 `apps/learn/src/lib/study-copilot.ts` 中显式设置 `redirect: 'manual'`，外加阅读器层先判断 `user` 登录态：

```ts
const res = await fetch('/ailab/api/study/runs', {
  method: 'POST',
  credentials: 'same-origin',
  redirect: 'manual',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ query, category, top_k: 4, session_id, chapter_context, history }),
  signal,
});
if (res.type === 'opaqueredirect' || res.status === 401 || res.status === 302) {
  throw new CopilotAuthError();
}
```

未登录或 Cookie 刚好过期时，抽屉原地展示友好的 Haolo Space 登录引导卡片并带上当前阅读页 `next` 回调地址，绝不跳错页、绝不爆红报错。

### 3.2 阅读器右侧抽屉的四项贴心细节（`StudyCopilotDrawer.tsx`）

1. **桌面并列停靠 + 窄屏侧滑抽屉**：宽度 `> 1120px` 时右侧停靠 `24.5rem` 独立滚动域（`min-width: 0; min-height: 0; overscroll-behavior: contain`），与左侧目录、中间正文形成经典三栏工作流；窄屏自动切换为带半透明遮罩的右侧滑出层，支持 `Esc` 关闭，且与移动端目录抽屉互斥；
2. **切章自动清上下文 + `AbortController` 兜底**：左侧目录点到下一节时，`useEffect([mod.code, activeItem?.id])` 自动中止上一节可能未结束的流并重置抽屉会话，避免把第 12 章的对话混进第 13 章；
3. **与完整伴学工作台双向贯通**：抽屉里的每一轮问答共享 `session_id`，自动持久化进 `/ailab/#/study` 侧栏；右上角 `完整工作台 ↗` 与快捷按钮「提炼速查卡」则通过原生 `<a href="/ailab/#/study?category=...&chapter=...&module=...">` 携带完整上下文直达工作台（即使在抽屉里触发了 `approval_required`，也会展示挂起卡片引导去大屏工作台精细编辑审批）；
4. **严格遵守 Monorepo 工程红线**：`apps/learn` 内 100% 使用相对路径导入（绝不碰 `@/` 别名），跨应用跳转一律用原生 `<a>` 标签，全部样式复用 C 端 `--bg / --surface / --border / --text / --accent` 语义令牌，亮/暗双主题自动统一。

---

## 4. 构建、ArchGuard 门禁与线上增量发布验收

- **`ai-lab/frontend` 构建**：`npx tsc --noEmit && npm run build` 0 报错通过（78 个模块，`948ms`，同步由 `sync-deploy.sh ai-lab` 部署重启 `:8002`）；
- **`notelab-c` 架构门禁与增量静态发布**：
  - 跨仓静态分析 `ArchGuard` 扫描 4 仓 787 个文件：**循环依赖 0 · error 0**；
  - `sync-deploy.sh notelab-c` 精准识别仅 `apps/learn/` 变更，**自动跳过根 Next.js（`:3010`）构建与重启**，5 秒完成 `@notelab/learn` Vite 构建并发布至 `/var/www/notelab-learn`；
- **线上可用性探活**：`https://haolo.cloud/learn` 返回 `200`，`https://haolo.cloud/ailab/` 返回 `302`（SSO 门禁正常），登录态下学习中心阅读器顶栏正常呈现 `✨ AI 伴学` 入口。

接下来进入整个项目的收官阶段 **M6**：落地 Trajectory 轨迹评测、Trace/成本诊断看板与 5 项红蓝安全护栏闭环，让这套伴学 Agent 真正达到“可量化、可诊断、抗对抗”的生产级交付标准。

### M5 前端过关验收清单

- [ ] **60fps 帧合批不掉帧**：长回答高速流式输出时通过 `requestAnimationFrame` 合批提交状态，滚动与打断响应顺畅无卡顿。
- [ ] **16ms 乐观进度反馈**：点击发送后首帧立刻展示提问气泡与检索骨架状态，不再出现空白卡顿。
- [ ] **多会话切换与一键导出**：侧栏支持按会话完整回放多轮对话、一键导出带来源引用的 Markdown 笔记及删除清理。
- [ ] **学习中心跨站同域联动**：在 `/learn` 阅读器打开右侧 `✨ AI 伴学` 抽屉，自动携带当前章节正文并支持独立滚动；未登录时用 `redirect: 'manual'` 识别 SSO `302` 并展示清晰登录引导而非报错白屏。
- [ ] **双仓门禁全绿**：`ai-lab/frontend` 与 `notelab-c`（`ArchGuard 0 error`）构建与增量发布均一次通过。

---

## 路线导航

- 上一篇（前端）：[前端 04 · M4 工作台：学习者长期记忆抽屉、冲突历史审计、延迟无感刷新与缓存命中监控条](/blog/posts/study-copilot-fe-04-memory-drawer-and-cache-monitor/)
- 下一篇（前端）：[前端 06 · M6 收官工作台：只读 Trace 成本看板、红蓝安全绿灯卡、抽屉互斥治理与全栈演进复盘](/blog/posts/study-copilot-fe-06-diagnostics-and-security-panel/)
- 对应后端篇：[后端 05 · M5 实战：多会话线程与历史无损迁回、章节上下文零漂移尾部注入及指代补全](/blog/posts/study-copilot-be-05-sessions-and-chapter-bridge/)
- 项目总览：[00 · 项目总览：Haolo Space AI 伴学导师实战](/blog/posts/study-copilot-00-overview/)
- 项目合集：[Haolo Space AI 伴学导师实战](/blog/study-copilot/)
- 前端机制深化：[② 12 长列表与调度](/blog/posts/agent-frontend-roadmap-12-long-list-and-scheduling/) · [② 13 工作台总装与现代协议](/blog/posts/agent-frontend-roadmap-13-workbench-capstone-and-protocols/)
