---
title: '后端 03 · M3 实战：LangGraph 1.3 状态图、SQLite Checkpoint 重启续跑、HITL 审批与 LWW 幂等写闪卡'
published: 2026-12-30T19:00:00+08:00
updated: 2027-01-02T21:25:00+08:00
description: '拆解 Haolo Space 伴学导师 M3 后端架构（ai-lab 提交 e217914 → 3645bef）：用 LangGraph 1.3.6 与独立 SQLite Checkpoint 落盘实现跨进程重启续跑，严格拆分只读工具与 interrupt() 写审批节点，叠加乐观锁 CAS、幂等键与 LWW+墓碑无损合并写入跨端 SM-2 速查卡，并复盘 3 个真实线上踩坑。'
tags: [后端, Study Copilot, LangGraph, HITL, SQLite, LWW, FastAPI]
category: 伴学Agent实战
draft: false
---

> [!TIP]
> **教材学习卡 · 伴学后端 03（M3 LangGraph 状态图与 HITL 写审批）**
> - **前置依赖**：[后端 02：多轮改写与黄金评测](/blog/posts/study-copilot-be-02-hybrid-rrf-and-eval/) · [并行前端 03：HITL 审批面板与同源同步](/blog/posts/study-copilot-fe-03-hitl-approval-and-local-sync/)
> - **本篇产出**：独立 SQLite Checkpointer 跨重启续跑、只读/写入节点物理拆分、Cookie 零落盘传递、CAS + 幂等键与 LWW+墓碑无损合并写闪卡。
> - **理论对照**：[① 07 Agent 基础](/blog/posts/ai-app-roadmap-07-agent-basics/) · [③ 03 Loop 工程与故障控制](/blog/posts/agent-fullstack-roadmap-03-loop-engineering/) · [③ 05 主流框架与 LangGraph 选型](/blog/posts/agent-fullstack-roadmap-05-frameworks-langgraph-llamaindex-crewai/)

做完 M1 和 M2 后，Haolo Space AI 伴学导师已经是一个「答得准、不乱编、有数据托底」的增强版 RAG 问答引擎，但它还停留在**只读查资料**的阶段：

- 它不知道用户在 Haolo Space 学习中心（`/learn`）里已经学完哪些章、卡在哪一节；
- 它没法按用户的要求围绕指定知识点出 3 道交互式随堂测验卡；
- 最关键的是，用户看完一段排查讲解后想说「把虚拟线程 Pinning 排查参数生成 2 张速查卡帮我存起来复习」时，如果让大模型**不经确认直接往云端写库**，不仅容易写进垃圾卡片，更可能一脚踩爆 Haolo Space 既有 `memory` 存档的整库覆盖风险。

M3 的目标就是跨过「RAG 问答」到「生产级自主 Agent」的分水岭：**用显式 LangGraph 状态图接管工具调用循环，用 SQLite Checkpoint 让高危写操作挂起等待人类审批且重启进程不丢状态，用乐观锁 CAS + 幂等表 + LWW 墓碑合并守住跨端零覆盖底线**。

---

## 1. M3 后端文件地图与三库物理隔离

在 2.2 GiB 可用内存、不新增 pm2 进程的生产约束下，我们在 `ai-lab/app/study/` 内增量落地了 4 个新模块与 3 处升级，并把本地 SQLite 存储明确划分为**三份物理隔离的数据库文件**：

| 数据库文件（`ai-lab/data/`） | 职责与访问特征 | 为什么必须物理隔离 |
| --- | --- | --- |
| `study-kb.db` | 548 篇博客父子块 + FTS5 索引（公共只读、可随时重建） | 离线 `ingest` 全量/增量写索引时绝不阻塞线上问答与额度记账 |
| `ai-lab.db` | 同步 `sqlite3`：用户会话、额度、`study_runs` 乐观锁状态机与 `study_tool_executions` 幂等表 | 高频短事务、按 `uid` 强隔离 |
| `study-checkpoints.db` | 异步 `aiosqlite`：LangGraph `AsyncSqliteSaver` 状态快照与 `interrupt()` 挂起现场 | **彻底隔离同步 `sqlite3` 与异步 `aiosqlite` 的写锁竞争**，避免挂起落盘拖慢普通 API |

对应核心源码清单：

