---
title: '前端 01 · M1 工作台：SSE 流式状态机、来源角标引用抽屉与 UI 排版实战调优'
published: 2026-12-29T15:40:00+08:00
updated: 2027-01-02T21:25:00+08:00
description: '拆解 Haolo Space 伴学导师 M1 前端实战代码（React + TypeScript + Vite）：相对路径抗半包 SSE 消费层、五态流式状态机与 AbortController 中断、防伪造 [1] 角标联动证据抽屉，以及上线后真实暴露的侧栏 hover 抖动与 Markdown 排版对齐修复复盘。'
tags: [前端, Study Copilot, React, TypeScript, SSE, CSS, UI调优]
category: 伴学Agent实战
draft: false
---

> [!TIP]
> **教材学习卡 · 伴学前端 01（M1 流式工作台与 UI 排障）**
> - **前置依赖**：[00 项目总览与 M0 契约](/blog/posts/study-copilot-00-overview/) · [并行后端 01：M1 入库检索与 SSE 接口](/blog/posts/study-copilot-be-01-rag-ingest-and-sse/)
> - **本篇产出**：抗半包 SSE 消费层、五态流式状态机 + `AbortController` 立即打断、`[1]` 角标联动证据抽屉与两起真实线上 UI 排版排障复盘。
> - **理论对照**：[② 01 SSE 与 ReadableStream](/blog/posts/agent-frontend-roadmap-01-sse-fetch-readable-stream/) · [② 02 增量渲染](/blog/posts/agent-frontend-roadmap-02-incremental-rendering/) · [② 03 竞态与中断取消](/blog/posts/agent-frontend-roadmap-03-race-cancel-and-resume/)

RAG 后端跑通只是半场球。用户真正每天面对的，是浏览器里的伴学工作台：发出问题后 200ms 内能不能看到「正在检索 → 命中 5 段原文」的进度反馈？正文里的 `[1]`、`[2]` 能不能随手一点就定位右侧博客原文并一键跳进对应章节？中途想停下能不能立刻掐断流？

更现实的是——**代码本地 `vite build` 通过，不代表上线体验就已经到位**。M1 刚推到 `https://haolo.cloud/ailab/#/study` 后，我们在真实截图走查里立刻抓出了两个典型前端体验毛病：**左侧历史会话列表悬停时整行轻微位移抖动**，以及**伴学回答里的 Markdown 标题、表格和角标排版松散未对齐**。

这一篇结合 `ai-lab/frontend/src/` 的真实代码，完整讲清 M1 前端工作台的实现，并把这两次真实 UI 排障复盘到底。

---

## 1. 前端模块地图（`ai-lab/frontend/src/`）

伴学工作台完全复用 `ai-lab` 现有的亮/暗双主题 CSS 变量、Markdown 渲染器与历史侧栏框架，新增代码高内聚在四个文件：

| 文件（`frontend/src/`） | 职责 | 关键设计点 |
| --- | --- | --- |
| `api/study.ts` | REST 与 SSE 流式客户端 | 相对路径 `api/study/...`、`401` 跳 SSO、`TextDecoder` 流式抗截断 |
| `features/study/useStudy.ts` | 伴学工作台状态机 Hook | 五态流转、`AbortController` 真中断、`stage` 步骤就地合并、复用 `useHistory` |
| `features/study/StudyView.tsx` | 工作台主界面与右侧证据抽屉 | 领域筛选芯片、预设示范题、防伪造 `decorateCitations`、事件委托 |
| `styles/study.css` & `styles/global.css` | 主题适配、响应式布局与排版精修 | 侧栏零布局抖动固定占位、复用 `.msg-body` 表格/代码块样式、角标基线对齐 |

---

## 2. 相对路径与抗半包 SSE 消费层（`api/study.ts`）

