---
title: '后端 04 · M4 实战：KV Cache 稳定前缀治理、Observation 遮蔽、零孤儿原子块压缩与学习者长期记忆软覆盖'
published: 2027-01-01T00:40:00+08:00
updated: 2027-01-02T21:25:00+08:00
description: '拆解 Haolo Space 伴学导师 M4 后端实战（ai-lab 提交 85895f7 → de5144c）：从 KV Cache 稳定前缀指纹与 OpenAI/DeepSeek 双协议 cached_tokens 计量入手，落地 Observation 遮蔽、70% 预算原子块结构化压缩与零孤儿 tool 协议防线，并构建基于 SQLite 软覆盖审计链的异步学习者长期记忆引擎。'
tags: [后端, Study Copilot, Context Engineering, KV Cache, 长期记忆, FastAPI, SQLite]
category: 伴学Agent实战
draft: false
---

> [!TIP]
> **教材学习卡 · 伴学后端 04（M4 上下文工程与长期记忆）**
> - **前置依赖**：[后端 03：LangGraph 1.3 与 HITL 审批](/blog/posts/study-copilot-be-03-langgraph-hitl-and-lww-sync/) · [并行前端 04：长期记忆抽屉与缓存监控条](/blog/posts/study-copilot-fe-04-memory-drawer-and-cache-monitor/)
> - **本篇产出**：KV Cache 静态前缀零漂移指纹、Observation 遮蔽、70% 预算零孤儿原子块压缩与 SQLite 软覆盖长期记忆审计链。
> - **理论对照**：[③ 01 LLM 底层原理与 KV Cache](/blog/posts/agent-fullstack-roadmap-01-llm-fundamentals/) · [③ 02 Prompt 与 Context 工程](/blog/posts/agent-fullstack-roadmap-02-prompt-context-engineering/) · [③ 13 记忆系统与个性化](/blog/posts/agent-fullstack-roadmap-13-memory-personalization-and-graph-rag/)

M3 上线后，伴学导师已经具备「查博客 + 查学习进度 + 出随堂测验 + 审批后无损写速查卡」的完整 Agent 工具闭环。但只要把这样一个多步工具型 Agent 真正放到线上连续跑上几天，三个在 Demo 阶段几乎看不见的生产级问题就会立刻冒头：

1. **KV Cache 命中率归零、Token 成本失控**：不少开发者习惯往 `SYSTEM_PROMPT` 里塞 `今天是 2027-01-01` 或「当前用户的历史薄弱点」，或者每次拼装 `tools` 列表顺序飘忽不定——只要第 1 个字符前缀发生哪怕 1 个字节的漂移，上游网关与大模型的 **Prompt Caching（KV Cache）就会全量失效**，每轮都要重新按全价重算几千输入 Token；
2. **多步工具循环的“上下文肥胖”与“误切孤儿 400”**：一次多轮查进度 + 多次检索下来，早期的 `role="tool"` JSON 返回动辄几千字；可如果图省事直接按 `messages[-8:]` 滑动窗口硬切，一旦把前面的 `assistant(tool_calls)` 切掉了却留下后面的 `role="tool"`，上游模型接口会直接砸回 **HTTP 400**（`tool message must follow an assistant message with tool_calls`）；
3. **金鱼记忆与“自相矛盾的画像”**：用户上周刚说过「我对 AQS 队列还不熟，喜欢先看对比表」，下周新开会话又得重头交代；而如果简单把每轮抽取的记忆往表里 `INSERT`，当用户后来攻克了 AQS，提示词里就会同时出现「不熟 AQS」和「已掌握 AQS」两条打架的记忆，直接把模型说糊涂。

**M4 的全部工程动作，就是正面解决这三件事**：用**上下文工程（Context Engineering）**把成本与稳定性锁死在预算线以内，再用**软覆盖审计链的长期记忆引擎**让伴学导师真正跨会话“越陪越懂你”。

---

## 1. M4 后端文件地图与架构定位

在不新增进程、零新增 Python 第三方依赖的前提下（纯标准库 + 既有 FastAPI / OpenAI SDK / LangGraph），M4 在 `ai-lab` 中完成了以下增量落地（提交 `85895f7`、`de5144c`）：

