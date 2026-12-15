---
title: '前端 02 · 引用回看、Agent 确认流、媒体复用与用量反馈交互'
published: 2026-11-27T09:20:00+08:00
updated: 2026-12-15T21:00:00+08:00
description: '拆解团队知识库助手 2–5 阶段前端交互：文档删改联动清屏与引用回看原文、Agent 草案防重确认、图片/WAV 直传与人工复核填回对话、以及用量统计与逐条质量反馈面板。'
tags: [前端, JavaScript, AI交互, RAG, Agent, 多模态]
category: AI应用开发学习路线
draft: false
---

> [!NOTE]
> [上一篇：前端 01 外壳与流式会话](/blog/posts/ai-app-workshop-fe-01-shell-and-streaming/) · [工作坊总览](/blog/posts/ai-app-workshop-00-overview/) · [对应后端 02](/blog/posts/ai-app-workshop-be-02-agent-mcp-media/) · [毕业验收](/blog/posts/ai-app-roadmap-13-project-ai-app/)

把流式聊天外壳搭好之后，知识库引用、Agent 写操作确认、图片/语音识别和用量反馈四块业务面板就全部接在同一个 `app.mjs` 契约层上。前端第二篇聚焦这四类高频 AI 产品交互的边界细节。

## 1. 知识库导入、引用按需回看与级联清屏

知识库面板围绕「让用户能核对每一条引用来源，同时不留过期脏视图」设计：

1. **按需回看原文**：提交 `#ask` 拿到 `{ answer, citations }` 后，前端用 `textContent` 渲染答案并清空旧原文区 `$("source")`，然后把每条引用渲染为「摘要片段 + 来源按钮（`标题 · 片段 N`）」。点击按钮时才请求 `GET /api/document?id=...` 拉取完整原文显示在 `#source`，避免一次问答返回几十 KB 全文拖慢首响应。
2. **删除文档同步清理关联视图**：点击删除按钮时先走 `window.confirm` 二次确认，调用 `DELETE /api/document` 成功后**同步清空 `#source`、旧回答 `#answer` 与旧引用列表 `#citations`**，再刷新文档目录——防止界面上还挂着指向已删除文档的失效引用按钮。

## 2. Agent 轨迹展示与防竞态确认流

AI 触发副作用（创建待办）时，前端用显式的「展示轨迹 + 独立确认按钮」把决定权留在用户手里：

- **每次新提问先清旧草案**：提交 `#agent` 前立刻重置 `proposal = undefined` 并隐藏 `#confirm` 按钮，避免新请求报错或只执行了查询工具时，界面还残留上一轮的「确认创建」按钮导致误点。
- **执行轨迹透明可见**：响应返回后拼接展示 `result.answer`、草案标题和工具执行轨迹 `result.trace.join(" → ")`，只有 `result.proposal` 存在时才点亮 `#confirm`。
- **局部快照防并发确认串态**：点击确认时先把当前草案拍进局部变量 `const pending = proposal;`，发完 `POST /api/tasks/confirm` 后再核对 `if (proposal === pending)` 才清空并提示「已创建」，最后调用 `refreshTasks()` 刷新正式待办列表。

## 3. 图片与 WAV 上传、错误重试与人工复核回填

多模态面板刻意把**「文件选择 → 识别提取 → 人工编辑 → 发送对话」**拆成独立动作，绝不在识别完之后替用户自动发进聊天：

```js
$("media").onsubmit = protect(async ({ currentTarget: form }) => {
  const { file, question } = values(form);
  const type = /\.wav$/i.test(file.name) ? "audio/wav" : file.type;
  const result = await api("/api/media", {
    method: "POST",
    headers: { "Content-Type": type, "X-Media-Question": encodeURIComponent(question) },
    body: file,
  });
  $("media-result").textContent = result.text;
  $("use-media").hidden = false;
});
```

这里处理了三个真实浏览器细节：
1. **WAV MIME 类型兼容**：不同操作系统与浏览器对 `.wav` 文件上报的 `file.type` 可能是 `audio/x-wav`、`audio/wave` 甚至空字符串，前端按扩展名统一归一化为 `audio/wav` 再发给后端。
2. **非 ASCII 问题编码进请求头**：HTTP Header 不能直接放中文，前端用 `encodeURIComponent(question)` 写入 `X-Media-Question`，后端解码还原。
3. **失败保留原选文件 + 回填不自动发送**：如果触发 `413` / `415` 或上游模型超时，`#media` 表单不执行 `reset()`，保留用户已选文件方便调整后重试；成功拿到文本后，点击「填入对话」只把前 2000 字写入 `#question` 并聚焦光标，用户检查并修正识别错字后再手动发送。

## 4. 用量汇总、请求 ID 与逐条反馈闭环

第 5 阶段的「用量与反馈」面板调用 `GET /api/usage` 渲染两块信息：
- **配额与成本摘要**：直观展示「今日（UTC）请求数 / 日配额上限」「已采集 token 与含用量样本条数」「平均耗时（ms）」，让测试成员自己就能预判是否临近限额。
- **最近请求与就地打分**：遍历 `usage.recent`，仅对 `run.status === "ok"` 的成功记录渲染「有帮助（`1`）」和「待改进（`-1`）」按钮，当前已选评分高亮显示 `✓`。点击即调用 `POST /api/feedback` 并刷新列表，形成可回读的质量信号闭环。

## 浏览器端验收清单

- [ ] 导入「发布流程」后提问，点击引用按钮可打开原文；删除该文档后旧答案、旧引用与原文区同步清空。
- [ ] 向待办助手发送「待办：整理发布流程」，确认前正式待办列表为空；点击确认后出现新待办，且连点或刷新后不会重复生成。
- [ ] 上传 PNG 截图与 WAV 音频均可拿到识别文本，点击「填入对话」只填充聊天输入框并自动聚焦；上传假 PNG 或超限文件在状态条看到带 `requestId` 的明确错误码，且保留文件输入便于重选。
- [ ] 在「用量与反馈」点击刷新看到 UTC 请求计数和耗时，给成功请求点击「有帮助」后显示 `✓` 且刷新仍保留。

参考实现：[app.mjs](/blog/ai-app-workshop/app.mjs)

[回顾后端系列 · 后端 01](/blog/posts/ai-app-workshop-be-01-chat-and-rag/) · [前往毕业验收](/blog/posts/ai-app-roadmap-13-project-ai-app/) · [返回工作坊合集](/blog/ai-app-workshop/)
