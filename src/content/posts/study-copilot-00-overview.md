---
title: '00 · 项目总览：Haolo Space AI 伴学导师实战（M0 环境审计、双库隔离与统一 SSE 契约）'
published: 2026-12-29T15:30:00+08:00
updated: 2027-01-02T21:25:00+08:00
description: '从 0 到 1 打造真实运行在 Haolo Space 生产环境的 AI 伴学导师（Study Copilot）：开工前先做 6 项真实服务器与仓库审计，在 2.2 GiB 内存约束下确定双 SQLite 物理隔离、统一 8 类 SSE 契约、LWW 闪卡安全合并与 M1–M6 六阶段演进路线。'
tags: [Study Copilot, Agent实战, FastAPI, React, RAG, SSE, 总览]
category: 伴学Agent实战
draft: false
---

> [!TIP]
> **教材学习卡 · 实战项目共享总览（M0）**
> - **前置建议**：建议先读完 [① AI 应用开发路线](/blog/ai-app-roadmap/)（或有任意 Web 全栈开发经验），并在实战过程中随时回查 [② AI Agent 前端实战](/blog/agent-frontend-roadmap/) 与 [③ Agent 全栈开发路线](/blog/agent-fullstack-roadmap/) 对应章节。
> - **本篇目标**：先做真实线上资源与数据契约审计，锁定「双 SQLite 隔离 + 统一 8 类 SSE 契约 + LWW 无损合并」三条架构红线，确保从 M1 一路演进到 M6 零推翻重写。
> - **直达入口**：[项目合集](/blog/study-copilot/) · [后端 01：M1 入库检索与 SSE 接口](/blog/posts/study-copilot-be-01-rag-ingest-and-sse/) · [前端 01：M1 流式工作台与排版调优](/blog/posts/study-copilot-fe-01-workbench-and-typography/)
> - **理论对照**：[② 07 Agent 事件协议](/blog/posts/agent-frontend-roadmap-07-agent-event-protocol/) · [③ 04 生产级 RAG](/blog/posts/agent-fullstack-roadmap-04-production-rag/) · [③ 06 C 端 Agent 实践](/blog/posts/agent-fullstack-roadmap-06-c-end-agent-practice/)

很多学习 Agent 开发的同学都有过同样的困惑：理论文章看了十几篇，LangGraph、RAG、MCP、HITL、Eval 概念全背得出来，可一旦要自己从 0 到 1 在真实生产服务器上落一个能天天用的 Agent 产品，立刻会被一连串现实问题拦住：

- 服务器只有 **2.2 GiB 可用内存**，拉不起 Milvus，也塞不下本地 2GB 的 Embedding 模型，RAG 怎么建？
- 线上已经有成熟的 SSO 门禁、模型网关和 C 端速查卡云同步，新 Agent 怎么无缝融入而**不把老数据写丢、不把已有服务打挂**？
- 前后端如何先签好一套**从 M1 最小 RAG 一路用到 M6 LangGraph + 人工审批都不需要推倒重来**的 SSE 协议？

**Haolo Space AI 伴学导师（Study Copilot）** 就是为了正面回答这些问题而做的真实生产项目——它直接部署在 `https://haolo.cloud/ailab/#/study`，覆盖本站 580+ 篇系统技术博客，按 **M0 架构审计 → M1 最小 RAG 闭环 → M2 混合检索评测 → M3 LangGraph + HITL 跨端写闪卡 → M4 上下文与长期记忆 → M5 体验与学习中心联动 → M6 评测看板与红蓝安全** 一步步迭代。

本系列坚持一个铁律：**每一个里程碑先写代码、过自动化单测、真上线实测踩坑，再把真实源码、实测指标和修复复盘沉淀为前后端双系列文章**。

---

## 1. 开工前先做真实环境审计：提前排除的 6 个大坑

在写下第一行业务代码前，我们先对本地仓库与线上生产服务器做了一次完整盘点。下面这 6 条实测事实，直接决定了整个项目的技术选型，也省下了后期大量返工：