因为 `ai-lab` 挂载在 Nginx 子路径 `/ailab/` 下（`vite.config.ts` 配了 `base: './'`），前端所有接口请求**一律使用无前导斜杠的相对路径** `api/study/...`：浏览器在 `https://haolo.cloud/ailab/#/study` 发出的请求会被自动解析为 `/ailab/api/study/...`，经 Nginx 剥离 `/ailab/` 前缀后准确命中 FastAPI `:8002`。

流式接口采用 `fetch` + `ReadableStream` 而非原生 `EventSource`，原因很直接：我们需要 `POST` 传递 JSON 查询体、需要精确拦截 `401` 跳转统一 SSO 登录、还需要读取后端 JSON 错误消息（如配额用尽 `429` 或知识库未建库 `503`）。

```ts
const reader = res.body.getReader()
const decoder = new TextDecoder()
let buf = ''
for (;;) {
  const { done, value } = await reader.read()
  if (done) break
  // stream: true 防止单个 UTF-8 汉字被 TCP 分包劈成两半出现乱码
  buf += decoder.decode(value, { stream: true })
  const parts = buf.split('\n\n')
  buf = parts.pop() ?? ''
  for (const part of parts) {
    const line = part.trim()
    if (!line.startsWith('data:')) continue
    const payload = line.slice(5).trim()
    if (!payload || payload === '[DONE]') continue
    const ev = JSON.parse(payload) as StudySseEvent
    if (ev.type === 'error') {
      throw new Error(ev.message || ev.error || '伴学问答执行失败')
    }
    onEvent(ev)
  }
}
```

这里有两处容易忽略的细节：
1. `decoder.decode(value, { stream: true })` 绝不能省——中文在 UTF-8 下占 3 字节，网络流分块经常正好切在字节中间，缺了 `stream: true` 就会在页面上闪出乱码替换符；
2. 每次 `split('\n\n')` 后用 `buf = parts.pop() ?? ''` 留住末尾尚未收完的半包，等下一次 `reader.read()` 拼接完整再 `JSON.parse`。

---

## 3. 五态状态机、步骤就地合并与随时中断（`useStudy.ts`）

`useStudy.ts` 用清晰的五态模型 `StudyPhase = 'idle' | 'running' | 'done' | 'stopped' | 'error'` 管理整个问答生命周期，并把逻辑与视图彻底解耦：

- **步骤时间线就地合并**：后端在检索开始与检索完成时都会推 `step_status`（同一个 `stage: 'retrieve'`），前端按 `stage` 查找覆盖旧条目，而不是把「正在检索…」和「命中 5 段原文」堆成两条冗余行；
- **收到 `retrieval` 即默认聚焦第一条证据**：在模型还在流式吐字时，右侧证据抽屉就已经把 5 条命中博客卡片铺出来并高亮 `[1]`，大幅压低用户的等待焦灼感；
- **`AbortController` 即时中断与切记录防串流**：每次点击「停止」、点击左侧历史记录回放或「新建提问」前，都先执行 `abortRef.current?.abort()`，并在 `catch` 中用 `ctrl.signal.aborted` 区分「用户主动停止（`stopped`）」与「真实网络/服务故障（`error`）」，不会把主动停止误报成红色报错条；
- **输入法组合态保护**：`onKeyDown` 显式判断 `!e.nativeEvent.isComposing`，避免中文拼音敲回车选词时把半截问题直接发送出去。

---

## 4. 防伪造角标 `[1]` 与事件委托（`StudyView.tsx`）

模型输出的正文经过 `renderMd(s.answer)` 转成安全 HTML 后，再通过 `decorateCitations(mdHtml, s.hits.length)` 把角标升级成交互按钮：

```ts
function decorateCitations(html: string, maxRef: number): string {
  if (maxRef <= 0) return html
  return html.replace(/\[(\d{1,2})\]/g, (full, numStr: string) => {
    const n = Number(numStr)
    if (!Number.isInteger(n) || n < 1 || n > maxRef) return full
    return `<button type="button" class="st-cite-pill" data-ref="${n}" title="查看来源片段 [${n}]">[${n}]</button>`
  })
}
```