| 文件（`ai-lab/`） | 职责 |
| --- | --- |
| `app/study/memory_sync.py` | 1:1 移植 `notelab-c/packages/shared/syncStore.ts` 的 LWW + 墓碑合并器与损坏 JSON 熔断保护 |
| `app/study/notelab_client.py` | 内网异步客户端（`http://127.0.0.1:8001`），透传 C 端 Cookie 读取学习进度、执行 `pull → merge → push` |
| `app/study/tools.py` | 4 个业务工具的 OpenAI Function Calling Schema 与服务端执行器（闭包注入 `uid / cookie`） |
| `app/study/graph.py` | 显式 LangGraph `StateGraph` 引擎、三道防失控熔断、独立 `approval_write_tool` 审批节点与 `ContextVar` 隔离 |
| `app/study/store.py` | `study_runs` 无损热迁移（`_ensure_columns`）、乐观锁 `claim_approval_resume`、幂等表 `study_tool_executions` |
| `app/study/router.py` | `POST /api/study/runs` 智能双路分流 + 新增 `POST /api/study/runs/{run_uuid}/resume` 审批恢复流 |
| `tests/study/test_m3_langgraph_hitl.py` | 6 组 M3 自动化单测（含真实 `AsyncSqliteSaver` 跨重启续跑、Cookie 零落盘与只读零重放断言） |

---

## 2. 显式 LangGraph 状态图与四条工程铁律

在 `app/study/graph.py` 里，我们没有使用黑盒 `create_react_agent`，而是手写了清晰的 6 节点有向图：

```text
START ──► route ──► rewrite_and_retrieve ──► agent_reason
                                               │
            ┌── 含只读工具 ─────────────────────┼──► run_readonly_tools ──┐
            │                                  │       │ (还有待写工具)    │
            │                                  │       ▼                  │ (无写工具回到推理)
            ├── 仅含高危写工具 ─────────────────┼──► approval_write_tool ◄─┘ (wait: 仅写路径进此)
            │                                  │       │ interrupt() 挂起落盘
            │                                  │       │ Command(resume=...) 恢复执行 LWW 写入
            └── 直接答复 / 触发熔断 ────────────┴───────┴──► finalize ──► END
```

为了保证状态图在真实生产环境下**既不失控、又不泄密、还不重复扣费或重复执行工具**，代码层锁死了四条工程铁律：

### 铁律 ①：只读工具节点与 `interrupt()` 写审批节点必须物理拆分

LangGraph `interrupt()` 的底层工作机制是：**节点内抛出挂起信号保存 Checkpoint；人类审批调用 `Command(resume=decision)` 时，LangGraph 会从该节点函数入口重新执行一遍，直到 `interrupt()` 处直接返回 `decision`**。

如果把所有工具塞进同一个 `run_tools` 节点，一旦大模型在同一轮同时输出 `[get_my_study_progress, propose_flashcards]`，那么用户点击「批准写入」恢复时，`get_my_study_progress` 就会被白白再调一次（如果是付费检索 API 或计费模型，还会双倍扣费）。

我们的拆分方式非常干脆：
- `_route_after_reason` 发现 `pending_tool_calls` 中只要有只读工具，就先走 `run_readonly_tools`；
- `run_readonly_tools` 把所有只读工具跑完，把剩余的写工具留在 `pending_tool_calls` 中；
- `_route_after_readonly` 检测到还有剩余写工具，直接转入 `approval_write_tool`；
- `approval_write_tool` 内在 `interrupt()` 前**只做纯函数草案校验（零外部副作用）**，resume 重入时绝不触碰任何只读工具。

### 铁律 ②：用 `ContextVar` 注入运行时凭据，严禁 Cookie 落盘进 Checkpoint

调用 `notelab-java` 时必须透传当前用户的 `Cookie: notelab_c_session=...`，但这个敏感凭据**绝对不能**进入 LangGraph 的 `StudyAgentState`，也不能塞进可能被 Checkpointer 序列化的 `config["configurable"]`。

我们在 `graph.py` 中使用 Python 标准库 `contextvars.ContextVar` 在单次协程请求作用域内绑定 `(ctx, provider, user_db_path)`，传给 LangGraph 的 `config` 永远只保留纯字符串 `{"configurable": {"thread_id": f"{uid}:{run_uuid}"}}`：

```python
_GRAPH_RUNTIME: contextvars.ContextVar[_GraphRuntimeBundle | None] = contextvars.ContextVar(
    "study_graph_runtime", default=None
)

token = _GRAPH_RUNTIME.set(_GraphRuntimeBundle(ctx=ctx, provider=provider, user_db_path=user_db_path))
try:
    async with AsyncSqliteSaver.from_conn_string(ckpt_path) as checkpointer:
        await checkpointer.setup()
        graph = build_study_state_graph().compile(checkpointer=checkpointer)
        result = await graph.ainvoke(initial, config={"configurable": {"thread_id": thread_id}})
        snapshot = await graph.aget_state({"configurable": {"thread_id": thread_id}})
finally:
    _GRAPH_RUNTIME.reset(token)
```