| 审计项 | 生产环境实测真相 | 若盲目照搬网文教程会踩的坑 | 本项目确立的工程防线 |
| --- | --- | --- | --- |
| **服务器资源红线** | Python `3.12.3`、SQLite `3.45.1`（内置 FTS5）、可用内存仅 **2.2 GiB**（总 `3.8 GiB`），原则上不新增 pm2 进程 | 盲目部署 Milvus / Qdrant 或在进程里加载 PyTorch `bge-m3`，直接触发 OOM 把整机打死 | **零新增 pm2 进程**，直接内聚到现有 `ai-lab`（`:8002`）；1.2 万条切片的 `float32` 向量仅占十几 MB 内存，用 `SQLite + FTS5 + numpy` 毫秒级检索 |
| **模型网关与降级** | `ai-lab` 经 `model-gateway`（`:4178/v1`）通过项目密钥 `ai-chat` 调用路由 `ai-chat`（上游 `deepseek-flash`），另预留轻量模型路由；`/v1/embeddings` 端点存在但初期未授权别名 | 把向量检索写死为强依赖，网关尚未配好 Embedding 路由时整个 M1 卡死 | 抽象 `EmbeddingClient` + **自动降级**：未配置 `STUDY_EMBED_MODEL` 时自动以 FTS5 BM25 跑通零阻塞；网关配好后跑一次 `--embed` 即可无痛升混合检索 |
| **博客语料来源** | 线上服务器本就有完整博客源码 `/root/blog-src/src/content/posts/`，本机位于 `astro-blog-fuwari/src/content/posts/` | 写爬虫去抓线上 HTML 既脆弱，又丢失 YAML frontmatter 里的分类、标签和草稿标记 | 直接读取 `.md/.mdx` 源码（`STUDY_BLOG_POSTS_DIR` 可配），跳过 `draft: true`，结合原文 SHA-256 哈希做**毫秒级增量入库** |
| **SM-2 速查卡真相** | `notelab-c` 的 SM-2 闪卡存在 `localStorage("notelab.memory.v1")`，云同步复用 `notelab-java` 的 `/api/c/game/save?game=memory`，语义为 **LWW + 墓碑整库覆盖** | 如果 M3 审批通过后直接 POST 几张新闪卡覆盖云端，会**瞬间清空用户全部已有摘录、闪卡、片段与习惯** | 严格设计「拉云端 → 按 `flashcard:title` 做 LWW + 墓碑安全合并 → 推回云端 + 同源更新 `localStorage` 并广播事件」，零新建 MySQL 表、零覆盖风险 |
| **学习进度与鉴权** | `notelab-java` 已提供 `/api/c/study/progress` 与 `/api/c/study/catalog`，同域请求天然携带 `notelab_c_session` Cookie | 另建一套鉴权或让 Python 直连 MySQL，会打破微服务数据边界 | `ai-lab` 保持零直连 MySQL，内网回调 `127.0.0.1:8001/api/c/...` 透传 Cookie，完全复用既有 C 端权限边界 |
| **SQLite 写入锁竞争** | 现有 `data/ai-lab.db` 承接全站聊天会话、Agent 运行记录与每日配额扣减 | 543 篇博客重建上万条 FTS5 索引若写进同一个 SQLite 文件，会阻塞在线聊天与额度记账 | **双 SQLite 物理隔离**：共享知识库独立落 `data/study-kb.db`（WAL 模式，可随时重建）；用户运行态、记忆与配额落 `data/ai-lab.db` |

---

## 2. 总体系统架构与四条线上硬约定

