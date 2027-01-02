---
title: '实战 00 · 团队知识库助手总览（后端/前端双系列与接口契约）'
published: 2026-11-27T08:55:00+08:00
updated: 2027-01-02T21:35:00+08:00
description: '团队知识库助手项目总览：先定义 13 个同源接口与 SSE 帧协议，再拆分为后端 3 篇（对话/RAG/Agent/MCP/多模态/评测部署）与前端 2 篇（SSE 增量解码/状态机/引用与确认流）。'
tags: [AI应用, 项目实战, 总览, RAG, SSE, MCP]
category: AI应用开发学习路线
draft: false
---

> [!NOTE]
> 这是「AI 应用工作坊（团队知识库助手）」的共享总览。合集页：[AI 应用工作坊](/blog/ai-app-workshop/) · [① AI 应用开发路线](/blog/ai-app-roadmap/) · [毕业验收](/blog/posts/ai-app-roadmap-13-project-ai-app/) · [进阶路线：② AI Agent 前端](/blog/agent-frontend-roadmap/) · [③ Agent 全栈](/blog/agent-fullstack-roadmap/)

团队成员登录工作台后，可以在同一个应用里完成五件事：可中断的多轮流式对话、导入团队文档并带原文引用问答、让 Agent 查询或起草待办（并经 MCP 给外部客户端复用读取）、上传截图或 WAV 语音把识别结果填回对话，以及查看配额用量、提交质量反馈和跑回归评测。

参考源码位于博客仓库 `lab/ai-app-workshop/`，通过启动参数 `node --env-file=.env server.mjs <stage>`（1 到 5）逐阶段开放能力，并配套 `smoke.mjs <stage>` 与 `evaluate.mjs` 自动验证。本工作坊按**共享总览 + 后端系列 + 前端系列**组织，先对齐接口与 SSE 帧契约，再分端整块吃透全部实现。

## 1. 系统架构与运行边界

```text
┌────────────────────────────────────────────────────┐
│  浏览器工作台 (index.html + app.mjs + sse.mjs)     │
│  阶段面板显隐 / SSE 增量渲染 / 引用回看 / 草案确认 │
└─────────────────────────┬──────────────────────────┘
                          │ 同源 HTTP + Bearer Key + SSE
┌─────────────────────────▼──────────────────────────┐
│  Node.js 24 服务 (server.mjs)                      │
│  ├── model.mjs / sse.mjs  流式对话、视觉与音频适配 │
│  ├── rag.mjs              切块、向量检索与引用校验 │
│  ├── agent.mjs / media.mjs 工具循环、草案与媒体检  │
│  └── ops.mjs / db.mjs     配额事务、日志、MySQL 8.4│
└──────────────┬───────────────────────────┬─────────┘
               │                           │ 只读账号 (MCP_DB_USER)
┌──────────────▼───────────┐   ┌───────────▼─────────┐
│  MySQL 8.4               │   │  mcp.mjs (stdio)    │
│  会话/文档/待办/用量反馈 │   │  外部 Host 只读工具 │
└──────────────────────────┘   └─────────────────────┘
```

核心原则：
- **模型凭据永不出服务端**：浏览器始终通过同源 HTTP 调用工作台；上游模型协议差异、密钥、配额与用户数据隔离全部收口在 Node.js 后端。
- **确定性 mock 先行**：默认无需外部模型密钥即可跑通流式中断、跨用户隔离、引用校验、并发确认、MCP 握手与回归评测；接入真实兼容模型后验收语义质量与真机耗时。

## 2. 前后端接口与 SSE 契约

| 阶段 | 端点 | 方法 | 契约要点 |
| --- | --- | --- | --- |
| 1 | `/api/health` | `GET` | 返回当前已开启的 `stage`（1–5），前端据此显隐对应面板 |
| 1 | `/api/conversations`、`/api/messages` | `GET` / `POST` | 按用户隔离会话与消息历史（含 `status: "interrupted"` 中断标记） |
| 1 | `/api/chat` | `POST` (SSE) | 请求 `{ id, text }`；响应逐帧推送 `event: delta` / `event: done` / `event: error` |
| 2 | `/api/documents`、`/api/document` | `GET` / `POST` / `DELETE` | 导入文档并切块入库、按归属读取原文、级联删除文档与分块 |
| 2 | `/api/ask` | `POST` | 返回 `{ answer, citations[], abstained }`，引用编号严格经后端核对 |
| 3 | `/api/agent`、`/api/tasks`、`/api/tasks/confirm` | `GET` / `POST` | Agent 返回 `answer`、`trace[]` 与待确认 `proposal`；确认接口幂等落正式待办 |
| 4 | `/api/media` | `POST` (binary) | 原始文件字节流提交，`Content-Type` 标识图片/WAV，`X-Media-Question` 携带编码问题 |
| 5 | `/api/usage`、`/api/feedback` | `GET` / `POST` | 查询当前用户 UTC 日请求配额、token 与最近请求；对 `ok` 请求提交 `1` / `-1` 评分 |

