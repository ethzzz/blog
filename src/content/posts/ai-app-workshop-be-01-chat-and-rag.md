---
title: '后端 01 · MySQL 会话持久化、SSE 流式生成与 RAG 检索契约'
published: 2026-11-27T09:00:00+08:00
updated: 2026-12-15T21:00:00+08:00
description: '搭建知识库助手后端 1–2 阶段：用 MySQL 事务锁住并发流式对话并记录中断状态，实现文档重叠切块、词项与 Embedding 双路检索，以及严格校验编号引用的 RAG 问答接口。'
tags: [后端, AI应用, MySQL, SSE, RAG, Embedding]
category: AI应用开发学习路线
draft: false
---

> [!NOTE]
> [工作坊总览](/blog/posts/ai-app-workshop-00-overview/) · [下一篇：后端 02 Agent、MCP 与多模态](/blog/posts/ai-app-workshop-be-02-agent-mcp-media/) · [对应前端 01](/blog/posts/ai-app-workshop-fe-01-shell-and-streaming/) · [工作坊合集](/blog/ai-app-workshop/)

后端第一篇覆盖团队知识库助手最核心的两条主链路：一是**可中断、可刷新的多轮流式对话**，二是**有据可查、证据不足敢拒答且跨用户严格隔离的 RAG 知识库**。

### 后端文件地图

| 文件 | 职责 |
| --- | --- |
| `compose.yaml`、`init-dev.sql`、`db.mjs` | MySQL 8.4 三库初始化（`kb_workshop` / `kb_workshop_test` / `kb_workshop_eval`）、连接池与事务 |
| `server.mjs`、`http.mjs` | HTTP 路由、Bearer 鉴权、阶段门控与请求校验 |
| `model.mjs`、`sse.mjs` | mock 与 OpenAI 兼容端点适配（流式 `stream`、非流式 `complete`、向量 `embed`） |
| `rag.mjs` | 文档切块、向量入库、词项/余弦相似度召回、Prompt 组装与引用 Schema 校验 |
| `smoke.mjs` | 独立测试库分阶段自动验收 |

## 1. 准备源码与 MySQL 三库环境

在博客仓库外新建练习目录，拉取源码并安装依赖（也可以直接复制仓库的 `lab/ai-app-workshop/`）：

```powershell
node --version
mkdir kb-workshop
cd kb-workshop
Invoke-WebRequest https://haolo.cloud/blog/ai-app-workshop/setup.mjs -OutFile setup.mjs
node setup.mjs 1
npm.cmd ci
Copy-Item dev.env.example .env
```