```text
┌─────────────────────────────────────────────────────────────────────────┐
│  浏览器（React + Vite SPA @ https://haolo.cloud/ailab/#/study）          │
│  HashRouter + 相对路径 api/study/* + 流式状态机 + 角标引用抽屉            │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    │ HTTPS + Cookie (notelab_c_session)
┌───────────────────────────────────▼─────────────────────────────────────┐
│  Nginx :443（SSO auth_request 注入 X-Auth-User: c:uid，关闭缓冲）        │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    │ proxy_pass 127.0.0.1:8002
┌───────────────────────────────────▼─────────────────────────────────────┐
│  ai-lab FastAPI (:8002 · app/study/*)                                   │
│  ├── parser.py / tokenizer.py / ingest.py   MDX 父子块解析与哈希增量入库 │
│  ├── kb_store.py / embeddings.py            双通道存储（FTS5 + float32） │
│  ├── retriever.py                           RRF 融合、去重与置信度拒答   │
│  ├── prompts.py / router.py / store.py      KV Cache 前缀、SSE 与按uid落库│
│  └── (M3+) graph.py / memory.py / eval.py   LangGraph、HITL 与评测引擎   │
└───────┬────────────────────┬───────────────────────┬────────────────────┘
        │                    │                       │
┌───────▼────────┐  ┌────────▼────────┐   ┌──────────▼────────────────────┐
│ study-kb.db    │  │ ai-lab.db       │   │ model-gateway :4178/v1        │
│ (公共只读 WAL) │  │ (按 uid 强隔离) │   │ 项目 ai-chat → 路由 ai-chat    │
│ kb_docs/parents│  │ study_runs      │   │ → deepseek-flash（含成本审计） │
│ kb_chunks/fts5 │  │ checkpoints(M3) │   └───────────────────────────────┘
└────────────────┘  │ memories(M4)    │
        ▲           └─────────────────┘
        │ 离线/发布后增量 python -m app.study.ingest
┌───────┴─────────────────────────────┐
│ /root/blog-src/src/content/posts/   │
│ 540+ 篇 Markdown/MDX 教材源码        │
└─────────────────────────────────────┘
```

### 必须死守的四条项目硬约定

1. **不改 Nginx 既有路由**：`location ^~ /ailab/` 已经配好 `proxy_buffering off`、`300s` 长超时和 SSO `auth_request`。前端沿用 `HashRouter`、`vite base: './'` 与相对路径 `api/study/...`（绝不写前导斜杠 `/api/study/...`，否则会打到 Java 后端吃 404）。
2. **Fail-Closed 安全与租户隔离**：所有 `/api/study/*` 接口入口强制执行 `guard(req)` + `get_c_user(req)`；任何未登录请求直接返回 `401`。到 M3 接入工具调用时，所有工具 Schema 绝不向模型暴露 `uid` 参数，一律由服务端闭包强注入。
3. **配额一致性与防失控**：每次新提问先校验知识库非空，再执行 `quota.reserve(uid)` 预占 1 次请求次数；触发低置信度确定性拒答时**不调用大模型**，0 Token 幻觉风险；后续 M3 的审批 `resume` 恢复续跑不重复扣请求次数，但多步消耗的所有 Token 均完整计入 `quota.record_tokens(...)`。
4. **不动既有业务模块**：`ai-lab` 原有的 `#/chat`、`#/agent`、`#/resume`、`#/cmdgen` 及其表结构零破坏；伴学导师代码完全内聚在后端 `app/study/` 与前端 `frontend/src/features/study/`。

---

## 3. 前后端共享契约：从 M1 一路用到 M6 零破坏

### 3.1 REST 接口清单（M1 已上线 + M3/M4 预留）