| 文件（`ai-lab/`） | M4 核心职责 |
| --- | --- |
| `app/llm/gateway.py` | 新增 `_extract_cached_tokens()`，兼容 OpenAI 与 DeepSeek 双缓存字段并写入 `usage["cached_tokens"]` |
| `app/study/context_manager.py` | **M4 上下文治理引擎**：规范化工具排序、Layer 1 前缀指纹、`Observation` 遮蔽、70% 预算原子块压缩与零孤儿 `tool` 断言 |
| `app/study/memory_engine.py` | **M4 长期记忆引擎**：前置信号过滤、相关性+偏好召回、后台零阻塞 `asyncio.Task` 抽取与 `ADD/UPDATE/DELETE/NOOP` 自动软覆盖合并 |
| `app/study/store.py` | `data/ai-lab.db` 新增 `study_memories` 表（带 `superseded_at/superseded_by`），`study_runs` 无损热迁移 `cached_tokens` 与 `context_stats_json` |
| `app/study/prompts.py` | 保持 `STUDY_SYSTEM_PROMPT` 100% 静态，动态日期与长期记忆下沉最新 `user` 尾部；新增 `build_rag_messages_with_stats()` 保持旧接口向后兼容 |
| `app/study/graph.py` | `CANONICAL_TOOL_SCHEMAS` 确定性排序、节点内挂载记忆与治理上下文、`_merge_usage()` 累加 `cached_tokens` |
| `app/study/router.py` | 新增 `GET / POST / DELETE /api/study/memories`（严守 `uid` 隔离），双路流式回答完成后触发后台记忆抽取并透传缓存与上下文统计 |
| `tests/study/test_m4_context_memory.py` | 8 组 M4 专项单测（前缀指纹稳定、遮蔽降 Token、70% 压缩零孤儿、软覆盖冲突与 `uid` 隔离、异步抽取、双协议缓存解析、LangGraph 集成） |

---

## 2. KV Cache 稳定前缀治理与双协议 `cached_tokens` 计量

### 2.1 Layer 1 静态前缀与“动态尾部下沉”铁律

Prompt Caching 的底层原理是**按字节前缀做精确匹配**：只要请求开头的 `system` 消息和 `tools` 定义在不同轮次、不同用户之间保持逐字节一致，推理引擎就能直接复用预计算好的 KV 张量，把首字延迟与输入成本大幅压低。

我们在 `context_manager.py` 里把这条纪律写成了可执行、可校验的代码契约：

```python
def canonical_tool_schemas(tools: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    """按工具名确定性排序，避免字典/注册顺序漂移破坏 KV Cache 字节前缀。"""
    if not tools:
        return []
    return sorted(
        copy.deepcopy(tools),
        key=lambda t: str(((t.get("function") or {}).get("name") or "")),
    )

def compute_prefix_hash(system_prompt: str, tools: list[dict[str, Any]] | None = None) -> str:
    payload = {"system": system_prompt, "tools": canonical_tool_schemas(tools)}
    raw = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]
```

消息装配严格分层：

```text
Layer 1（100% 静态不可变，最大化命中 KV Cache）
  ├── system: STUDY_SYSTEM_PROMPT / _AGENT_SYSTEM_PROMPT（零日期、零用户变量）
  └── tools:  CANONICAL_TOOL_SCHEMAS（按函数名确定性排序）
Layer 2（多轮历史与原子工具块，受 Observation 遮蔽与 70% 预算治理）
  └── user / assistant / [assistant(tool_calls) + role="tool"] ...
Layer 3（全部动态信息统一下沉到最后一条 user 消息尾部）
  ├── <runtime_context date="2027-01-01" route_scope="Java学习路线" />
  ├── <learner_memory> ...（本次召回的活跃薄弱点/已掌握/偏好/目标）... </learner_memory>
  ├── <knowledge_context> ...（精排父块原文片段）... </knowledge_context>
  └── 用户问题：{query}
```