这样既实现了**跨进程重启续跑**（`pm2 restart ai-lab` 后用户审批恢复时，直接由当前 HTTP 请求注入新鲜 Cookie），又在单测里通过直接读取 `study-checkpoints.db` 原始二进制字节做硬断言：

```python
ckpt_bytes = ckpt_db.read_bytes()
self.assertNotIn(b"valid-mock", ckpt_bytes)
self.assertNotIn(b"notelab_c_session", ckpt_bytes)
```

### 铁律 ③：三道防失控熔断闸门

1. **最大推理步数**：`MAX_AGENT_STEPS = 6`；
2. **单 Run Token 上限**：`MAX_RUN_TOKENS = 28_000`；到达任一阈值后，下一轮调用 `chat_with_tools(..., tools=None)` 强制剥夺工具权限并注入收口提示，输出已有结论；
3. **参数指纹去重**：对 `(tool_name, sorted_json_args)` 计算 SHA-256 前 24 位写入 `seen_fingerprints`，模型若陷入死循环重复用相同参数调工具，直接返回拦截提示迫使其收口。

### 铁律 ④：智能双路分流，绝不牺牲普通 RAG 首字速度

普通技术提问（如「Java 21 虚拟线程为什么会发生 Pinning？」）没必要多绕一轮非流式 Function Calling 决策。`router.py` 中的 `should_use_agent_graph(query, force_agent)` 做极速意图分流：
- 常规技术答疑：走 M2 极速流式 RAG（首字延迟仍保持 1 秒左右）；
- 命中「学习进度 / 薄弱 / 随堂测验 / 出题 / 闪卡 / 速查卡」意图，或用户在前端主动开启「Agent 工具」开关：切入 LangGraph 状态图。

---

## 3. 4 个业务工具与跨端 SM-2 速查卡无损写入

### 3.1 工具注册表的安全底线

4 个工具全部在 `tools.py` 中声明，**任何 Schema 的 `properties` 都不允许出现 `uid`、`user_id`、`cookie`、`token`**，并按风险级别分流：

| 工具名 | 风险级别 | 底层数据通道 | 典型触发场景 |
| --- | --- | --- | --- |
| `search_blog_kb` | `READ_ONLY` | 本地 `study-kb.db` Multi-RRF | 首轮检索上下文不足或跨章补充验证 |
| `get_my_study_progress` | `READ_ONLY` | `127.0.0.1:8001/api/c/study/progress` & `/catalog` | 「我学到哪了？有哪些薄弱环节？下一步学什么？」 |
| `generate_quiz_card` | `READ_ONLY` | 检索原文 + 快模型结构化 JSON（1–3 题） | 「围绕 RAG 混合检索出 3 道单选题考考我」 |
| `propose_flashcards` | **`WRITE_CONFIRM`** | `interrupt()` 挂起 → 人工审批 → `/api/c/game/save?game=memory` | 「把虚拟线程 Pinning 要点生成 2 张速查卡存起来」 |

### 3.2 为什么写入速查卡必须做 `pull → LWW + 墓碑合并 → push`？

我们在 M0 审计 `notelab-c/packages/shared/syncStore.ts` 与 `notelab-java/GameSaveController.java` 时发现了一个极其致命的细节：
- `GET /api/c/game/save?game=memory` 返回的 `data` 是 MySQL `TEXT` 字段里的 **JSON 字符串**，里面把用户的**速查卡（`flashcard`）、知识摘录（`excerpt`）、代码片段（`snippet`）、习惯打卡（`habit`）**全部合存在同一个 `{ items: [...], tombstones: [...] }` 文档里；
- `POST /api/c/game/save` 是**整包覆盖写**。

如果 Agent 审批后直接 `POST {"items": [新闪卡1, 新闪卡2]}`，用户辛辛苦苦攒下的全部摘录、旧闪卡、片段和习惯会在一毫秒内蒸发！

因此在 `memory_sync.py` 中，我们 1:1 移植了 `syncStore.ts` 的合并语义：
1. **逻辑去重键是 `f"{kind}:{title}"` 而非随机 `id`**，确保同类同标题闪卡更新时不产生重复副本；
2. **损坏 JSON 绝不默认空数组覆盖**：如果云端 `data` JSON 解析异常，直接抛出 `CorruptedCloudMemoryError` 中止写入；
3. **墓碑优先 + 删后重建**：若云端存在某条目的删除墓碑 `at` 且双方 `updatedAt <= at`，禁止复活；若用户在删除后重新生成同名新卡（`updatedAt > at`），正常保留；
4. **写入前清理过期墓碑**：保留 180 天内、上限 1000 条墓碑，再带 `version: 2` 推回 `/api/c/game/save`。