| 端点 | 方法 | 阶段 | 职责 |
| --- | --- | --- | --- |
| `api/study/status` | `GET` | M1 | 返回当前模型别名、检索模式（`bm25` / `hybrid`）、知识库文档/切片数、分类统计与预设问题 |
| `api/study/runs` | `POST` | M1 | 入参 `{ query, category, top_k }`，返回 `text/event-stream` 标准化事件流 |
| `api/study/history` | `GET` | M1 | 查询当前 `uid` 的最近 80 条伴学记录摘要（不含他人数据） |
| `api/study/history/:id` | `GET` / `DELETE` | M1 | 读取单条完整回放（含步骤、引用卡片、耗时与用量）或删除本人记录 |
| `api/study/runs/:id/resume` | `POST` | M3 | HITL 审批恢复接口（`decision`、`edited_cards`、乐观锁 `version`、`idempotency_key`） |
| `api/study/memories` | `GET` / `POST` / `DELETE` | M4 | 查看（含已覆盖历史）、手动添加或一键软遗忘学习者薄弱点/掌握状态与偏好记忆 |
| `api/study/sessions` | `GET` / `DELETE` / `POST batch-delete` | M5 | 伴学多会话列表、完整多轮回放、级联删除与批量清理（含历史单轮无损迁回） |
| `api/study/diagnostics` | `GET` | M6 | 当前账号只读 Trace 分步耗时、缓存命中与估算费用、Trajectory `pass^3` 与 5 项红蓝安全看板 |

### 3.2 统一 SSE 事件帧协议

为了让前端状态机在后续增加工具卡片、审批挂起时**无需重写流式解析层**，M1 起就定死每一帧的 `data: <JSON>\n\n` 结构：

| `type` 字段 | 阶段 | 关键载荷字段 | 前端消费职责 |
| --- | --- | --- | --- |
| `run_started` | M1 | `run_id`, `model` | 绑定当前运行句柄，进入运行态 |
| `step_status` | M1 | `stage`, `label`, `ms`, `mode`, `grounded`, `hits_count` | 按 `stage` 就地更新步骤时间线（检索 / 生成 / 工具） |
| `retrieval` | M1 | `mode`, `grounded`, `ms`, `hits`（含 `ref`/`title`/`heading_path`/`url`/`score`/`snippet`） | 渲染右侧原文证据抽屉，并确立合法角标上限 `maxRef` |
| `token` | M1 | `delta` | 流式拼接 Markdown 正文并升级合法 `[1]` 角标为交互按钮 |
| `tool_call` / `tool_result` | M3 | `call_id`, `name`, `args`, `ok`, `summary`, `ms` | 渲染只读/写工具调用过程卡片 |
| `approval_required` | M3 | `run_id`, `version`, `idempotency_key`, `action_type`, `items` | 渲染可编辑 HITL 闪卡审批卡（批准 / 修改后批准 / 驳回） |
| `done` | M1 | `id`, `run_id`, `grounded`, `retrieval_mode`, `ttft_ms`, `total_ms`, `usage` | 落盘完成，展示首字/总耗时/Token 指标并刷新历史侧栏 |
| `error` | M1 | `code`, `message`, `retryable` | 展示错误提示，保留已输出内容供重试 |

---

## 4. M0 → M6 演进路线与双系列文章导航

每个里程碑只攻克一类核心工程命题，带着可复现的自动化单测与线上实测数据收口：

