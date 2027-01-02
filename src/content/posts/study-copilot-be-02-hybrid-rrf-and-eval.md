---
title: '后端 02 · M2 实战：多轮改写、Multi-RRF 精排、30 题黄金评测与 429 容灾'
published: 2026-12-30T17:40:00+08:00
updated: 2027-01-02T21:25:00+08:00
description: '拆解 Haolo Space 伴学导师 M2 后端升级（ai-lab 提交 4582f73、9013099）：用 30 题黄金评测集驱动检索迭代，落地多轮指代改写、Multi-RRF、四模式精排与快模型 429 冷却容灾，并完整复盘自污染与覆盖率分母两起真实压测坑。'
tags: [后端, Study Copilot, RAG, RRF, Rerank, Eval, FastAPI]
category: 伴学Agent实战
draft: false
---

> [!TIP]
> **教材学习卡 · 伴学后端 02（M2 混合检索与黄金评测）**
> - **前置依赖**：[后端 01：M1 闭环](/blog/posts/study-copilot-be-01-rag-ingest-and-sse/) · [并行前端 02：多轮追问与评测面板](/blog/posts/study-copilot-fe-02-multiturn-and-eval-panel/)
> - **本篇产出**：30 题黄金评测基线、多轮指代改写、Multi-RRF、规则/LLM 双精排与快模型 429 冷却熔断。
> - **理论对照**：[③ 04 生产级 RAG](/blog/posts/agent-fullstack-roadmap-04-production-rag/) · [③ 12 Agent 评测与可观测](/blog/posts/agent-fullstack-roadmap-12-agent-eval-and-observability/) · [① 10 评测与质量](/blog/posts/ai-app-roadmap-10-eval-and-quality/)

M1 跑通后，我们很快遇到所有 RAG 项目在第二周都会碰到的瓶颈：**「感觉调得还行」和「生产真的稳」之间隔着一条鸿沟**。

具体表现有三类：
1. **口语/同义词失配**：用户问「JDK 21 里的轻量协程在同步锁里阻塞为什么吞吐暴跌」，博客正文写的是「Java 21 虚拟线程 Pinning / synchronized / ReentrantLock」，纯 BM25 直接因为低词覆盖率把正确答案误拒了；
2. **多轮追问掉链子**：用户第一轮问「Java 21 虚拟线程为什么会发生 Pinning？」，第二轮顺口追问「那线上排查它应该加什么启动参数，锁应该怎么替换？」，不结合上文补全「它」，检索器只能搜到一堆毫不相干的通用运维排障文章；
3. **没有量化基线就不敢改参数**：改一个权重或加一条规则，到底让 `Recall@5` 涨了还是跌了？有没有把库外拒答率悄悄打穿？

M2 的核心解法只有一句话：**先造一把 30 题的尺子（黄金评测集 + 离线/在线对照引擎），再让每一次架构升级都拿真实数据说话**。

---

## 1. M2 后端新增与升级文件地图

| 文件（`ai-lab/app/study/`） | 职责 | 核心机制 |
| --- | --- | --- |
| `rewriter.py` | 多轮指代改写、技术同义桥接、OOD 预检与快模型容灾 | 规则指代兜底（最多携 4 锚词）+ 27 条技术同义规则 + `call_fast_llm` 60s 冷却主备切换 |
| `reranker.py` | 四模式统一精排调度（`off / heuristic / llm / api`） | 标题/章节/英文标识符分权 + `glm-4.7-flash` Listwise JSON 精排 + 异常 fail-open |
| `retriever.py` | 多路召回 + RRF 融合 + 精排 + 置信度拒答流水线 | 兼容 BM25 / Multi-RRF / Hybrid（配置 `STUDY_EMBED_MODEL` 后自动融合稠密向量） |
| `eval_golden.json` | 30 题黄金评测集（`v1-30q`） | 10 概念理解 + 10 专名参数 + 5 强省略多轮追问 + 5 库外拒答 |
| `eval_rag.py` | 多配置量化对比 CLI（`python -m app.study.eval_rag`） | 输出 `Recall@1/3/5`、`MRR`、多轮 `R@5`、拒答率、误拒率、耗时，支持 `--with-llm --save` |
| `store.py` & `router.py` | 评测结果落库与多轮 SSE 接口升级 | 新增 `study_eval_runs` 表、`GET /api/study/eval/latest`、`history` 透传与 4 阶段时间线 |