这里顺手做了一道前端侧**防幻觉边界护栏**：只有编号落在 `1..hits.length` 范围内的角标才会被渲染成可点击的蓝底胶囊 `.st-cite-pill`；哪怕模型偶尔抽风编出一个 `[9]`，也不会产生点开空引用的坏按钮。

点击事件则统一用外层容器的 `handleAnswerClick` 做事件委托：
- 点中 `.st-cite-pill` → 调用 `s.setSelectedRef(Number(citeBtn.dataset.ref))`，右侧对应的原文证据卡立刻高亮框出；
- 点中 `.code-copy` → 复用 `copyText` 一键复制代码块并给出 1.5 秒「已复制」反馈，避免流式重渲染期间反复绑解 DOM 事件。

---

## 5. 线上真实 UI 踩坑与像素级修复复盘（提交 `6a84378`）

M1 第一次部署上线后，我们在真实桌面浏览器逐项点检时发现了两个立刻影响观感的体验问题。它们都不是什么高深框架难题，却非常具有前端工程代表性。

### 踩坑 1：左侧历史会话列表 hover 时发生 UI 位移抖动

**现象**：鼠标移到左侧历史伴学记录条上时，整条文本和卡片高度会轻微跳动一下。

**根因定位**：检查 `frontend/src/styles/global.css` 发现，删除按钮 `.sess-del` 当时用了 `display: none` 隐藏、`.sess:hover .sess-del` 再切回 `display: inline-flex`！这导致两个连锁布局重排（Reflow）：
1. 水平方向：按钮从不占宽度突然插入 flex 行尾，挤占 `.sess-title` 的宽度（且 `.sess-title` 没加 `min-width: 0`）；
2. 垂直方向：按钮高度略高于单行文字，hover 时把整条 `.sess` 撑高了 1–2px，连带把下面的列表项全部往下顶了一格。

**根治方案（零布局重排）**：删除按钮始终占据固定尺寸 `22px × 22px`，只用 `opacity` 与 `pointer-events` 控制显隐，同时锁定 `.sess` 最小高度与标题 `min-width: 0`：

```css
.sess {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  padding: 7px 10px;
}

.sess-title {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sess-del {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 22px;
  height: 22px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.15s ease, color 0.15s ease, background 0.15s ease;
}

.sess:hover .sess-del,
.sess:focus-within .sess-del {
  opacity: 1;
  pointer-events: auto;
}
```

额外收益：加上 `.sess:focus-within .sess-del` 后，键盘 Tab 聚焦访问也能正常操作删除按钮，顺便修好了无障碍交互。

### 踩坑 2：伴学正文 Markdown 排版松散、表格与角标未对齐

**现象**：模型输出的表格、代码块和有序列表在 `#/chat` 对话页显示得非常工整，但在 `#/study` 伴学页却显得挤作一团、表头换行错位、列表缩进偏浅、角标基线略飘。

**根因定位**：`global.css` 里全站统一的 Markdown 表格包装器 `.md-table-wrap`、代码块头部 `.code-head` 与滚动容器样式，全部挂在 `.msg-body` 选择器下；而 `StudyView.tsx` 当初只写了 `className="st-answer-md msg"`，**漏了 `msg-body` 类名**，导致通用 Markdown 样式压根没命中！

