---
title: '后端 02 · Agent 工具循环、人工确认事务、MCP stdio 与多模态接口'
published: 2026-11-27T09:05:00+08:00
updated: 2026-12-15T21:00:00+08:00
description: '实现知识库助手后端 3–4 阶段：受控 3 轮工具循环与 10 分钟待办草案确认事务，基于 stdio 暴露只读 MCP 工具，以及带魔数校验的图片理解与 WAV 语音转写接口。'
tags: [后端, AI应用, Agent, MCP, 多模态, MySQL]
category: AI应用开发学习路线
draft: false
---

> [!NOTE]
> [上一篇：后端 01 对话与 RAG](/blog/posts/ai-app-workshop-be-01-chat-and-rag/) · [下一篇：后端 03 评测、配额与部署](/blog/posts/ai-app-workshop-be-03-eval-quota-deploy/) · [对应前端 02](/blog/posts/ai-app-workshop-fe-02-rag-agent-media-ops/) · [工作坊合集](/blog/ai-app-workshop/)

当模型不再只是回答文字，而是开始调用工具、写入业务数据和处理二进制媒体文件时，后端的职责就是把**副作用、权限边界和文件风险**全部关进可控的笼子里。后端第二篇集中实现第 3 阶段（Agent + MCP）与第 4 阶段（图片与语音多模态）。

### 后端文件地图

| 文件 | 职责 |
| --- | --- |
| `agent.mjs` | 工具 schema 定义、参数校验、最多 3 轮循环、10 分钟草案与幂等确认事务 |
| `mcp.mjs` | 基于 `2025-11-25` 协议的 JSON-RPC 2.0 stdio 服务，只暴露受限读取工具 |
| `media.mjs` | 请求体大小控制、MIME 与文件头魔数签名预检、视觉/语音能力分发 |
| `model.mjs` | `tool_calls` 协议适配、视觉 `image_url` 与音频 multipart 上游封装 |

## 1. 受控 Agent 工具循环与人工确认事务

停掉旧服务，升级并启动第 3 阶段：

```bash
node setup.mjs 3
node --env-file=.env server.mjs 3
```

`agent.mjs` 面向模型暴露「查待办（读）」和「拟待办（写草案）」两个工具，并定下四条安全红线：
1. **身份永远取自鉴权会话**：工具参数绝不信任模型传入的 `userId`，所有查询与写入强制绑定当前 Bearer Token 对应的登录用户。
2. **严格步数上限与参数校验**：支持 `assistant(tool_calls) → tool(tool_call_id) → assistant` 最多 3 轮循环；工具名不在白名单、参数不合法或超出步数上限立即终止并返回明确错误码。
3. **写操作只生成 10 分钟草案**：模型永远拿不到真正写库或确认接口。收到「待办：整理发布流程」后，`POST /api/agent` 只返回 `trace`、`answer` 与一条 10 分钟有效的 `proposal`，正式待办表保持为空。
4. **锁用户行的幂等确认事务**：用户点击确认后触发 `POST /api/tasks/confirm`。事务先锁住当前用户的账户行，再查该草案是否已被消费或归属当前用户，原子完成「写入正式 `tasks` 表 + 清除草案」。重复或并发提交同一草案 ID 只会产生一条待办并返回同一任务 ID；Bob 提交 Alice 的草案 ID 直接返回 `404`。

## 2. 通过 MCP stdio 安全复用只读工具

为了让外部 IDE 或本地客户端也能读取同一份待办列表，`mcp.mjs` 实现了 `2025-11-25` 协议的 JSON-RPC 2.0 over stdio 生命周期：标准输出专供协议消息（每行一条 JSON），诊断日志走标准错误。 [MCP 生命周期](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle) · [stdio 传输](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)

在权限隔离上采用双层兜底：
- **数据库最小权限**：MCP 子进程使用 `.env` 中独立的只读账号 `MCP_DB_USER` / `MCP_DB_PASSWORD`，仅被授予 `tasks` 表的 `SELECT` 权限，物理上无法写库。
- **工具面只暴露读取**：`tools/list` 只返回 `list_tasks`，由可信操作者在启动子进程时通过环境变量 `MCP_OWNER` 指定查询归属。

用 PowerShell 模拟 Host 完整走一遍握手与调用：

```powershell
$env:MCP_OWNER = 'alice'
@'
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"manual-check","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_tasks","arguments":{}}}
'@ | node --env-file=.env mcp.mjs
```

Bash 可执行 `MCP_OWNER=alice node --env-file=.env mcp.mjs` 粘贴相同四行并按 `Ctrl+D`。预期 `id: 2` 返回工具定义，`id: 3` 返回 Alice 已确认的待办列表。

## 3. 多模态接口：字节上限、文件魔数预检与分发

升级并启动第 4 阶段：

```bash
node setup.mjs 4
node --env-file=.env server.mjs 4
```

`POST /api/media` 直接接收浏览器发来的原始二进制文件字节，把图片问题经 URL 编码放在 `X-Media-Question` 请求头（避免用户问题落入代理的 URL 访问日志）：

1. **先验声明长度，再累计实读字节**：超出 2 MiB 上限立即拒绝并返回 `413`，防止客户端伪造或省略 `Content-Length` 打爆服务端内存。
2. **文件头魔数签名预检**：不只轻信扩展名或 `Content-Type`，`media.mjs` 读取字节头部验证 PNG / JPEG / WAV 签名；把纯文本改名为 `.png` 上传会直接收到 `415`。
3. **无落盘上游分发**：应用不把媒体原件存进数据库；配置 `AI_VISION_MODEL` 与 `AI_AUDIO_MODEL` 后，`model.mjs` 分别将图片编码为 `image_url` 调视觉补全、将 WAV 打包为 multipart 调音频转写接口，只把提取出的文本结果返回前端。 [Chat Completions 接口](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) · [音频转写接口](https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create)

## 验收

```bash
node --env-file=.env smoke.mjs 3
node --env-file=.env smoke.mjs 4
```

- [ ] `smoke.mjs 3` 与 `smoke.mjs 4` 全部输出 PASS。
- [ ] 草案确认前正式待办为空，并发重复确认同一草案仅生成一条待办，Bob 确认 Alice 草案返回 `404`。
- [ ] MCP 模拟 Host 握手正常，仅暴露只读 `list_tasks` 工具且能读出已确认待办。
- [ ] 伪造扩展名的文本文件返回 `415`，超限请求返回 `413`。

参考实现：[agent.mjs](/blog/ai-app-workshop/agent.mjs) · [mcp.mjs](/blog/ai-app-workshop/mcp.mjs) · [media.mjs](/blog/ai-app-workshop/media.mjs)

延伸阅读：[Agent 与工具循环](/blog/posts/ai-app-roadmap-07-agent-basics/) · [多模态应用专题](/blog/posts/ai-app-roadmap-08-multimodal/) · [MCP 与工具生态](/blog/posts/ai-app-roadmap-14-mcp-tools/)

[下一篇 · 后端 03：评测基线、配额限流、可观测与生产发布回滚](/blog/posts/ai-app-workshop-be-03-eval-quota-deploy/)