---

## 4. 并发连点防双写：乐观锁 CAS + 幂等键双重门禁

用户点击「批准并写入速查卡」时，如果手抖双击或前端弱网重发，后端绝不能把同一份审批单跑两遍。我们在 `store.py` 与 `router.py` 之间设了两道锁：

```python
# 第一道锁：study_runs 乐观锁 CAS（原子抢占，仅放行一次）
def claim_approval_resume(run_uuid: str, uid: str, expected_version: int, db_path=None):
    cur = conn.execute(
        """
        UPDATE study_runs
        SET status = 'resuming', version = version + 1, updated_at = ?
        WHERE run_uuid = ? AND uid = ? AND status = 'waiting_approval' AND version = ?
        """,
        (_now(), run_uuid, uid, expected_version),
    )
    if cur.rowcount == 0:
        return None  # 路由层直接返回 HTTP 409 Conflict
```

- **第二道锁（`study_tool_executions` 幂等键表）**：以 `idempotency_key = f"{run_uuid}:{call_id}"` 为主键原子 `INSERT`。即使未来重试绕过上层状态机，底层写操作争抢失败也会直接复用已落盘的 `result_json` 并标记 `deduplicated=True`；
- **异常自愈回退**：若 `resume` 期间因 C 端 Cookie 过期或网络抖动抛出异常，`approval_write_tool` 会释放幂等键，同时 `router.py` 把 `study_runs.status` 回退回 `waiting_approval`（并携带递增后的新 `version`），避免审批单永久卡死在 `resuming`；
- **配额公平性**：`POST /api/study/runs/{run_uuid}/resume` 不再调用 `quota.reserve(uid)`，审批确认不会多扣一次每日问答次数。

---

## 5. 线上部署与实测阶段抓出的 3 个真坑

这三个坑全都是**真正接上生产环境与真实依赖后才暴露出来的**，比任何理论教程都值钱：

### 坑 ①：跨仓数据契约盲区——`StudyRoadmapDao` 返回的是扁平 `module.items`

第一版 `notelab_client.py` 凭印象假设 `/api/c/study/catalog` 的每个学习模块下嵌套着 `stages: [{ items: [...] }]`。在等依赖安装时我们顺手翻开了 `notelab-java` 的 `StudyRoadmapDao.java` 核对 `loadCatalogTree(true)`，结果发现真实结构是：

```java
List<Map<String, Object>> items = byMod.getOrDefault(mid, List.of());
copy.put("items", items); // 扁平数组，每项自带 stage_name 字段！
```

如果不核对源码直接上线，`get_my_study_progress` 永远读到 `stages = []`，既不报错又拿不到任何学习进度！发现后我们立刻兼容了 `mod["items"]` 与 `mod["stages"]`，并在单测里固化了 `test_study_progress_parses_java_catalog_flat_items_shape` 回归守护。

### 坑 ②：LangGraph 1.3.6 节点签名收紧导致 `TypeError`

服务端 `.venv` 装上最新 `langgraph 1.3.6` 后一跑实测单测，立刻抛出警告并报错：

```text
UserWarning: The 'config' parameter should be typed as 'RunnableConfig' or 'RunnableConfig | None', not 'dict[str, Any]'.
TypeError: _node_route() missing 1 required positional argument: 'config'
```

原因是模块顶部的 `from __future__ import annotations` 配合 LangGraph 1.3.6 更严格的类型检查：只要第二个形参叫 `config` 但注解不是 `RunnableConfig`，框架就拒绝注入它。而由于我们早已把运行时上下文全部切到了 `ContextVar`，直接把 6 个节点的冗余 `config` 形参全部删掉，**不仅彻底消除了报错和 6 条 `UserWarning`，还避免了在无 LangGraph 环境下导入 `RunnableConfig` 破坏本地零依赖单测**。

### 坑 ③：低带宽主机 `pip` 联合解析触发 80+ 版本回溯

在线上执行 `pip install langgraph langgraph-checkpoint-sqlite` 时，pip 在解析 `langgraph-checkpoint` 与 `langgraph` 的交叉版本约束时陷入长达数分钟的回溯；叠加低带宽出网链路极易超时。最终拆成两步 + 阿里云 PyPI 镜像秒过解析：

