---
title: '后端 04 · 多 Agent 分层归因评测、成本拆分与 v1→v3 协同调优'
published: 2026-12-23T22:20:00+08:00
updated: 2027-01-02T21:40:00+08:00
description: '攻克多 Agent 系统最棘手的归因与成本失控难题：建立 Planner/Sub-Agent/Critic/Synthesizer 四层归因评测体系与按角色拆分的成本账本，复盘 20 题深度研究集从 v1 到 v3 降本 71% 且质量升至 91% 的实测演进。'
tags: [后端, AgentStudio, Multi-Agent, Eval, 成本优化, Java, Spring Boot]
category: MultiAgent协同实战
draft: false
---

> [!NOTE]
> [上一篇：后端 03 并发调度、Critic 仲裁与熔断](/blog/posts/agent-studio-be-03-concurrency-critic-and-budget/) · [对应前端 03：证据溯源与成本看板](/blog/posts/agent-studio-fe-03-citation-diff-and-cost-view/) · [项目总览](/blog/posts/agent-studio-00-overview/) · [项目合集](/blog/agent-studio/) · [理论对照：③ 12 Agent 评测与可观测](/blog/posts/agent-fullstack-roadmap-12-agent-eval-and-observability/)

多 Agent 系统上线后，团队最常遇到的灵魂拷问有两个：

1. **「这份研究报告漏掉了数据库扩容风险，到底该改 Planner、改 Researcher、改 Critic，还是改 Synthesizer？」** —— 单看最终得分根本分不清锅在谁头上；
2. **「为什么跑一次研究要花 \$0.38、等 95 秒，老板问值不值怎么回答？」** —— 没有按角色拆开的账本，优化成本只能瞎砍。

这篇收官后端系列，给出 Multi-Agent 专属的 **四层归因评测模型**、**分角色成本账本**，以及 20 道真实研究课题的 **v1 → v2 → v3 协同调优实录**。

### 后端文件地图

| 类 / 文件 | 职责 |
| --- | --- |
| `db/migration/V3__role_cost_and_eval.sql` | 建立 `study_role_costs`（按角色汇总耗时与费用）与 `study_eval_results` 表 |
| `eval/RoleCostLedger.java` | 汇总每个角色（Planner/Researcher/Verifier/Critic/Synthesizer）的调用次数、Token、耗时与美元费用 |
| `eval/MultiAgentEvalRunner.java` | 四层归因评测引擎，支持对比「单 Agent 基线 vs 多 Agent 版本」 |

## 1. 四层归因指标：精准定位哪个角色掉链子

我们把一次多 Agent 研究从头到尾拆成四个独立可测的截面，每一层单独打分，绝不混为一谈：

| 评测层级 | 核心指标 | 计算方式与判定标准 | 偏低时的精准修法 |
| --- | --- | --- | --- |
| **第 1 层 · Planner** | **规划覆盖率（Plan Recall）** | 拆出的子任务是否覆盖标准清单要求的关键维度，且任务数 <= 6、无冗余拆分 | 优化 Planner 领域拆解模板与示例，收紧任务数上限 |
| **第 2 层 · Sub-Agent** | **子证据准确率（Evidence Precision）** | 黑板产物里的 `claims` 是否全部有真实 `evidenceRefs` 支撑，数值验算误差在容许范围内 | 检查对应角色的专属工具 Schema、输出截断或沙箱提示 |
| **第 3 层 · Critic** | **缺陷拦截率 vs 误杀率** | 在故意埋错的样本里能抓出多少真缺陷（Catch Rate），同时对合格稿件误打回比例（False Positive < 10%） | 把硬性引用/缺口检查下沉到 0 Token 规则预检，收紧 Critic 挑刺标准 |
| **第 4 层 · Synthesizer** | **成稿忠实度（Groundedness）** | 最终报告里有多少比例的论断能精确溯源回黑板证据、且未遗漏高优先级风险 | 禁止汇总阶段引入外部臆断，强化「无证据即标缺口」模板 |

```java
public record FourLayerScore(
        double planRecall,            // 0.0 ~ 1.0
        double subAgentPrecision,     // 0.0 ~ 1.0
        double criticCatchRate,       // 0.0 ~ 1.0
        double criticFalsePositive,   // 0.0 ~ 1.0（越低越好）
        double finalGroundedness,     // 0.0 ~ 1.0
        Map<String, RoleCost> costByRole
) {
    public record RoleCost(int calls, int promptTokens, int completionTokens, long latencyMs, double costUsd) {}
}
```

