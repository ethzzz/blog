---
title: '后端 05 · M5 实战：多会话线程与历史无损迁回、章节上下文零漂移尾部注入及指代补全'
published: 2027-01-01T02:15:00+08:00
updated: 2027-01-02T21:25:00+08:00
description: '拆解 Haolo Space 伴学导师 M5 后端实战（ai-lab 提交 9c93bb3）：升级多轮 study_sessions 会话表并幂等无损迁回 M1–M4 历史单轮记录，设计严格停留在 Layer 3 尾部的学习中心章节上下文标签与指代检索补全，在保护 M4 KV Cache 静态前缀零漂移的同时打通站内未索引课时的精准答疑。'
tags: [后端, Study Copilot, 多会话, SQLite, Context Engineering, FastAPI, LangGraph]
category: 伴学Agent实战
draft: false
---

> [!TIP]
> **教材学习卡 · 伴学后端 05（M5 多会话线程与章节上下文桥接）**
> - **前置依赖**：[后端 04：KV Cache 前缀治理与长期记忆](/blog/posts/study-copilot-be-04-context-governance-and-memory/) · [并行前端 05：多会话导出与学习中心抽屉](/blog/posts/study-copilot-fe-05-streaming-ux-and-learn-drawer/)
> - **本篇产出**：`study_sessions` 多会话无损迁回、严格位于 Layer 3 尾部的 `<active_chapter>` 零漂移注入与未索引课时免误拒答机制。
> - **理论对照**：[③ 02 Prompt 与 Context 工程](/blog/posts/agent-fullstack-roadmap-02-prompt-context-engineering/) · [③ 06 C 端 Agent 实践](/blog/posts/agent-fullstack-roadmap-06-c-end-agent-practice/) · [③ 08 产品 Sense 与数据迭代](/blog/posts/agent-fullstack-roadmap-08-product-sense-and-iteration/)

走到 M4 收官时，伴学导师的内核能力（混合检索、LangGraph 工具与 HITL 写闪卡、KV Cache 治理与长期记忆软覆盖）已经很扎实了，但在“每天真实使用”的工程体验上，后端仍留着两块明显的短板：

1. **只有单轮运行记录（`study_runs`），没有真正的多轮会话（`study_sessions`）**：用户在左侧历史栏点开一条记录，只能回看那一轮问答，多轮追问的完整上下文断掉了，也没法整组导出为 Markdown 笔记或批量清理；
2. **与 Haolo Space 学习中心（`/learn`）彼此割裂**：学习者在 `/learn` 沉浸阅读一节教材遇到卡点时，切到 `/ailab/#/study` 还得重新选知识领域、手打章节标题；如果直接问「总结一下本节核心」，后端不知道他正在读哪一章，要么检索跑偏，要么对尚未入库的交互式编程语言课时直接误触发拒答。

**M5 后端要解决的就是这两个问题，同时守住一条红线**：引入学习中心当前阅读章节上下文时，**绝不能破坏 M4 辛辛苦苦建起来的 Layer 1 KV Cache 静态前缀不变性，也绝不能松动库外 OOD 拒答防线**。

---

## 1. M5 后端文件改动地图

全部能力内聚在 `ai-lab/app/study/` 内，零新增进程、零新增第三方依赖（提交 `9c93bb3`）：

| 文件（`ai-lab/`） | M5 核心升级 |
| --- | --- |
| `app/study/store.py` | 新增 `study_sessions` 表与 `study_runs.session_id` 外键列；`init_db()` 内幂等迁回 M1–M4 孤立历史单轮；新增会话列表、完整多轮回放、单删与级联批量删除 |
| `app/study/context_manager.py` | 新增 `sanitize_chapter_context()`、`format_active_chapter_block()` 与 `enrich_query_with_chapter()`，全部下沉至 Layer 3 尾部 |
| `app/study/prompts.py` | `build_rag_messages` / `build_rag_messages_with_stats` 兼容可选 `chapter_context`，支持“知识库片段 + 当前阅读章节”双源或单章节正文接地 |
| `app/study/graph.py` | `StudyAgentState` 扩展 `chapter_context`，检索前自动做指代补全，新增 `chapter` 轨迹步骤与章节正文接地判定 |
| `app/study/router.py` | 新增 4 个强鉴权 `/api/study/sessions*` 接口；`POST /api/study/runs` 自动复用/新建会话并在 SSE `run_started` / `done` 透传 `session_id` |
| `tests/study/test_m5_sessions_and_chapter_context.py` | 4 组 M5 专项单测（多轮生命周期与 `uid` 隔离、老数据幂等迁回、章节上下文前缀零漂移与指代补全、LangGraph 无 KB 命中时由章节正文接地） |

---

## 2. `study_sessions` 建模与 M1–M4 历史记录零丢失平滑迁回

上线前一个很现实的运维问题是：线上 `data/ai-lab.db` 里已经攒了一批 M1–M4 的 `study_runs` 记录，它们的 `session_id` 原本不存在。如果直接把左侧历史栏切到 `GET /api/study/sessions`，老记录就会凭空“消失”。

