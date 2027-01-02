---
title: '后端 01 · M1 闭环：543 篇博客父子块增量入库、双通道检索拒答与 SSE 问答接口'
published: 2026-12-29T15:35:00+08:00
updated: 2027-01-02T21:25:00+08:00
description: '拆解 Haolo Space 伴学导师 M1 后端真实落地代码：用零外部依赖 Python 实现 MDX 原子切分（护住代码块与表格）、CJK Bigram + 英文标识符分词、双 SQLite 增量同步（110ms）、RRF 双通道检索与 37ms 低置信度确定性拒答。'
tags: [后端, Study Copilot, FastAPI, SQLite, FTS5, RAG, SSE]
category: 伴学Agent实战
draft: false
---

> [!TIP]
> **教材学习卡 · 伴学后端 01（M1 最小 RAG 闭环）**
> - **前置依赖**：[00 项目总览与 M0 契约](/blog/posts/study-copilot-00-overview/) · [并行前端 01：流式工作台与排版调优](/blog/posts/study-copilot-fe-01-workbench-and-typography/)
> - **本篇产出**：零重型中间件完成 MDX 原子父子块入库、FTS5/向量 RRF 双通道检索、37ms 库外确定性拒答与 Fail-Closed SSE 问答接口。
> - **理论对照**：[① 04 流式 SSE](/blog/posts/ai-app-roadmap-04-streaming-sse/) · [① 06 Embedding 与 RAG](/blog/posts/ai-app-roadmap-06-embeddings-and-rag/) · [③ 04 生产级 RAG](/blog/posts/agent-fullstack-roadmap-04-production-rag/)

做 RAG 后端最容易走进两个极端：要么用 `text.split("\n\n")` 按 500 字硬切一通，结果把 Java 代码块和对比表格拦腰劈成两半，模型读到半截代码只能胡说八道；要么一上来就上三套中间件（向量库 + Elasticsearch + Reranker 容器），结果 2.2 GiB 内存的小机器还没来得及跑第一条问答就 OOM 重启了。

这一篇完整拆解已经部署在 `ai-lab`（`app/study/`）的 **M1 后端闭环**：零新增常驻进程、零重型本地模型依赖，却完整落了 **Small-to-Big 父子块切分、SHA-256 秒级增量同步、中英混合技术分词、BM25 + 向量 RRF 双通道检索、低置信度确定性拒答、KV Cache 稳定前缀** 与 **按 `uid` 强隔离的 Fail-Closed SSE 路由**。

---

## 1. 后端模块地图（`ai-lab/app/study/`）

整个伴学后端按「离线入库链路」与「在线问答链路」清晰分层，每个文件单一职责，全部可在无外部服务的条件下跑通标准库 `unittest`：

| 文件（`app/study/`） | 职责 | 关键设计点 |
| --- | --- | --- |
| `tokenizer.py` | 中英混合技术分词、锚点生成、FTS 安全转义 | CJK Bigram + 英文标识符/子词保留；双引号包裹防御 FTS5 注入 |
| `parser.py` | MD/MDX 结构化解析与父子块切分 | 跳草稿、剥离 `import/export`、围栏代码与表格原子不腰斩 |
| `kb_store.py` | 公共知识库存储层（`data/study-kb.db`） | SQLite WAL 模式、FTS5 权重 `(3.0, 2.0, 1.0)`、`float32` 向量 BLOB |
| `embeddings.py` | OpenAI 兼容 `/v1/embeddings` 适配器 | 未配 `STUDY_EMBED_MODEL` 自动降级；在线失败自动退回 BM25 |
| `ingest.py` | 离线/增量入库 CLI（`python -m app.study.ingest`） | 原文 SHA-256 短路跳过未变更文件，二次全量扫 543 篇仅 `~110ms` |
| `retriever.py` | 双通道检索、RRF 融合与置信度判别 | Small-to-Big 子召回父返回、单篇上限 2 席、覆盖率加权与拒答门限 |
| `prompts.py` | 静态 System + 带编号父块上下文装配 | Layer 1 零变量保 KV Cache，上下文预算 `7200` 字符保护 |
| `store.py` | 用户运行历史持久化（`data/ai-lab.db`） | 按 `uid` 强隔离读写删，与 `study-kb.db` 物理分离 |
| `router.py` | FastAPI `/api/study/*` 路由与 SSE 推流 | `guard(req)` + `quota.reserve` + 确定性拒答短路 + `X-Accel-Buffering: no` |