## 2. 按角色拆成本账本（`RoleCostLedger`）：把钱花在刀刃上

每个 Sub-Agent 调用模型网关返回后，`RoleCostLedger` 立刻按 `(study_id, role)` 原子累加 Token、耗时与美元费用。把账本打出来，往往第一眼就能抓出「高耗低产」的黑洞：

- **典型发现 1（上下文传话浪费）**：早期把完整工具对话传给下游时，`synthesizer` 单次 Prompt 高达 62K Token，占掉整场研究 **48%** 的费用；改成只读结构化黑板后，直接跌到 4.5K Token。
- **典型发现 2（全员用最贵旗舰模型）**：其实真正需要高阶推理能力的只有 `planner`、`verifier` 和 `synthesizer` 关键步；`researcher` 的摘要抽取和规则预检后的轻量 `critic` 核对完全可以经由模型网关路由到高性价比中等模型，质量几乎不掉，费用直接腰斩！

## 3. 真实协同迭代实录：20 题研究集 v1 → v3（含单 Agent 对照）

同样 20 道跨源架构调研题（每题包含 3~4 个技术维度 + 至少 1 项定量成本/性能计算 + 2 道刻意埋坑的冲突证据），先跑 **AgentDesk 单 Agent 基线**，再迭代三版 **AgentStudio Multi-Agent**：

| 方案与版本 | 综合忠实度 | 缺陷拦截率 | 平均总耗时 | 单次平均费用 | 归因发现与本轮工程改动 |
| --- | --- | --- | --- | --- | --- |
| **对照组 · 单 Agent（AgentDesk）** | 76% | 55% | 74s | \$0.14 | 串行执行慢；第 6 步后上下文过长，后半段漏核验数字且自我检查盲目肯定 |
| **Multi-Agent v1.0（全量传上下文 + 纯 LLM Critic）** | 72% | 75% | 95s | \$0.38 | **反面教材**：① 传原始聊天记录导致上下文爆炸更贵更慢；② Critic 误杀率 28%，频繁打回全量重跑 |
| **Multi-Agent v2.0（黑板隔离 + 并发层 + 定向返工）** | 88% | 85% | 52s | \$0.16 | ① 上线 `BlackboardStore` 结构化交接与独立短窗口；② 虚拟线程按层并发；③ Critic 仅定向打回责任子任务 |
| **Multi-Agent v3.0（规则预检 + 分层模型路由）** | **91%** | **92%** | **39s** | **\$0.11** | ① 引用与缺口校验下沉为 0 Token 规则预检（Critic 误杀率压至 6%）；② 模型网关按角色分层路由（主力模型管规划/验算/成稿，轻量模型管检索摘要），**比单 Agent 更快、更便宜且忠实度高 15 个百分点！** |

> [!IMPORTANT]
> 这组对照表就是对「**Multi-Agent 到底是不是过度设计**」最硬核的工程回答：粗暴堆角色（v1.0）确实比单 Agent 更差更贵；只有配上**上下文隔离、版本黑板、并发调度、规则+轻量 Critic 混合仲裁与分角色模型路由**，Multi-Agent 才能在**质量、速度和成本**三个维度全面胜出。

## 验收清单

- [ ] 对 20 题评测集运行 `MultiAgentEvalRunner`，验证输出包含四层独立得分与 5 个角色的费用拆解。
- [ ] 故意把 `researcher` 产出的 `evidenceRefs` 删空，确认第 2 层 `subAgentPrecision` 下降且第 3 层规则预检直接捕获，而非把锅模糊归到最终报告。
- [ ] 在模型网关配置分角色别名路由后重跑回归，核对 `study_role_costs` 中单次总费用显著下降且综合忠实度无退化。

---

> **后端 4 篇完结！** 接下来切到 React 19 前端 3 篇，把可编辑规划图、4 路并发泳道、单节点人工接管与证据溯源 Diff 完整做出来：
> [进入前端 01 · 可编辑规划图与多泳道并发流](/blog/posts/agent-studio-fe-01-plan-and-multilane-stream/) · [返回项目合集](/blog/agent-studio/)