哪怕今天日期变了、切换了知识领域、换了不同用户的长期记忆画像，甚至把 `TOOL_SCHEMAS` 注册顺序整体翻转，计算出来的 `prefix_hash` 都 **100% 一致**。

### 2.2 兼容 OpenAI 与 DeepSeek 的 `cached_tokens` 采集

我们的上游 `model-gateway` 同时路由了 DeepSeek 与 OpenAI 兼容供应商，两家在返回 Prompt Cache 命中数时的字段名并不相同：
- OpenAI 标准格式：`usage.prompt_tokens_details.cached_tokens`；
- DeepSeek 扩展格式：`usage.prompt_cache_hit_tokens`（在 Pydantic v2 的 OpenAI SDK 对象里往往落在 `usage.model_extra` 中）。

在 `app/llm/gateway.py` 中，`_extract_cached_tokens()` 统一收敛了这两套字段，并在 `graph.py` 的 `_merge_usage()` 中做多步累加，最终既落库 `study_runs.cached_tokens`，又通过 SSE `done` 帧实时推送到前端展示：

```python
def _extract_cached_tokens(usage: CompletionUsage) -> int:
    details = getattr(usage, "prompt_tokens_details", None)
    if details is not None:
        val = getattr(details, "cached_tokens", None)
        if val is None and isinstance(details, dict):
            val = details.get("cached_tokens")
        if val:
            return int(val)
    extra = getattr(usage, "model_extra", None)
    if isinstance(extra, dict):
        hit = extra.get("prompt_cache_hit_tokens") or extra.get("cached_tokens")
        if hit:
            return int(hit)
    direct = getattr(usage, "prompt_cache_hit_tokens", None)
    return int(direct) if direct else 0
```

---

## 3. Observation 遮蔽 + 70% 预算原子块压缩 + 零孤儿 `tool` 防线

在 LangGraph 每次进入 `_node_agent_reason` 调用主模型之前，消息列表都会先过一道 `prepare_agent_messages()` 治理闸门（预算默认 `DEFAULT_CONTEXT_BUDGET_TOKENS = 12_000`，压缩触发线 `70%` 即 `8,400 tok`）。整个管线按三步串联：

### 第 1 步：原子逻辑块分组 + 孤儿清理（`_group_atomic_blocks`）

把 `system` 之后的全部消息切分成**不可拆分的原子块**：
- 普通 `user` 或纯文本 `assistant` 各自成块；
- 携带 `tool_calls` 的 `assistant` 消息 + 紧随其后与其 `tool_call_id` 精确匹配的所有 `role="tool"` 消息，打包为**同一个原子块**；
- 任何没有前置声明对应的孤儿 `role="tool"` 会被直接剥离计数（`orphan_tools_removed`），没有任何回复的悬空 `assistant(tool_calls)` 会安全降级或清除，彻底断绝 HTTP 400 隐患。

### 第 2 步：Observation 遮蔽（Observation Masking）

多步 Agent 调完两三轮工具后，历史工具返回的原始 JSON 往往占掉 60% 以上的输入 Token，但模型在上一轮其实已经把结论消化进推理链里了。

我们默认保留**最近 1 组**工具返回全文（`keep_recent_tool_groups = 1`），对更早期长度超过 `320` 字符的 `role="tool"` 负载，原位替换成高密度结构化摘要——**保留 `tool_call_id` 与协议完整，却把 2,000 字 JSON 压成 70 字**：

```text
[Observation 已按上下文预算遮蔽（原长 1984 字）：search_blog_kb · ok · 命中 6 条 · 来源：Java 并发章节 0 / Java 并发章节 1 / Java 并发章节 2；关键结论已消化，如需原文可重新精准检索]
```

### 第 3 步：70% 预算整块折叠与终态不变量断言

若完成 Observation 遮蔽后总估算 Token 仍高于 `budget_tokens * 0.70`（同时至少保留最新 2 个原子块防止丢掉用户最新问题），就从最老的原子块开始**整块弹出**，由确定性摘要器 `_summarize_dropped_blocks()` 折叠为紧凑的 `<conversation_summary>` 块置于历史前端。

