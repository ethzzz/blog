---
title: '前端 01 · 工作台外壳、SSE 增量解码与可中断会话状态'
published: 2026-11-27T09:15:00+08:00
updated: 2026-12-15T21:00:00+08:00
description: '拆解团队知识库助手浏览器端底座：按阶段动态显隐面板、统一请求错误与 requestId 透传、手写抗分块截断的 SSE 异步迭代器，以及可停止且防切换竞态的多轮流式对话交互。'
tags: [前端, JavaScript, SSE, AI应用, 状态管理]
category: AI应用开发学习路线
draft: false
---

> [!NOTE]
> [工作坊总览](/blog/posts/ai-app-workshop-00-overview/) · [下一篇：前端 02 引用、Agent 与媒体交互](/blog/posts/ai-app-workshop-fe-02-rag-agent-media-ops/) · [对应后端 01](/blog/posts/ai-app-workshop-be-01-chat-and-rag/) · [工作坊合集](/blog/ai-app-workshop/)

AI 应用前端和普通 CRUD 页面最大的差别在「流式长连接 + 随时可中断 + 并发防串话」。前端第一篇聚焦工作台的外壳架构与第 1 阶段的流式对话核心，全部代码落在 `index.html`、`sse.mjs` 和 `app.mjs` 三个原生模块中。

### 前端文件地图

| 文件 | 职责 |
| --- | --- |
| `index.html` | 登录表单与带 `data-stage="1..5"` 标记的五块渐进式工作台面板 |
| `sse.mjs` | 浏览器与 Node 共用的 SSE 异步生成器，处理 UTF-8 / CRLF 跨网络分块与大小上限 |
| `app.mjs` | 统一请求层 `request()`、异常包装 `protect()`、流式渲染、中断控制与各业务面板交互 |

## 1. 阶段驱动的外壳初始化与统一异常边界

同一个前端页面要适配后端的 1 到 5 全部阶段，不需要维护五份 HTML。登录提交时前端先拉 `GET /api/health` 读取后端当前的 `stage`，再用一行循环按需显隐面板：

```js
stage = (await api("/api/health")).stage;
await refreshChats();
for (const panel of document.querySelectorAll("[data-stage]")) {
  panel.hidden = Number(panel.dataset.stage) > stage;
}
if (stage >= 2) await refreshDocuments();
if (stage >= 3) await refreshTasks();
if (stage >= 5) await refreshUsage();
```

同时把登录后的敏感输入框立刻清空（`$("key").value = ""`），密钥只留在模块内存变量 `key` 里。

所有网络调用与事件监听都收口到两个小工具函数：
- **`request(path, options)`**：自动附加 `Authorization: Bearer` 头与 JSON 序列化；若 HTTP 非 2xx，尝试解析后端 `{ code, requestId }` 并拼成带请求 ID 的错误消息，方便用户直接把 `requestId` 报给后端查日志。
- **`protect(action)`**：包装所有表单提交与按钮点击，统一清空旧状态条并在 `catch` 中区分 `error.name === "AbortError"`（显示友好提示「已停止生成。」）和其他业务异常。

## 2. 手写抗分块截断的 SSE 异步迭代器 `sse.mjs`

原生 `EventSource` 只支持 `GET` 且不能带自定义 `Authorization` 请求头，因此工作台用 `fetch(POST /api/chat)` 配合 `response.body` 流式读取，并由 `sse.mjs` 将字节流解码为 `{ type, data }` 事件帧。

生产级 SSE 解析必须处理三个真实网络坑：
1. **UTF-8 多字节字符被切在两个 chunk 之间**：直接交给 `body.pipeThrough(new TextDecoderStream()).getReader()`，由标准流解码器自动缓冲不完整字节。
2. **`\r\n`（CRLF）恰好在分块边界断开**：扫描换行符时，如果缓冲末尾正好落在一个孤立的 `\r`（`buffer[end] === "\r" && end === buffer.length - 1`），先跳出内层循环等下一个 chunk 到来再决定消费 `\r\n` 还是单个 `\r`，避免把一条换行错切成两行空行提前结束事件。
3. **单行与单事件体积上限防 OOM**：累计 `size` 与 `buffer.length` 均设置 `1_048_576`（1 MiB）上限，超限立即抛出 `SSE_EVENT_TOO_LARGE` 或 `SSE_LINE_TOO_LARGE`，并在 `finally` 中 `reader.cancel()` + `reader.releaseLock()` 确保底层连接彻底释放。

## 3. 可中断流式渲染与会话切换竞态防护

`$("#chat").onsubmit` 展示了一个稳健的流式对话状态机如何管好按钮互斥、乐观渲染、停止信号和异常收尾：

```js
chatController = new AbortController();
$("send").disabled = $("conversations").disabled = $("new-chat").querySelector("button").disabled = true;
$("stop").disabled = false;
```

关键设计点有四处：
1. **生成期锁定上下文切换**：发出流式请求时立刻禁用「发送」「会话下拉框」和「新建会话」按钮，只点亮「停止」按钮（点击即调用 `chatController?.abort()`），避免用户在半途中切走会话把新 token 写进错误 DOM。
2. **增量纯文本更新防 XSS**：收到 `event: delta` 时把增量拼进 `output`，通过 `answer.textContent = ...` 更新助手节点；全程不使用 `innerHTML`，哪怕模型输出恶意 `<script>` 或 HTML 标签也只会按字面文本展示。
3. **用显式 `done` 标记识别半途断流**：只有收到 `event: done` 才置 `completed = true` 并在输入框内容未被用户修改时 `form.reset()`。如果网络在最后一个增量和 `done` 之间断开，前端在循环结束后抛出「生成中断，请刷新会话确认已保存的内容」，并在 `finally` 里给助手消息补上「（已中断）」标记，绝不把截断的回答伪装成完整回复。
4. **普通切换会话时的竞态防串**：`refreshMessages()` 在 `await api(...)` 返回后检查 `if (id !== $("conversations").value) return;`，防止慢请求的旧会话消息晚到覆盖用户刚刚切过去的新会话。

## 浏览器端验收清单

- [ ] 用 `alice-local` 登录第 1 阶段服务，仅第 1 阶段对话面板可见；切换到第 5 阶段服务后全部面板自动展开。
- [ ] 发送长问题观察 Network 中 `POST /api/chat` 逐帧到达，点击「停止」立即中止连接、状态栏提示「已停止生成。」、消息末尾标出「（已中断）」，刷新页面重登后能读回已落盘的部分内容。
- [ ] 在生成进行中验证发送按钮、新建会话和会话切换下拉框均为禁用态，结束或停止后全部恢复。
- [ ] 发送包含 `<img src=x onerror=alert(1)>` 的测试文本，确认页面按纯文本字面渲染无脚本执行。

参考实现：[index.html](/blog/ai-app-workshop/index.html) · [sse.mjs](/blog/ai-app-workshop/sse.mjs) · [app.mjs](/blog/ai-app-workshop/app.mjs)

[下一篇 · 前端 02：引用回看、Agent 确认流、媒体复用与用量反馈交互](/blog/posts/ai-app-workshop-fe-02-rag-agent-media-ops/)