错误响应统一返回 `{ code, requestId }`，前端可直接展示错误码与 `requestId`，后端日志按同一 `requestId` 定位现场。

## 3. 双系列目录

### 后端系列（Node.js / MySQL / RAG / Agent & MCP / 评测部署）

| 篇目 | 覆盖阶段 | 主题与核心文件 |
| --- | --- | --- |
| [后端 01 · MySQL 会话持久化、SSE 流式生成与 RAG 检索契约](/blog/posts/ai-app-workshop-be-01-chat-and-rag/) | 阶段 1–2 | MySQL 8.4 连接池、会话行锁与中断状态、切块与双路检索、结构化引用与拒答校验（`server.mjs`、`db.mjs`、`model.mjs`、`rag.mjs`） |
| [后端 02 · Agent 工具循环、人工确认事务、MCP stdio 与多模态接口](/blog/posts/ai-app-workshop-be-02-agent-mcp-media/) | 阶段 3–4 | 3 轮工具循环、10 分钟草案与幂等确认事务、MCP `2025-11-25` stdio 只读暴露、媒体魔数预检与上游分发（`agent.mjs`、`mcp.mjs`、`media.mjs`） |
| [后端 03 · 评测基线、配额限流、可观测与生产发布回滚](/blog/posts/ai-app-workshop-be-03-eval-quota-deploy/) | 阶段 5 | 独立评测库与 `evaluate.mjs` 回归门禁、同事务分钟/日配额、脱敏日志、Nginx SSE 反代与 `mysqldump` 备份回滚（`ops.mjs`、`evaluate.mjs`、`eval-cases.json`） |

### 前端系列（浏览器 ES Module / SSE 状态机 / 业务交互闭环）

| 篇目 | 覆盖阶段 | 主题与核心文件 |
| --- | --- | --- |
| [前端 01 · 工作台外壳、SSE 增量解码与可中断会话状态](/blog/posts/ai-app-workshop-fe-01-shell-and-streaming/) | 阶段 1 | 阶段面板渐进显隐、统一 `request()` 与 `protect()` 错误边界、`sse.mjs` 跨分块解析器、`AbortController` 停止与会话竞态防护（`index.html`、`sse.mjs`、`app.mjs`） |
| [前端 02 · 引用回看、Agent 确认流、媒体复用与用量反馈交互](/blog/posts/ai-app-workshop-fe-02-rag-agent-media-ops/) | 阶段 2–5 | 文档删除级联清屏、原文按需回看、草案防重确认、WAV MIME 兜底与「填入对话」、用量汇总及逐条反馈交互（`app.mjs`） |

## 4. 联调与验收节奏

- 先在独立目录运行 `node setup.mjs 1` 到 `5` 拉取对应阶段文件，并用 `node --env-file=.env server.mjs <stage>` 启动服务。
- 后端每完成一块立即运行 `node --env-file=.env smoke.mjs <stage>` 在独立测试库回归；前端在浏览器 DevTools Network 面板对照校验 SSE 帧、错误码与跨用户隔离。
- 全部 5 篇完成后，按[毕业验收 · 交付团队知识库助手](/blog/posts/ai-app-roadmap-13-project-ai-app/)用 Alice 与 Bob 两套身份完成端到端演示。

[进入后端 01](/blog/posts/ai-app-workshop-be-01-chat-and-rag/) · [进入前端 01](/blog/posts/ai-app-workshop-fe-01-shell-and-streaming/) · [返回工作坊合集](/blog/ai-app-workshop/) · [继续进阶：② AI Agent 前端实战](/blog/agent-frontend-roadmap/)