返回前的最后一行，强制调用 `assert_no_orphan_tools(final_messages)` 做协议不变量检查：只要存在任何未闭合的 `tool_calls` 或孤儿 `tool`，在发往网关之前就会被直接拦截。

> [!TIP]
> **多步统计累加细节**：在 `graph.py` 中，第 2 步推理遮蔽过早期工具后，我们把治理后的 `messages` 写回 Checkpoint 状态以节省持久化体积；同时把本步的 `masked_observations`、`compacted_blocks`、`orphan_tools_removed` 累加到 `state["context_stats"]` 上，避免第 3 步推理时因早期输出已被遮蔽而把累计治理计数“清零”。

---

## 4. 学习者长期记忆引擎：零阻塞异步抽取 + 软覆盖审计链

### 4.1 数据模型：软覆盖（Soft Overwrite）替代物理覆盖

在 `store.py` 中，`data/ai-lab.db` 新增 `study_memories` 表，按 `uid` 严格隔离，支持四类记忆标签：`weak_point`（薄弱点）、`mastered`（已掌握）、`preference`（学习偏好）、`goal`（学习目标）：

```sql
CREATE TABLE IF NOT EXISTS study_memories (
    memory_id TEXT PRIMARY KEY,
    uid TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'weak_point',
    topic TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    importance INTEGER NOT NULL DEFAULT 3,
    source_run_id TEXT NOT NULL DEFAULT '',
    valid_from TEXT NOT NULL,
    superseded_at TEXT NOT NULL DEFAULT '',
    superseded_by TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_study_memories_uid_active
    ON study_memories(uid, superseded_at, importance DESC, updated_at DESC);
```

核心设计是 **`superseded_at` + `superseded_by` 软覆盖审计链**：
- 正常召回只查 `superseded_at = ''` 的活跃记忆；
- 当某条记忆被更新或用户手动点击「遗忘」（`superseded_by = 'user_forgot'`）时，旧行打上失效时间与新记忆 ID，**既不污染提示词，又能让用户在前端打开「显示已覆盖历史」回看自己从“不熟 AQS”到“已掌握 AQS”的成长轨迹**。

### 4.2 零阻塞异步抽取与 Python `asyncio.Task` 强引用防坑

抽取记忆不能拖慢用户的首字响应和流式结束体验。我们在 `router.py` 的极速 RAG 通道、LangGraph 完成通道与审批批准通道收尾时，统一调用 `schedule_memory_extraction(...)`：

```python
_BG_TASKS: set[asyncio.Task[Any]] = set()

def schedule_memory_extraction(...) -> asyncio.Task[dict[str, Any]] | None:
    if not uid or not has_memory_worthy_signal(query, answer):
        return None
    loop = asyncio.get_running_loop()
    task = loop.create_task(extract_and_merge_memories(...))
    _BG_TASKS.add(task)
    task.add_done_callback(_BG_TASKS.discard)
    return task
```

这里埋着两个非常实用的生产细节：
1. **前置信号过滤（`has_memory_worthy_signal`）**：库外闲聊（「今天上海气温多少度？」）或极短无技术词提问直接跳过，省去无意义的快模型调用；
2. **`_BG_TASKS` 强引用集合**：Python 官方文档明确警告，仅调用 `asyncio.create_task(...)` 而不保留引用时，事件循环只持有弱引用，任务可能在运行到一半时被垃圾回收直接取消。用模块级集合加 `done_callback` 回收是最稳妥的写法。

### 4.3 即使快模型输出 `ADD`，代码层也能兜底冲突软覆盖

后台调用快模型（`glm-4.7-flash`）时，我们会把当前用户的活跃记忆列表（带 `memory_id`）和本轮问答一起喂给它，要求输出严格的 JSON 操作列表：`ADD / UPDATE / DELETE / NOOP`。

但在生产中**不能 100% 赌快模型永远记得对旧记忆输出 `UPDATE`**——有时模型看到用户说「我已经掌握 AQS 了」，还是会偷懒输出 `{"op": "ADD", "category": "mastered", "topic": "aqs", ...}`。