---

## 2. 结构化解析与父子块切分（`parser.py`）

博客文章是 `.md` / `.mdx` 源码，里面混杂了 YAML frontmatter、`import` 语句、GitHub Alert 标记、多行围栏代码块和 Markdown 表格。解析器分四步把每篇文章转成高质量父子块：

1. **前置过滤**：解析 frontmatter，遇到 `draft: true` 直接跳过（若库里曾有旧记录，同步删除），彻底杜绝未发布草稿泄露；
2. **章节树抽取（`_extract_sections`）**：用围栏状态机跳过代码块里的 `#` 注释，只把正文 `H1`–`H3` 压栈拼成 `heading_path`（如 `一、核心原理 > 2. Pinning 排查`），并用 `slugify_heading` 生成与 Astro `rehype-slug` 一致的页面锚点，让前端能一键跳到原文小节；
3. **原子单元识别（`_split_into_atomic_units`）**：把围栏代码块（含引用块内嵌围栏）和连续表格行标记为 `is_atomic=True`；剥离 MDX `import/export` 和纯分隔线 `---`，去掉 `> [!NOTE]` 标头行但保留下方实质内容；
4. **Small-to-Big 父子块打包（`_pack_units`）**：先按 `parent_max_chars=1350` 聚合完整父块，再把每个父块拆成 `child_max_chars=480`、`child_overlap_chars=64` 的检索子块——**遇到 `is_atomic=True` 的代码块或表格，哪怕单块略超预算也绝不从中间切断**。最后为每个子块拼上上下文定位头：

```python
contextual_text = f"《{title}》 [{category}] > {heading_path}\n{c_text}"
seg_text = tokenize_for_index(contextual_text)
```

这样做的直接收益非常直观：子块短小精悍，匹配精确；一旦子块被召回，真正喂给 LLM 的是包含完整代码与前提假设的**父块正文**，避免断章取义。

---

## 3. 零依赖中文技术分词与 FTS5 安全查询（`tokenizer.py`）

为什么我们没有引入动辄几十 MB 词典的通用中文分词库？因为在技术博客场景下，通用新闻词典往往不认识「虚拟线程」「双亲委派」「半包粘包」「防超卖」「幂等表」，反而会把核心术语切碎，还会增加进程冷启动时间和常驻内存。

`tokenizer.py` 采用 **CJK Bigram + 完整英文技术标识符（含连字符/下划线子词）** 的零依赖方案：

- 英文技术词、版本号与报错码（如 `spring-boot`、`err_50412`、`java21`）既保留完整原词，又拆出长度 `>= 2` 的子词（`spring`、`boot`、`err`、`50412`），兼顾精确报错码匹配与局部匹配；
- 中文连续片段生成相邻 2-gram（`虚拟线程` → `虚拟 拟线 线程`），长度 `<= 4` 的短词额外补单字提升容错；
- 检索侧用 `extract_query_terms` 剥离「什么 / 怎么 / 为什么 / 区别」等高频疑问虚词，再用 `build_fts_query` 对每个词项做**双引号包裹与内部引号转义**：

```python
def build_fts_query(query: str) -> str:
    terms = extract_query_terms(query)
    if not terms:
        return ""
    quoted = ['"' + t.replace('"', '""') + '"' for t in terms]
    return " OR ".join(quoted)
```

> [!WARNING]
> **踩坑提醒：绝不能把用户原始问题直接拼进 `MATCH ?`！**
> 开发者提问经常包含 `-Djdk.tracePinnedThreads=short`、`foo:bar`、`NOT`、`*` 等字符。在 SQLite FTS5 语法里，`-` 会被当成 `NOT` 取反、`:` 会被当成列限定符，未转义直接抛 `sqlite3.OperationalError: no such column`。逐词双引号包裹后，任何特殊符号都能安全当字面量查询。

---

## 4. 双 SQLite 隔离与 110ms 增量同步（`kb_store.py` + `ingest.py`）

共享知识库独立落在 `data/study-kb.db` 并开启 `PRAGMA journal_mode=WAL`，核心四张表各司其职：