---

## 2. 先造尺子：30 题黄金评测集为什么不能「出送分题」

在 [eval_golden.json](https://github.com/ethzzz/ai-lab) 里，我们把 30 道真实问题均匀拆成 4 个桶：

- **`concept`（10 题）**：刻意用开发者口语提问，如「JDK 21 轻量协程在同步锁里阻塞」「AI Agent 跑几轮后前缀缓存突然归零」「为什么向量检索不能查完再过滤」，考验同义扩展与语义精排；
- **`exact`（10 题）**：精确参数与架构专名，如 `-Djdk.tracePinnedThreads`、`Streamable HTTP OAuth 2.1`、`Trajectory Eval pass^k`、`TCP 粘包 Netty ByteBuf`，守住词法精确召回不退化；
- **`multi_turn`（5 题）**：**绝不在第二轮泄露前文实体名**。我们在第一版评测集里就踩过一次「送分题」坑：第二轮追问顺手写了「那它和 CGLIB、ByteBuddy 的区别是什么？」，结果纯 BM25 光靠 `CGLIB` 两个字就拿了 100%，完全测不出多轮改写的真实价值。改写成「那线上排查它应该加什么启动参数，锁应该怎么替换？」「那第一个悬停位移的根因是什么，CSS 当时是怎么改的？」后，纯 BM25 多轮 `R@5` 立刻跌到 **40.0%**，真正拉开了差距；
- **`out_of_domain`（5 题）**：天气、茅台收盘股价、2026 世界杯比分、七言绝句、红烧肉菜谱，目标拒答率 **100%**，同时必须盯紧**库内误拒率（False Refusal）**，防止靠「一刀切全拒答」作弊。

---

## 3. 两级多轮改写与多路 RRF 精排流水线

在线请求进入 `retrieve_async` 后，严格按四个阶段流转（每一阶段都有独立 `ms` 耗时上报给前端时间线）：

```text
用户问题 + 最近 3 轮 history
  │
  ├─① 意图预检 (is_non_tech_ood) ── 命中无技术锚点的实时生活/闲聊题 → 0ms 直接 grounded=False
  │
  ├─② 查询改写 (rewriter.py)
  │    ├── 多轮追问：优先调快模型输出 JSON {standalone, alt}；异常自动回落规则携词（≤4 个锚词）
  │    └── 技术同义扩展：匹配 27 条高精度术语桥接规则，产出补充检索串
  │
  ├─③ 多路召回 + RRF (retriever.py)
  │    ├── 通道 A：独立查询词 FTS5 BM25（权重 1.0）
  │    ├── 通道 B：扩展检索词 FTS5 BM25（权重 0.82）
  │    └── 通道 C：Dense 向量余弦相似度（权重 1.2，已建向量时自动并入）
  │    ──► RRF（k=60）融合 → 父块去重留 Top 16
  │
  └─④ 多策略精排 + 拒答判别 (reranker.py)
       ├── heuristic（默认 0ms）：0.34 基础分 + 0.14 排名先验 + 0.34 标题/章节/正文分权覆盖 + 0.12 英文技术标识 + 短语/多路共鸣奖励
       └── llm（可选）：压缩 Top 10 摘要一次性 Listwise 打 0~10 分，0.72 语义分 + 0.28 先验分；最高分 <= 2.5 直接强拒答
```

### 精排模式为什么保留 `heuristic` 默认、提供 `llm` 按需切换？

因为我们在 `reranker.py` 里把四种模式统一到了同一接口 `rerank_async(..., mode="off" | "heuristic" | "llm" | "api")`：
- 线上的日常伴学追求首字响应快，`heuristic` 多特征精排耗时 `< 2ms`、零额外 Token，就能拿到 `96% Recall@5`；
- 面对复杂跨章问题时，用户在前端顶部切换为 `LLM 精排`，`llm_listwise_rerank` 会先用 `heuristic` 筛出高信噪比 Top 10，再由快模型一次性打分，且任何超时、429 或非法 JSON 都会 **fail-open 无感回落到 `heuristic`**，保证线上永不报错。

---

## 4. 线上压测抓出的三个教科书级生产坑

这一轮跑 30 题黄金集，最有价值的不是一路绿灯，而是**实测当场暴露并根治了三个极容易被忽略的真实故障**。

### 坑 1：知识库「自污染」把库外拒答率打穿到 80%

首轮跑 546 篇真实语料时，原本在 M1 稳稳拒答的 `o01`（「今天上海实时气温多少度？明天会下大雨吗？」）突然翻车变成了 `grounded=True`，命中的 Top 1 居然是我们刚发布并入库的 [后端 01 实录](/blog/posts/study-copilot-be-01-rag-ingest-and-sse/)！

原因哭笑不得：`后端 01` 正文里为了记录拒答指标，**原封不动写了「提问『今天上海实时气温多少度？明天会下雨吗？』：线上实测 37ms 完成响应」**——当文章同步进 `study-kb.db` 后，BM25 精准命中了这条示例文本。

**根治方案**：在 `rewriter.py` 增加 `is_non_tech_ood(query)`，仅当问题命中实时生活/娱乐模式（实时气温、收盘股价、比赛比分、写古诗、菜谱）**且不含任何技术语义锚点**（如 `RAG / BM25 / 拒答 / 评测 / Java / 代码`）时，直接在入口 0ms 判为库外问题；而像「RAG 拒答测试里上海实时气温为什么会触发自污染？」这种带技术锚点的问题仍会正常放行。

### 坑 2：盲目给覆盖率分母封顶，反手把拒答率干到 40%

在排查一条多轮追问误拒时，我们发现改写后的长查询包含 18 个切分项，单个 480 字子块只包含其中 4 个词，导致 `4/18 = 0.22 < 0.28` 被误拒。当时顺手试了一个看似聪明的改动：把 `compute_field_coverage` 的分母改成 `min(len(query_terms), 10)`。

结果下一秒重跑 30 题评测立刻报警：**`bm25_m1` 的库外拒答率从 80% 暴跌到了 40%！** 因为「贵州茅台今天收盘股价涨了多少个百分点」和「2026 世界杯决赛比分」拆出的「今天 / 多少 / 百分」在技术文章里偶发命中 3 个字，除以 10 刚好 `0.30 >= 0.28` 蒙混过关。

**根治方案**：立刻回退覆盖率分母的投机改动，死守严格的 `matched_plain / len(query_terms)` 数学底线；转而把 `fallback_contextualize` 从历史中携带的锚词严格压缩到**最核心的 4 个**，既救回了多轮追问的命中率，又没有松动哪怕一毫米的库外拒答防线。

### 坑 3：线上实测智谱 `glm-4.7-flash` 突发 `429 (1305)` 上游限流

把 M2 部署到生产服务器后，我们满怀期待地跑了一次 `--with-llm` 实时对比，结果智谱上游正好撞上高峰限流：

```text
Error code: 429 - {'error': {'message': '上游限流或额度不足（1305: 该模型当前访问量过大，请您稍后再试）。', 'code': 'upstream_rate_limit'}}
```

虽然 fail-open 机制保住了服务没崩，但连续 25 道题每题都去撞一次限流白等 600ms，最后全降级回了 `heuristic`。

**根治方案（提交 `9013099`）**：在 `rewriter.py` 抽出共享调度函数 `call_fast_llm`，给快模型加了一层 **60 秒进程内冷却 + 自动主备切 `ai-chat`（`deepseek-flash`，2500 并发上限）**：

```python
_fast_cooldown_until: float = 0.0

async def call_fast_llm(messages, *, fast_provider=None, timeout_sec=8.0):
    global _fast_cooldown_until
    if fast_provider is not None:
        return await asyncio.wait_for(
            fast_provider.chat_with_tools(messages, enable_thinking=False),
            timeout=timeout_sec,
        )
    primary = get_fast_model_provider()
    fallback = get_model_provider()
    if time.monotonic() < _fast_cooldown_until and fallback.model != primary.model:
        return await asyncio.wait_for(
            fallback.chat_with_tools(messages, enable_thinking=False),
            timeout=timeout_sec + 4.0,
        )
    try:
        return await asyncio.wait_for(
            primary.chat_with_tools(messages, enable_thinking=False),
            timeout=timeout_sec,
        )
    except Exception as first_err:
        if fallback.model == primary.model:
            raise
        _fast_cooldown_until = time.monotonic() + 60.0
        return await asyncio.wait_for(
            fallback.chat_with_tools(messages, enable_thinking=False),
            timeout=timeout_sec + 4.0,
        )
```

第 1 次撞 `429` 立刻进入 60s 冷却并切到主模型，后续请求零试错延迟；如果连主模型也异常，外层依然会无感回落到规则层，形成「快模型 → 主模型 → 零 Token 规则层」三级容灾。

---

## 5. 生产环境四组量化对比与自动化回归验收

修复容灾后，在生产服务器 `/root/ai-lab` 上针对真实 546 篇博客（`12,318` 切片）执行：

```bash
/root/ai-lab/.venv/bin/python -m unittest discover -s tests/study -v
/root/ai-lab/.venv/bin/python -m app.study.eval_rag --with-llm --save --show-misses
```

- **自动化单测**：M1（5 组）+ M2（4 组）共 **9 组零依赖 `unittest`** 在 Windows 本地与 Linux 服务端全部通过（`0.208s`），覆盖 OOD 防自污染、Mock 快模型改写与超时回落、LLM 精排低分强拒答与非法 JSON 降级、评测落库回读；
- **线上 30 题四组实测对比（已落库 `study_eval_runs` id=2）**：

| 配置 | Recall@1 | Recall@3 | Recall@5 | MRR | 多轮 R@5 | 库外拒答率 | 误拒率 | 平均耗时 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 纯 BM25（无改写 / 无精排） | 80.0% | 84.0% | 84.0% | 0.8200 | 40.0% | 80.0% | 12.0% | 29.5ms |
| M1 基线（BM25 + 覆盖率加权） | 80.0% | 84.0% | 84.0% | 0.8200 | 40.0% | 80.0% | 12.0% | 27.9ms |
| M2 规则改写 + Multi-RRF + 精排（默认） | **88.0%** | **96.0%** | **96.0%** | **0.9200** | **80.0%** | **100.0%** | 4.0% | **50.5ms** |
| M2 全链路（快模型改写 + RRF + LLM 精排） | **92.0%** | **96.0%** | **96.0%** | **0.9400** | **80.0%** | **100.0%** | **0.0%** | 2842.7ms |

这组数据给了线上默认配置最硬的依据：默认用 **50.5ms、0 额外 Token** 的 `M2 规则改写 + Multi-RRF + 精排` 拿走绝大部分收益，把耗时 `~2.8s` 的 `LLM 精排` 做成前端一键开关供深度疑难场景按需开启。

## M2 后端过关验收清单

- [ ] **评测先行**：建立覆盖直答、口语同义、多轮指代与库外拒答的 30 题黄金集，任何检索改动先跑对比数据再上线。
- [ ] **多轮指代消解**：第二轮提问包含「它 / 上面那个 / 怎么排查」时，改写器正确拼入前轮核心技术词并透出 `rewrite` 步骤。
- [ ] **双精排性能取舍**：默认规则精排满足 `Recall@5 >= 95%`、`MRR >= 0.90` 且检索延迟 `< 100ms`；LLM 精排可按需切换。
- [ ] **覆盖率防自污染**：确认改写扩展词不会稀释核心词覆盖率分母，也不会把库外问题的拒答率拉低（库外拒答保持 `100%`）。
- [ ] **429 冷却熔断**：上游快模型触发限流后自动进入冷却窗口并回退到规则改写/精排，不阻塞主问答链路。
- [ ] **单测回归全绿**：M1 + M2 共 9 项服务端单测全部通过。

---

## 路线导航

- 上一篇（后端）：[后端 01 · M1 闭环：543 篇博客父子块增量入库、双通道检索拒答与 SSE 问答接口](/blog/posts/study-copilot-be-01-rag-ingest-and-sse/)
- 下一篇（后端）：[后端 03 · M3 实战：LangGraph 1.3 状态图、SQLite Checkpoint 重启续跑、HITL 审批与 LWW 幂等写闪卡](/blog/posts/study-copilot-be-03-langgraph-hitl-and-lww-sync/)
- 并行前端篇：[前端 02 · M2 工作台：多轮追问线程、改写过程透出、双精排切换与评测基线面板](/blog/posts/study-copilot-fe-02-multiturn-and-eval-panel/)
- 项目总览：[00 · 项目总览：Haolo Space AI 伴学导师实战](/blog/posts/study-copilot-00-overview/)
- 项目合集：[Haolo Space AI 伴学导师实战](/blog/study-copilot/)
- 理论深化：[③ 04 生产级 RAG](/blog/posts/agent-fullstack-roadmap-04-production-rag/) · [③ 12 Agent 评测与可观测](/blog/posts/agent-fullstack-roadmap-12-agent-eval-and-observability/)