因此我们在 `apply_memory_operations()` 里加上了确定性兜底防线：对所有活跃记忆按归一化主题 `_norm_topic(topic)` 建立索引，**只要发现同主题出现 `weak_point ↔ mastered` 状态翻转或同分类更新，即便模型给的是 `ADD`，也会在单条 SQLite 事务内自动升级为 `store.replace_memory()` 软覆盖旧记忆**！而且前端手动新增接口 `POST /api/study/memories` 也复用同一套合并引擎，保证自动与手动两条路径的行为 100% 一致。

### 4.4 相关性 + 偏好亲和度召回与 REST 接口

提问时 `recall_memories()` 从当前 `uid` 的活跃记忆中综合计算四项得分：
- 关键词重合（`overlap * 2.2`）与主题词精准命中（`+2.0`）；
- **讲解偏好（`+1.6`）与学习目标（`+1.1`）的基础亲和度**——保证哪怕用户换了一个全新的技术话题，导师依然记得他「偏好先看对比表格再看源码」；
- 分类上下文加分（`+0.8`）与重要度加权（`importance * 0.35`）。

配套暴露 3 个强鉴权（`guard(req)` + `get_c_user(req)` 缺省返回 `401`）REST 接口：
- `GET /api/study/memories?include_history=1`：获取本人活跃记忆（可选含已覆盖历史）与统计计数；
- `POST /api/study/memories`：手动新增/覆盖长期记忆；
- `DELETE /api/study/memories/{memory_id}`：按 `memory_id` + `uid` 联合条件一键软遗忘（越权或不存在直接 `404`）。

---

## 5. 开发与服务端验证阶段踩出的 2 个真实坑

### 坑 ①：LangGraph 间谍单测里的“可变列表原地修改”陷阱

在编写 `TestM4LangGraphIntegration.test_agent_graph_attaches_memories_and_tracks_cached_tokens` 时，本地环境没装 `langgraph` 跳过了该用例，代码推上服务端 `.venv` 一跑 23 项全量单测，偏偏只有这条报错：

```text
AssertionError: '<learner_memory>' not found in '已按你的对比表格偏好梳理 Netty 零拷贝 [1]。'
```

一看输出瞬间笑了：为什么 `sent[-1]` 变成了模型自己刚生成的回复？原因是 `_SpyProvider.chat_with_tools` 里写了 `self.seen_messages.append(messages)`（保存了列表引用而非拷贝），而 `_node_agent_reason` 在 `chat_with_tools` 返回后立刻执行了 `messages.append(turn.to_assistant_message())`，把外部列表原地追加了一条 `assistant` 消息！

改为快照记录 `self.seen_messages.append([dict(m) for m in messages])`（提交 `de5144c`）后立刻全绿。这也再次印证了一个好习惯：**所有依赖真实第三方框架的集成测试，绝不能停留在本地 `skipped`，必须每次部署后在服务端 `.venv` 实跑一遍**。

### 坑 ②：向后兼容守护——保留 `build_rag_messages` 原始返回类型

M1 的 `test_m1_rag.py` 直接调用 `build_rag_messages(...)` 并断言返回值是 `list[dict[str, str]]`。如果 M4 为了拿 `ContextGovernanceStats` 直接把它的返回值改成二元组 `(messages, stats)`，会瞬间打断既有单测与调用方。我们采用**新增包装函数 `build_rag_messages_with_stats(...)`** 叠加可选默认参数的方式，既让快速 RAG 链路用上了全套上下文治理指标，又让 M1/M2/M3 全部 15 条回归单测零修改一次通过。

---

## 6. 服务端 23/23 全量单测与线上健康验收

部署提交 `85895f7` → `de5144c` 至生产服务器后，实测结果如下：

```bash
cd /root/ai-lab && .venv/bin/python -m unittest discover -s tests/study -v
# Ran 23 tests in 2.168s — OK（0 skipped, 0 failed）
```