**根治方案**：
1. 在 `StudyView.tsx` 补齐 `className="st-answer-md msg msg-body"`，立即继承全站验证过的表格边框、条纹与代码块头部样式；
2. 在 `study.css` 中针对长篇技术讲解精修排版节奏：
   - 标题层级：`h2` 增加底部细分隔线与 `20px 0 10px` 节奏间距，长回答一眼分清「核心结论 / 原理 / 排查 / 规避」；
   - 列表与序号：`ul / ol` 统一 `padding-left: 1.6em`，`li::marker` 染成主题强调色 `var(--accent-ink)` 并加粗；
   - 表格与行内代码：`.md-table-wrap th { white-space: nowrap }` 防止短表头被折成两行、`td { vertical-align: top }` 保证多行单元格顶对齐；行内 `code` 启用 `overflow-wrap: anywhere` 防止超长 JVM 启动参数（如 `-Djdk.tracePinnedThreads=short`）撑爆卡片宽度；
   - 角标胶囊：`.st-cite-pill` 使用 `inline-flex` + `vertical-align: 1px` 与 `line-height: 1.25`，与中文正文基线严丝合缝。

---

## 6. M1 前端验收清单与 M2 演进预留

至此，M1 伴学工作台已经在 `https://haolo.cloud/ailab/#/study` 跑通完整用户体验：
- `npm run build` 零 TypeScript / Vite 警告通过；
- 顶部实时展示知识库规模（文档数 / 切片数）、检索模式（`BM25` / `HYBRID`）与最近同步时间；
- 点击预设问题或自定义提问，流式展示检索步骤、命中原文切片抽屉、可点击 `[1]` 角标与首字/总耗时/Token 指标；
- 侧栏 hover 零位移抖动，长文表格、代码块、列表与角标全套排版对齐，兼容亮/暗双主题与移动端折叠布局。

更重要的是，因为我们在 `api/study.ts` 和 `useStudy.ts` 已经提前锁死了统一的 `StudySseEvent` 协议：
- **下一阶段 M2** 接入混合检索 + 30 题黄金评测后，前端检索徽章会自动点亮 `HYBRID (Vector+BM25)`，几乎零改动即可展示双路召回分数；
- **M3 接入 LangGraph + HITL** 时，只需在 `switch (ev.type)` 里新增 `tool_call` / `approval_required` 两个分支并挂载可编辑闪卡审批卡片，现有流式底座完全复用。

### M1 前端过关验收清单

- [ ] **抗半包与子路径安全**：在 `/ailab/` 子路径下使用相对 API 路径消费 SSE，TCP 分包截断 JSON 或换行符时不丢字、不抛解析异常。
- [ ] **五态流式状态机可控**：覆盖 `idle / retrieving / streaming / done / error` 五态；点击「停止」触发 `AbortController` 立即掐断连接并保留已输出正文。
- [ ] **角标严格联动抽屉**：正文中的 `[1]`、`[2]` 仅对有效范围内的来源渲染为可点击角标，点击后精准高亮并滚动定位右侧原文切片。
- [ ] **UI 稳定性回归**：左侧历史会话栏 hover 时零水平/垂直位移抖动；表格、标题、代码块与角标在亮/暗主题与窄屏抽屉下对齐无溢出。
- [ ] **构建零报错**：`npx tsc --noEmit && npm run build` 0 报错通过。

---

## 路线导航

- 上一篇（后端）：[后端 01 · M1 闭环：543 篇博客父子块增量入库、双通道检索拒答与 SSE 问答接口](/blog/posts/study-copilot-be-01-rag-ingest-and-sse/)
- 下一篇（前端）：[前端 02 · M2 工作台：多轮追问线程、改写过程透出、双精排切换与评测基线面板](/blog/posts/study-copilot-fe-02-multiturn-and-eval-panel/)
- 项目总览：[00 · 项目总览：Haolo Space AI 伴学导师实战](/blog/posts/study-copilot-00-overview/)
- 项目合集：[Haolo Space AI 伴学导师实战](/blog/study-copilot/)
- 前端机制深化：[② 01 SSE 流式消费](/blog/posts/agent-frontend-roadmap-01-sse-fetch-readable-stream/) · [② 03 竞态与中断](/blog/posts/agent-frontend-roadmap-03-race-cancel-and-resume/) · [AI Agent 前端实战](/blog/agent-frontend-roadmap/)