我们在 `store.py` 的 `init_db()` 中用**幂等热迁移 + 一次性自动回填**干净地解决了升级过渡：

```python
# 1. 无损追加 session_id 列与联合索引
_ensure_columns(conn, "study_runs", [..., ("session_id", "INTEGER NOT NULL DEFAULT 0")])
conn.execute("CREATE INDEX IF NOT EXISTS idx_study_runs_session ON study_runs(uid, session_id, id ASC)")

# 2. 幂等把早期 session_id = 0 的单轮问答包装为独立会话（重跑 init_db 不会重复建行）
orphans = conn.execute(
    "SELECT id, uid, query, category, created_at, updated_at "
    "FROM study_runs WHERE session_id = 0 ORDER BY id ASC"
).fetchall()
for r in orphans:
    title = (str(r["query"] or "").strip() or "历史伴学提问")[:60]
    cur = conn.execute(
        "INSERT INTO study_sessions (uid, title, category, chapter_context_json, created_at, updated_at) "
        "VALUES (?, ?, ?, '{}', ?, ?)",
        (str(r["uid"] or ""), title, str(r["category"] or "all")[:80], created, updated),
    )
    conn.execute("UPDATE study_runs SET session_id = ? WHERE id = ?", (int(cur.lastrowid), int(r["id"])))
```

另外有三个容易被忽略的持久层设计细节：
1. **会话元数据刻意剔除 `excerpt` 大正文**：`create_session()` 与 `touch_session()` 持久化 `chapter_context_json` 时，只保留 `module_code / module_title / stage_name / chapter_title / article_url` 几个轻量坐标字段，绝不把几千字章节摘录反复存进会话表导致 SQLite 膨胀；
2. **单条 SQL 聚合轮次与挂起审批徽标**：`list_sessions(uid)` 用 `LEFT JOIN study_runs` 一次算出每条会话的 `turns_count` 与 `has_pending_approval`，这样侧栏既能显示轮数，又能继续给含未处理 HITL 审批单的会话亮出 `⏸` 标识；
3. **跨 `uid` 严防越权**：`get_session_with_runs`、`delete_session` 与 `batch_delete_sessions` 全部把 `uid = ?` 写进 `WHERE` 条件，且单次批量删除上限封顶 `100` 条，并级联清理名下 `study_runs`。

---

## 3. 章节上下文零漂移尾部注入与指代检索补全

学习中心 `/learn` 阅读器打开右侧伴学抽屉，或者用户通过深链跳进 `/ailab/#/study` 时，请求体会附带可选的 `chapter_context` 对象。为了同时守住 **KV Cache 命中率、检索准确率与安全边界**，后端在 `context_manager.py` 里做了三道处理：

### 第 1 道：严格边界清洗 + Layer 3 尾部标签（0 污染 System Prompt）

`sanitize_chapter_context()` 对每个字段做硬长度截断（`chapter_title <= 160`、`excerpt <= 2400`），`format_active_chapter_block()` 转义属性双引号后输出 `<active_chapter ...>...</active_chapter>` 块，并与 `<runtime_context>`、`<learner_memory>` 一并放进最后一条 `user` 消息里。

我们在单测 `test_chapter_context_preserves_kv_prefix_and_enriches_deictic_queries` 中直接对比了「不带章节上下文」与「携带 2,400 字章节摘录」两种装配结果：**`messages[0]["content"]` 逐字节相等，`stats.prefix_hash` 100% 相同**。

### 第 2 道：中文阅读指代自动补全检索词（`enrich_query_with_chapter`）

阅读器里最高频的提问往往非常短且带强指代，比如「通俗讲透本节核心」「总结一下这一章」「围绕这里出 3 道题」。如果原样丢给 BM25/FTS5，关键词几乎全是停用词。

`enrich_query_with_chapter(query, chapter_ctx)` 仅在满足以下条件时把章节标题拼到检索查询前端：
- 非库外生活闲聊（先过 `is_non_tech_ood(query)`，避免把「今天上海天气怎么样」拼上章节标题而破坏 OOD 拒答！）；
- 问句本身未包含章节名，且属于短问句（`<= 36` 字）或命中指代正则（`本节|这一节|本章|当前章节|总结一下|讲透|出题|速查卡`）；
- 若用户已经打了很长且自洽的跨主题技术问句，则保持原句不强行污染。

### 第 3 道：未索引课时的“章节正文直接接地”

Haolo Space 学习中心除了同步 574 篇博客路线，还包含不少**交互式编程语言课程**（如 Rust / Go / TS 沙箱课时），这些课时正文存放在学习中心数据库而非博客目录 `study-kb.db` 中。

当请求携带了非空 `chapter_context["excerpt"]` 且通过了 OOD 护栏检查时，无论 `study-kb.db` 是否召回高分博客切片，后端都会把 `grounded` 置为 `True`：
- 若知识库也命中了相关博客文章，模型同时参考 `<active_chapter>` 与 `[1][2]` 博客父块做拓展讲解；
- 若知识库未直接命中，提示词明确指示「严格基于上方 `<active_chapter>` 中的当前阅读章节原文作答」，既杜绝编造，又彻底消灭阅读站内课程时的误拒答。

---