- `kb_docs`：文章元信息与 `content_hash`（SHA-256）；
- `kb_parents`：父块原文，检索命中后 `JOIN` 回完整上下文；
- `kb_chunks`：子块文本、上下文定位文本与可选归一化 `float32` 向量 BLOB（1024 维仅 4 KB，1.2 万块不到 50 MB）；
- `kb_chunks_fts`：FTS5 虚拟表，拆分为 `title_seg`、`heading_seg`、`body_seg` 三列，配合 `bm25(kb_chunks_fts, 3.0, 2.0, 1.0)` 让标题与小节命中的权重显著高于正文偶现。

### SHA-256 短路优化：把增量同步从 6.7s 压到 110ms

最初实现增量同步时，我们习惯性地先调用 `parse_blog_markdown` 解析文件、再比对 `doc.content_hash`。543 篇文档哪怕一篇没改，空跑一遍解析与分词也要耗时 ~6.7 秒。

后来把哈希校验提前到解析之前——**读文件原文后先算 SHA-256，与 `kb_docs` 里的旧哈希一致就直接 `continue` 短路**：

```python
raw = path.read_text(encoding="utf-8", errors="replace")
content_hash = hashlib.sha256(raw.encode("utf-8")).hexdigest()
prev_hash = existing_hashes.get(slug)
if not full and prev_hash is not None and prev_hash == content_hash:
    active_slugs.add(slug)
    skipped += 1
    continue
```

在生产服务器上对真实 543 篇博客实测：
- **首次全量建库**：`docs=543`、`parents=7826`、`chunks=12258`，0 报错；
- **无变更二次增量同步**：`added=0 updated=0 skipped=543 elapsed=110ms`；
- **重排 Agent 路线改动 11 篇后增量同步**：`updated=11 skipped=532 elapsed=4320ms errors=0`。

---

## 5. 双通道检索、去重与确定性拒答（`retriever.py`）

在线检索入口 `retrieve_async` 会自动检查 `EmbeddingClient.is_enabled()` 且库中已存在向量：条件满足时并行召回 Dense 向量 Top 24 与 BM25 Top 24，再经 **RRF（Reciprocal Rank Fusion，`k=60`）** 无量纲融合；未开启向量时零报错自动走纯 BM25 通道。

为了压制纯词法检索容易「命中单个高频字就排第一」的毛病，`retrieve_sync` 做了三层质量护栏：

1. **查询词覆盖率二次加权**：计算高信息量查询词在候选切片（标题 + 章节 + 正文）中的覆盖率 `_cov`，按 `bm25 * (0.45 + 0.85 * cov)` 重排，优先把同时命中「虚拟线程 + Pinning + synchronized」的切片顶到前面；
2. **父块去重 + 单篇席位封顶**：同一个 `parent_id` 只留一次，且单篇文章最多占 `max_per_doc=2` 个席位，防止一篇长文霸占全部 Top 5 证据；
3. **双门限置信度判别（`grounded`）**：BM25 模式下必须同时满足 `top_bm25 >= 1.6` 且 `best_coverage >= 0.28`（混合模式下额外允许 `top_vec >= 0.48` 放行）。

当 `ret.grounded` 为 `False` 时，`router.py` **根本不请求上游大模型**，直接在服务端流式吐出结构化拒答提示并给出改写建议：
- 提问「今天上海实时气温多少度？明天会下雨吗？」：线上实测 **`37ms`** 完成响应，消耗 **`0 Token`**，彻底根治 RAG 常见的「明明没查到资料，模型还拿常识硬编并顺手贴个假 `[1]`」问题。

---

## 6. KV Cache 稳定前缀、SSE 路由与模型网关联动

在 `prompts.py` 中，我们严格执行 [Agent 全栈开发路线 · 02 上下文工程](/blog/posts/agent-fullstack-roadmap-02-prompt-context-engineering/) 的前缀缓存纪律：
- `STUDY_SYSTEM_PROMPT` 完全静态，绝不塞入当前日期、用户名或检索片段，最大化上游 Prompt Caching 命中率；
- 所有父块证据用 `<knowledge_context>` 定界并带上 `[1]`、`[2]` 编号及原文锚点链接，总长度受 `max_context_chars=7200` 硬预算约束，放到最新 `user` 消息中。