| 里程碑 | 核心目标 | 验收门禁 | 配套文章 |
| --- | --- | --- | --- |
| **M0** | 环境审计、双库隔离、REST/SSE 契约定型 | 6 项生产约束核验完毕 | 本篇（`00 项目总览`） |
| **M1** | 543 篇博客父子块增量入库、双通道检索拒答、SSE 流式工作台与 UI 调优 | 5/5 单测绿、二次增量 `< 200ms`、库外拒答 `< 50ms`、线上流式与 UI 回归通过 | [后端 01](/blog/posts/study-copilot-be-01-rag-ingest-and-sse/) · [前端 01](/blog/posts/study-copilot-fe-01-workbench-and-typography/) |
| **M2** | Multi-RRF、规则/LLM 双精排、多轮改写、429 容灾与 30 题黄金评测 | 四组配置实测（`R@5` 96% / `MRR` 0.94 / 拒答率 100% / 误拒率 0%），9/9 单测绿 | [后端 02](/blog/posts/study-copilot-be-02-hybrid-rrf-and-eval/) · [前端 02](/blog/posts/study-copilot-fe-02-multiturn-and-eval-panel/) |
| **M3** | LangGraph 1.3 状态图、SQLite Checkpoint 续跑与 HITL 跨端幂等写闪卡 | 15/15 服务端真实单测绿、重启进程后可续跑、并发连点审批不双写且 0 覆盖老闪卡 | [后端 03](/blog/posts/study-copilot-be-03-langgraph-hitl-and-lww-sync/) · [前端 03](/blog/posts/study-copilot-fe-03-hitl-approval-and-local-sync/) |
| **M4** | KV Cache 稳定前缀、Observation 遮蔽、零孤儿原子块压缩与长期记忆软覆盖 | 23/23 服务端真实单测绿、OpenAI/DeepSeek `cached_tokens` 计量、软覆盖审计链与记忆抽屉上线 | [后端 04](/blog/posts/study-copilot-be-04-context-governance-and-memory/) · [前端 04](/blog/posts/study-copilot-fe-04-memory-drawer-and-cache-monitor/) |
| **M5** | 多会话线程管理、rAF 流式防抖与 Haolo Space 学习中心 `/learn` 无缝联动 | 27/27 服务端单测绿、ArchGuard 0 error、16ms 首帧反馈与 `/learn` 侧栏抽屉上线 | [后端 05](/blog/posts/study-copilot-be-05-sessions-and-chapter-bridge/) · [前端 05](/blog/posts/study-copilot-fe-05-streaming-ux-and-learn-drawer/) |
| **M6** | Trajectory `pass^3` 评测、Trace 成本诊断看板与 5 项红蓝安全护栏 | 32/32 服务端单测全绿、`Tool F1 / pass^3 100%`、5/5 红蓝对抗代码层拦截与只读诊断面板上线 | [后端 06](/blog/posts/study-copilot-be-06-eval-trace-and-guardrails/) · [前端 06](/blog/posts/study-copilot-fe-06-diagnostics-and-security-panel/) |

## M0 开工前审计验收清单

在动手写 M1 代码前，逐项打勾确认你已经锁住了全部生产约束：

- [ ] **资源红线清晰**：明确目标机器可用内存与进程数上限，确认零新增重型向量库/本地大模型容器也能稳定承载。
- [ ] **数据物理隔离**：知识库索引（`study-kb.db`）、业务记录（`ai-lab.db`）与状态图检查点（`study-checkpoints.db`）分库分文件，互不抢写锁。
- [ ] **写入安全前置**：已经审计目标业务表的覆盖写语义，明确所有写入必须走「拉取 → LWW+墓碑合并 → 审批确认 → 幂等落库」。
- [ ] **协议一次定型**：前后端签好统一的 8 类 SSE 帧结构，确保从 M1 简单流式问答演进到 M6 工具轨迹与人工审批无需重构消费层。
- [ ] **鉴权零旁路**：确认所有伴学 API 强制走同域 SSO / Fail-Closed 校验，匿名请求统一返回 `401`。
- [ ] **模型路由收口**：明确上游模型与 Embedding 均通过统一模型网关转发，不在业务代码里散落硬编码供应商 API Key。

---

## 路线导航

- 项目合集：[Haolo Space AI 伴学导师实战](/blog/study-copilot/)
- 下一篇（后端）：[后端 01 · M1 闭环：543 篇博客父子块增量入库、双通道检索拒答与 SSE 问答接口](/blog/posts/study-copilot-be-01-rag-ingest-and-sse/)
- 下一篇（前端）：[前端 01 · M1 工作台：SSE 流式状态机、来源角标引用抽屉与 UI 排版实战调优](/blog/posts/study-copilot-fe-01-workbench-and-typography/)
- 理论深化：[① AI 应用开发](/blog/ai-app-roadmap/) · [② AI Agent 前端 · 07 事件协议](/blog/posts/agent-frontend-roadmap-07-agent-event-protocol/) · [③ Agent 全栈 · 04 生产级 RAG](/blog/posts/agent-fullstack-roadmap-04-production-rag/) · [③ Agent 全栈 · 06 C 端 Agent 实践](/blog/posts/agent-fullstack-roadmap-06-c-end-agent-practice/)