## 4. 新增 REST 接口与 SSE 会话回传

在 `app/study/router.py` 中新增 4 个强鉴权会话端点（全部经过 `guard(req)` + `get_c_user(req)`，匿名返回 `401`）：

| 接口 | 方法 | 职责 |
| --- | --- | --- |
| `/api/study/sessions` | `GET` | 返回当前 `uid` 最近 80 个伴学会话（含 `turns_count`、`has_pending_approval`、`chapter_context`） |
| `/api/study/sessions/{session_id}` | `GET` | 按时间升序返回该会话全部多轮 `runs`（含步骤、引用、工具、测验卡、缓存与上下文指标） |
| `/api/study/sessions/{session_id}` | `DELETE` | 级联删除单个会话及其名下全部问答轮次 |
| `/api/study/sessions/batch-delete` | `POST` | 批量级联删除选中的最多 100 个会话 |

同时保留了原有的 `/api/study/history*` 路由确保零向后破坏。每次调用 `POST /api/study/runs` 时，服务端先校验传入的 `session_id` 归属（有效则复用并刷新 `updated_at`，否则以 `📖 章节名` 或首句提问自动创建新会话），并在 SSE 首帧 `run_started` 与尾帧 `done` 同步回传 `session_id`——无论是独立工作台还是 `/learn` 侧栏抽屉发起的多轮对话，都会自动沉淀在同一个会话时间线里。

---

## 5. 服务端 27/27 全量单测与线上健康验收

部署 `ai-lab` 提交 `9c93bb3` 后，在生产服务器 `.venv` 执行全量单测与探活：

```bash
cd /root/ai-lab && .venv/bin/python -m unittest discover -s tests/study -v
# Ran 27 tests in 3.916s — OK（0 skipped, 0 failed）
```

- **全量回归（27/27 全绿）**：M1 5 项 + M2 4 项 + M3 6 项 + M4 8 项 + **M5 4 项**（含真实 LangGraph 在无 KB 命中时依靠 `<active_chapter>` 正常接地、触发 `chapter` 步骤且不污染 `_AGENT_SYSTEM_PROMPT` 的端到端断言）；
- **生产库平滑迁移与探活**：`/root/ai-lab/data/ai-lab.db` 自动建出 `study_sessions` 表并回填历史记录；`http://127.0.0.1:8002/` → `200`，匿名 `GET /api/study/sessions` → `401 Unauthorized`，`pm2 logs ai-lab` 启动零报错。

### 典型排错反例提醒

- **反例 · 把当前章节拼进 `SYSTEM_PROMPT`**：如果为了图省事把 `<active_chapter>` 正文插在系统提示词里，用户每翻一节教材就会彻底击穿 M4 建立的 KV Cache 前缀，输入成本翻倍；正确做法是严格限定在 Layer 3 用户消息尾部并做好长度截断。

### M5 后端过关验收清单

- [ ] **历史单轮无损迁回**：服务启动自动建出 `study_sessions` 表，且把 M1–M4 旧 `study_runs` 幂等归组，重复重启不产生重复会话。
- [ ] **前缀零漂移守恒**：携带 `<active_chapter>` 提问时，`_AGENT_SYSTEM_PROMPT` 与静态前缀哈希保持 100% 不变。
- [ ] **章节指代补全**：在学习中心直接问「总结一下本节核心」，检索器自动补全章节标题与知识点，不出现漂移检索。
- [ ] **未索引课时免误拒**：对尚未入库的交互式课时携带正文提问时，凭借 `<active_chapter>` 正常触发 `chapter` 接地步骤而非误拒。
- [ ] **接口 Fail-Closed**：匿名调用 `GET /api/study/sessions` 或删除他人会话返回 `401` / `404`。
- [ ] **单测回归全绿**：M1–M5 共 27 项服务端单测全部通过。

---

## 路线导航

- 上一篇（后端）：[后端 04 · M4 实战：KV Cache 稳定前缀治理、Observation 遮蔽、零孤儿原子块压缩与学习者长期记忆软覆盖](/blog/posts/study-copilot-be-04-context-governance-and-memory/)
- 下一篇（后端）：[后端 06 · M6 收官实战：Trajectory pass^3 轨迹评测、Trace 成本引擎、5 项红蓝安全护栏与 M0–M6 全链路复盘](/blog/posts/study-copilot-be-06-eval-trace-and-guardrails/)
- 并行前端篇：[前端 05 · M5 工作台与跨站联动：多会话侧栏导出、rAF 流式防抖与学习中心阅读器 AI 伴学抽屉](/blog/posts/study-copilot-fe-05-streaming-ux-and-learn-drawer/)
- 项目总览：[00 · 项目总览：Haolo Space AI 伴学导师实战](/blog/posts/study-copilot-00-overview/)
- 项目合集：[Haolo Space AI 伴学导师实战](/blog/study-copilot/)
- 理论深化：[③ 02 Prompt 与 Context 工程](/blog/posts/agent-fullstack-roadmap-02-prompt-context-engineering/) · [③ 06 C 端 Agent 实践](/blog/posts/agent-fullstack-roadmap-06-c-end-agent-practice/)