在 `router.py` 中，`/api/study/runs` 串起了完整的生产级请求生命周期：
1. `guard(req)` + `get_c_user(req)` Fail-Closed 鉴权（未登录直接 `401`）；
2. 先检查 `kb_stats["docs_count"] > 0`，防止空库白扣用户配额；再 `quota.reserve(uid)` 预占额度；
3. 按约定依次推送 `run_started` → `step_status(retrieve)` → `retrieval` → `step_status(generate)` → 连续 `token` → `done` → `data: [DONE]`，响应头显式加 `X-Accel-Buffering: no` 防止 Nginx 攒包；
4. 上游调用统一走 `ai-lab` 的 `get_model_provider()`，指向 `model-gateway`（项目密钥 `ai-chat` → 路由 `ai-chat` → 当前绑定上游 `deepseek-flash`），单次问答的首字延迟（TTFT）、总耗时与 Token 用量在 `finally` 块里回写 `quota.record_tokens` 并按 `uid` 持久化进 `ai-lab.db` 的 `study_runs` 表。

---

## 7. 自动化单测与线上实测验收

M1 的回归门禁放在 `tests/study/test_m1_rag.py`，纯 Python 标准库 `unittest` 编写，零第三方依赖即可在本地 Windows 与线上 Linux 跑通：

```bash
python -m unittest tests/study/test_m1_rag.py -v
```

5 组核心测试全部通过：
1. `test_tokenizer_and_fts_safety`：中英混合分词、特殊操作符转义防 FTS 注入、标题锚点生成；
2. `test_parser_preserves_atomic_code_and_tables_and_skips_draft`：验证代码块与表格 0 腰斩、`import` 剥离、上下文头注入与 `draft: true` 跳过；
3. `test_incremental_ingest_retrieval_and_refusal`：首次建库 → 二次 0 更新跳过 → 修改单篇精准更新 → 分类过滤检索 → 草稿不可见 → 库外拒答 → 删除文件自动清理；
4. `test_vector_hybrid_rrf_path`：正交模拟向量验证 `Vector + BM25 + RRF` 混合通道；
5. `test_prompt_static_prefix_and_user_run_isolation`：验证静态 System 前缀与跨用户 `uid` 读写删隔离。

### 线上生产实测摘要（`https://haolo.cloud/ailab/`）

- **门禁回归**：匿名请求 `/api/study/status` 与 `/api/study/runs` 均被 Fail-Closed 拦截返回 `401`；
- **库外拒答**：提问「今天上海实时气温多少度」→ `grounded=false`，耗时 `37ms`，0 Token 消耗；
- **库内流式问答**：提问「Java 21 虚拟线程为什么会发生 Pinning？」→ 精准命中 Java 路线第 25 章原文章节，首字 `~1.2s`，总计 `~4.6s`，返回带 `[1]`、`[2]` 真实角标的完整排查与规避方案。

### M1 后端过关验收清单

- [ ] **原子切分零截断**：运行入库脚本后抽检含长代码块与 Markdown 表格的文章，确认没有任何围栏代码块被拦腰切断。
- [ ] **秒级增量入库**：连续执行两次 `python -m app.study.ingest`，第二次未改文件时全量 `skipped`，耗时 `< 200ms`。
- [ ] **库外确定性拒答**：提问实时天气/股票等库外问题，不发起上游大模型调用（0 Token 消耗），`< 50ms` 返回 `grounded=false`。
- [ ] **角标严格接地**：针对库内技术问题返回 `[1]`、`[2]` 角标，且所有角标序号与 `sources` 数组长度严格匹配。
- [ ] **租户与鉴权隔离**：匿名请求 `/api/study/status` 与 `/api/study/runs` 返回 `401`；用户 A 无法读取或删除用户 B 的历史运行记录。
- [ ] **单测回归全绿**：M1 5 项服务端单测全部通过。

---

## 路线导航

- 上一篇：[00 · 项目总览：Haolo Space AI 伴学导师实战](/blog/posts/study-copilot-00-overview/)
- 下一篇（后端）：[后端 02 · M2 实战：多轮改写、Multi-RRF 精排、30 题黄金评测与 429 容灾](/blog/posts/study-copilot-be-02-hybrid-rrf-and-eval/)
- 并行前端篇：[前端 01 · M1 工作台：SSE 流式状态机、来源角标引用抽屉与 UI 排版实战调优](/blog/posts/study-copilot-fe-01-workbench-and-typography/)
- 项目合集：[Haolo Space AI 伴学导师实战](/blog/study-copilot/)
- 理论深化：[① 06 Embedding 与 RAG](/blog/posts/ai-app-roadmap-06-embeddings-and-rag/) · [③ 04 生产级 RAG](/blog/posts/agent-fullstack-roadmap-04-production-rag/) · [上游网关底座：模型网关实战](/blog/model-gateway/)