```bash
/root/ai-lab/.venv/bin/pip install --no-cache-dir -i https://mirrors.aliyun.com/pypi/simple/ \
  langgraph-checkpoint-sqlite aiosqlite
/root/ai-lab/.venv/bin/pip install --no-cache-dir -i https://mirrors.aliyun.com/pypi/simple/ \
  langgraph --upgrade-strategy only-if-needed
```

最终稳定装入：`langgraph 1.3.6`、`langgraph-checkpoint-sqlite 3.2.0`、`langgraph-checkpoint 4.4.2`、`aiosqlite 0.22.1`。

---

## 6. 线上 15/15 全量单测与生产验收

部署 `ai-lab` 提交 `3645bef` 后，在生产服务器 `/root/ai-lab` 执行真实 `.venv` 全量单测与接口核验：

```bash
cd /root/ai-lab && .venv/bin/python -m unittest discover -s tests/study -v
```

- **自动化单测**：**`Ran 15 tests in 1.112s — OK`（0 skipped，0 warnings）**，完整跑通：
  - 真实 `langgraph 1.3.6` + `AsyncSqliteSaver` 在 `propose_flashcards` 触发 `interrupt()` 落盘 SQLite；
  - 磁盘 `study-checkpoints.db` 二进制扫描确认 0 字节 Cookie 明文；
  - 重建全新图实例与全新运行时上下文模拟进程重启，`Command(resume=...)` 完成人工编辑后批准；
  - 混合轮次（`get_my_study_progress` + `propose_flashcards`）断言 resume 后 `progress_calls == 1`（只读工具零重放）；
  - 既有摘录/片段/习惯 0 丢失、墓碑优先与损坏 JSON 拒写、CAS 乐观锁防并发双击；
- **线上服务与数据库迁移核验**：
  - `/root/ai-lab/data/ai-lab.db` 自动完成 `study_runs` 7 个新列迁移及 `study_tool_executions` 建表；
  - 匿名 `POST /api/study/runs/fake/resume` → `401 Unauthorized`（Fail-Closed）；
  - 鉴权后 `GET /api/study/status` → `200 OK`（`agent_enabled: true`、`548` 篇博客、`12,352` 切片）；
  - `https://haolo.cloud/ailab/` → `302` SSO 门禁正常，`pm2 logs ai-lab` 启动零异常。

## M3 后端过关验收清单

- [ ] **跨进程重启续跑**：在 `interrupt()` 挂起等待审批期间重启 `ai-lab` 进程，恢复后仍可通过 `POST /api/study/runs/{id}/resume` 无缝续跑。
- [ ] **只读节点零重放**：混合调用只读工具与写提案后触发 `resume`，验证只读工具不会被重复执行（调用次数严格等于 1）。
- [ ] **凭据零落盘**：扫描 `study-checkpoints.db` 二进制内容，确认不存在 `notelab_c_session` 等用户敏感 Cookie。
- [ ] **并发双击零双写**：对同一 `approval_id` 并发发送两次审批请求，CAS 乐观锁与幂等键保证仅写入一次。
- [ ] **既有数据零丢失**：写入新速查卡后核对云端存档，原有的摘录、片段、习惯与墓碑记录 100% 完整保留；遇到损坏 JSON 时主动熔断拒写。
- [ ] **单测回归全绿**：M1–M3 共 15 项服务端单测全部通过，匿名调用 `/resume` 返回 `401`。

---

## 路线导航

- 上一篇（后端）：[后端 02 · M2 实战：多轮改写、Multi-RRF 精排、30 题黄金评测与 429 容灾](/blog/posts/study-copilot-be-02-hybrid-rrf-and-eval/)
- 下一篇（后端）：[后端 04 · M4 实战：KV Cache 稳定前缀治理、Observation 遮蔽、零孤儿原子块压缩与学习者长期记忆软覆盖](/blog/posts/study-copilot-be-04-context-governance-and-memory/)
- 并行前端篇：[前端 03 · M3 工作台：Agent 工具轨迹卡、交互式自测卡、可编辑 HITL 审批面板与同源 LocalStorage 同步](/blog/posts/study-copilot-fe-03-hitl-approval-and-local-sync/)
- 项目总览：[00 · 项目总览：Haolo Space AI 伴学导师实战](/blog/posts/study-copilot-00-overview/)
- 项目合集：[Haolo Space AI 伴学导师实战](/blog/study-copilot/)
- 理论深化：[③ 03 Loop 工程与故障控制](/blog/posts/agent-fullstack-roadmap-03-loop-engineering/) · [③ 05 主流框架与 LangGraph 选型](/blog/posts/agent-fullstack-roadmap-05-frameworks-langgraph-llamaindex-crewai/)