Bash 可替换为 `curl -fSLo setup.mjs https://haolo.cloud/blog/ai-app-workshop/setup.mjs`、`npm ci` 与 `cp dev.env.example .env`。在 `.env` 为 `MYSQL_ROOT_PASSWORD` 和 `DB_PASSWORD` 分别设置密码后启动数据库与第 1 阶段服务： [MySQL Docker 官方镜像](https://hub.docker.com/_/mysql)

```bash
docker compose up -d --wait
node --env-file=.env server.mjs 1
```

用命令行直接验证建会话与 SSE 流式输出：

```powershell
$base = 'http://127.0.0.1:8787'
$headers = @{ Authorization = 'Bearer alice-local' }
Invoke-RestMethod "$base/api/health"
$chat = Invoke-RestMethod "$base/api/conversations" -Method Post -Headers $headers `
  -ContentType 'application/json' -Body (@{ title = 'Release' } | ConvertTo-Json)
$payload = @{ id = $chat.id; text = 'Hello' } | ConvertTo-Json -Compress
$payload | curl.exe -N "$base/api/chat" -H 'Authorization: Bearer alice-local' `
  -H 'Content-Type: application/json' --data-binary '@-'
```

预期依次收到多条 `event: delta`，最后收到 `event: done`。

## 2. 串行会话锁与可中断流式状态机

`POST /api/chat` 的难点不是把文字吐给浏览器，而是**并发发送防乱序**和**客户端按下停止后的状态落盘**：

1. **事务内锁定当前会话**：服务端从访问密钥解析用户归属，用 `SELECT ... FOR UPDATE` 锁住该用户的目标会话行，串行检查是否已有 `generating` 状态的未完成轮次，并读取最近最多 8 条已完成消息作为多轮上下文。事务同时插入本轮用户消息与一条 `generating` 助手占位记录，**提交事务后再去调用外部模型**（绝不在数据库事务里等待慢网络），其他会话不受阻塞。 [InnoDB 锁定读](https://dev.mysql.com/doc/refman/8.4/en/innodb-locking-reads.html)
2. **中断信号贯通到底**：浏览器断开连接或触发 `AbortController.abort()` 时，服务端立即向模型适配器传递取消信号，停止继续读取上游响应流，并将已生成的部分文本连同 `status = "interrupted"` 写回占位记录。刷新页面后历史记录仍完整可见，不会丢失半截回答或卡死会话锁。
3. **跨分块 SSE 解析**：`sse.mjs` 同时用于服务端消费上游模型流和浏览器消费工作台流，正确处理 UTF-8 多字节字符或 `CRLF` 被拆在两个网络 chunk 里的边界。

## 3. 文档切块、双路检索与事务入库

停掉服务后升级到第 2 阶段：

```bash
node setup.mjs 2
node --env-file=.env server.mjs 2
```

在 `rag.mjs` 与 `POST /api/documents` 中，一篇文档入库经历三步：
1. **重叠切块**：正文按 `360` 字符切块、步长 `300` 字符，相邻分块保留 `60` 字符重叠，降低关键句恰好被切在边界处的召回损失。
2. **先算向量再起事务**：若 `.env` 配置了 `AI_EMBED_MODEL`，服务端先对全部分块调用 `model.embed` 拿到向量，再在同一个 MySQL 事务里写入文档记录和分块（向量存 JSON 列、模型标识存文本列）；分块带文档外键，调用 `DELETE /api/document?id=...` 时级联清除全部分块。 [Embeddings 接口](https://developers.openai.com/api/reference/resources/embeddings/methods/create)
3. **按用户隔离召回**：每个用户上限 30 篇文档；无密钥模式走词项匹配打分，配置向量模型后按当前用户拉出候选分块在 Node.js 侧计算余弦相似度。更换 Embedding 模型后需重新导入文档以对齐向量空间。

## 4. 把回答、引用与拒答写成硬契约

`POST /api/ask` 把系统提示、用户问题与服务端筛选出的**编号候选片段**发给模型，并守住三条硬底线：
- **候选不足直接拒答**：未召回到达标片段时，不让模型凭记忆瞎编，直接返回 `abstained: true` 与空引用数组。
- **结构化输出强校验**：要求模型返回 `{ answer, citations, abstained }`，后端逐项校验字段类型、长度、拒答状态，以及 `citations` 中的每一个编号是否都属于**本轮送入模型的候选编号集合**。若将 mock 的引用编号篡改成不存在的 `[99]`，接口直接抛出 `INVALID_ANSWER_SCHEMA`。
- **原文读取二次鉴权**：`GET /api/document?id=...` 始终按当前登录用户核对归属；Bob 即便猜到 Alice 的文档 ID 也只会收到 `404`。

## 验收

```bash
node --env-file=.env smoke.mjs 1
node --env-file=.env smoke.mjs 2
```

- [ ] `smoke.mjs 1` 与 `smoke.mjs 2` 全部输出 PASS。
- [ ] Alice 中断流式输出后，重新查询 `/api/messages` 能看到已生成片段和 `interrupted` 标记，且后续可继续发送新消息。
- [ ] Alice 问「发布流程」命中文档且引用可查回原文；问「今日食堂菜单」返回拒答；Bob 查同一问题拒答且直访 Alice 文档 ID 返回 `404`。
- [ ] Alice 删除文档后复问，旧分块已随外键级联清除。

参考实现：[server.mjs](/blog/ai-app-workshop/server.mjs) · [db.mjs](/blog/ai-app-workshop/db.mjs) · [model.mjs](/blog/ai-app-workshop/model.mjs) · [rag.mjs](/blog/ai-app-workshop/rag.mjs)

延伸阅读：[Prompt 工程](/blog/posts/ai-app-roadmap-03-prompt-engineering/) · [结构化输出](/blog/posts/ai-app-roadmap-05-structured-output/) · [RAG 检索增强](/blog/posts/ai-app-roadmap-06-embeddings-and-rag/)

[下一篇 · 后端 02：Agent 工具循环、人工确认事务、MCP stdio 与多模态接口](/blog/posts/ai-app-workshop-be-02-agent-mcp-media/)