- **全量回归 + M4 专项（23/23 全绿）**：
  - M1 5 项、M2 4 项、M3 6 项（含真实 `AsyncSqliteSaver` 重启续跑）全部通过；
  - M4 8 项全部通过：动态尾部变更下 `prefix_hash` 100% 稳定、3 组工具调用成功遮蔽旧 2 组并大幅压降 Token、70% 压缩剥离 2 条孤儿 `tool` 且通过 `assert_no_orphan_tools`、`weak_point → mastered` 自动软覆盖且跨 `uid` 零越权、异步快模型抽取合并、OpenAI/DeepSeek 双协议 `cached_tokens` 解析，以及真实 LangGraph 状态图挂记忆与计缓存端到端闭环。
- **线上 SQLite 迁移与探活**：
  - `/root/ai-lab/data/ai-lab.db` 自动完成 `study_memories` 建表与 `study_runs.cached_tokens` / `context_stats_json` 热迁移；
  - 本机探活 `http://127.0.0.1:8002/` → `200`，匿名 `GET /api/study/memories` 与 `/api/study/status` 均返回 `401 Unauthorized`（Fail-Closed）；
  - `pm2 logs ai-lab` 启动与运行日志零异常。

### 典型排错反例提醒

- **反例 1 · 缓存前缀被 1 字节打穿**：把当前时间戳或「用户长期记忆列表」顺手插在 `SYSTEM_PROMPT` 开头，结果每换一条记忆或跨天对话，整段前缀哈希都会改变，DeepSeek / OpenAI 的 `cached_tokens` 直接跌回 0。解法是把动态信息全部压到 Layer 3 尾部。
- **反例 2 · 滑动窗口硬切制造“孤儿 `tool`”**：按固定条数 `messages[-8:]` 截断历史时，若恰巧切掉 `assistant(tool_calls)` 却保留其后的 `role="tool"`，上游接口必返 `HTTP 400`。必须以「`assistant(tool_calls)` + 对应全部 `tool` 返回」作为不可分割的原子块整体裁切并跑 `assert_no_orphan_tools`。

### M4 后端过关验收清单

- [ ] **前缀指纹 100% 稳定**：变动动态记忆、历史轮次或用户问题时，静态前缀 `prefix_hash` 保持完全不变。
- [ ] **双协议缓存计量**：能同时正确解析 OpenAI（`prompt_tokens_details.cached_tokens`）与 DeepSeek（`prompt_cache_hit_tokens`）缓存命中字段并落盘。
- [ ] **旧工具结果遮蔽**：超过保留窗口的早期超长 `role="tool"` 输出被替换为摘要占位符，保留关键元数据而不丢失工具调用链语义。
- [ ] **零孤儿原子块压缩**：触发 70% 预算压缩后，消息序列通过 `assert_no_orphan_tools` 校验且无上游 `400` 报错。
- [ ] **软覆盖冲突审计与租户隔离**：同类知识点从 `weak_point` 更新为 `mastered` 时旧记录标 `superseded_by` 而非硬删，跨 `uid` 查询/遗忘均返回 `404`/`403`。
- [ ] **单测回归全绿**：M1–M4 共 23 项服务端单测全部通过。

---

## 路线导航

- 上一篇（后端）：[后端 03 · M3 实战：LangGraph 1.3 状态图、SQLite Checkpoint 重启续跑、HITL 审批与 LWW 幂等写闪卡](/blog/posts/study-copilot-be-03-langgraph-hitl-and-lww-sync/)
- 下一篇（后端）：[后端 05 · M5 实战：多会话线程与历史无损迁回、章节上下文零漂移尾部注入及指代补全](/blog/posts/study-copilot-be-05-sessions-and-chapter-bridge/)
- 并行前端篇：[前端 04 · M4 工作台：学习者长期记忆抽屉、冲突历史审计、延迟无感刷新与缓存命中监控条](/blog/posts/study-copilot-fe-04-memory-drawer-and-cache-monitor/)
- 项目总览：[00 · 项目总览：Haolo Space AI 伴学导师实战](/blog/posts/study-copilot-00-overview/)
- 项目合集：[Haolo Space AI 伴学导师实战](/blog/study-copilot/)
- 理论深化：[③ 02 Prompt 与 Context 工程](/blog/posts/agent-fullstack-roadmap-02-prompt-context-engineering/) · [③ 13 记忆系统与个性化](/blog/posts/agent-fullstack-roadmap-13-memory-personalization-and-graph-rag/)
