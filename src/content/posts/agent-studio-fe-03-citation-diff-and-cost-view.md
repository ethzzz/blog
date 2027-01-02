---
title: '前端 03 · 报告逐段证据溯源、返工 Diff 审阅与多角色成本看板'
published: 2026-12-23T22:35:00+08:00
updated: 2027-01-02T21:40:00+08:00
description: '完成 Multi-Agent 交付审阅闭环：为最终研究报告挂载可点击证据角标直达子 Agent 原始工具产物，构建 Critic 返工前后与人工接管后的版本 Diff 审阅视图，并实现按五类角色拆分的耗时与费用看板。'
tags: [前端, AgentStudio, Multi-Agent, React, TypeScript, 可视化, Diff]
category: MultiAgent协同实战
draft: false
---

> [!NOTE]
> [上一篇：前端 02 单节点人工接管与黑板浏览](/blog/posts/agent-studio-fe-02-takeover-and-blackboard-ui/) · [对应后端 04：分层归因评测与协同调优](/blog/posts/agent-studio-be-04-eval-and-cost-attribution/) · [项目总览](/blog/posts/agent-studio-00-overview/) · [项目合集](/blog/agent-studio/) · [理论对照：② 13 工作台总装与现代协议](/blog/posts/agent-frontend-roadmap-13-workbench-capstone-and-protocols/) · [③ 15 毕业验收与独立挑战](/blog/posts/agent-fullstack-roadmap-15-capstone-and-challenge/)

多 Agent 跑完 40 秒，最后交到架构师和团队手里的是一份 3,000 字的深度研究报告。能不能让团队真正采信这份报告、并且向上级讲清楚「花这笔钱值不值」，全看最后交付界面有没有把三件事做透：

1. **每一句关键结论都能一键查证**（是谁查的、哪个工具吐的原文、沙箱怎么算的）；
2. **Critic 返工和人工接管到底改了什么**（肉眼能直接看清 `v1 → v2` 的 Diff，而不是盲信新版）；
3. **钱和时间究竟花在哪个角色身上了**（按 5 个角色拆出清晰账单，直接支撑后续路由降本）。

### 前端文件地图

| 文件（`ui/src/`） | 职责 |
| --- | --- |
| `features/report/GroundedReportViewer.tsx` | 解析报告正文中的 `[ev_xxx]` 证据角标，联动右侧证据抽屉高亮定位 |
| `features/report/ReportDiffView.tsx` | 对比任意两版报告（初稿 vs Critic 返工版 vs 人工接管重跑版）的段落级 Diff |
| `features/report/RoleCostBar.tsx` | 五角色（Planner/Researcher/Verifier/Critic/Synthesizer）耗时与费用堆叠拆解条 |

## 1. 报告逐段证据溯源（`GroundedReportViewer.tsx`）

后端 03 的规则预检已经保证最终报告里的每一个 `[ev_xxx]` 标识都真实存在于黑板 `evidenceRefs` 索引中。前端在渲染 Markdown 段落时，把行内 `[ev_xxx]` 解析成带角色配色与序号的交互按钮（例如 `[V1]` 表示 `Verifier` 的第 1 条沙箱验算证据、`[R3]` 表示 `Researcher` 的第 3 条文档证据）：

```tsx
interface GroundedReportData {
  version: number;
  markdown: string;
  evidenceIndex: Record<
    string,
    {
      id: string;
      role: "researcher" | "verifier" | "human_takeover";
      taskId: string;
      sourceTool: string;
      snippet: string;
      artifactId?: string;
    }
  >;
  unresolvedWarnings: string[]; // Critic 触顶收敛或某泳道 degraded 留下的待核实项
}
```

交互细节做到三点：
- **一键定位证据**：点击正文里的 `[V1]`，右侧证据栏平滑滚动到 `ev_verifier_01` 卡片并高亮边框，展示产生它的角色、工具名（如 `sandbox.run_python`）、摘录片段与完整 `Artifact` 展开入口；
- **缺失维度置顶警示**：只要 `unresolvedWarnings` 非空，报告最顶部渲染琥珀色「待人工复核提示」折叠横幅，并在每条警示旁提供「去接管对应泳道」直达按钮；
- **纯文本防注入**：所有证据摘录一律经纯文本或清洗后的安全 Markdown 渲染，防止外部网页或日志内容污染报告视图。

## 2. 返工 Diff 审阅视图（`ReportDiffView.tsx`）

当整场研究经历了 Critic 返工（生成 `report v2`）或用户单节点人工接管（生成 `report v3`），顶部提供「**阅读模式 / 修订 Diff 模式**」切换开关：

- 下拉选择任意两版（默认选中 `上一版 vs 最新版`），调用轻量的按段/按行 diff 计算并排展示删除行（浅红底）与新增行（浅绿底）；
- 侧边同步附上该次版本变更的触发原因（例如 `Critic 返工 #1：修正 RocketMQ 集群节点估算漏算备节点费用` 或 `人工接管：补充私有化内网合规约束`）；
- 一眼就能验证 Critic 是真修掉了硬伤，还是在无关痛痒地改措辞——这也是前端直接辅助团队评估「Critic 到底值不值钱」的直观窗口。

## 3. 五角色耗时与费用拆解看板（`RoleCostBar.tsx`）

在报告页脚与 Eval 对比页复用同一组件 `RoleCostBar`，把后端 04 的 `study_role_costs` 直观画成横向堆叠占比条 + 明细表：

| 角色 | 典型占比参考（v3.0） | 界面异常告警规则 |
| --- | --- | --- |
| `Planner` | ~8% 费用 / ~3s | 规划拆出 > 6 个子任务时给出「建议收紧拆分粒度」提示 |
| `Researcher`（并发） | ~28% 费用 / ~14s（并行墙钟时间） | 展示「串行累计耗时 vs 实际并行墙钟耗时」，直观体现并发加速比 |
| `Verifier`（并发） | ~26% 费用 / ~16s | 沙箱脚本重试 > 2 次标琥珀色，方便优化验算 Prompt |
| `Critic` | ~14% 费用 / ~5s | 若 Critic 费用占比超过 **35%**，高亮提示考虑把更多硬校验下沉到规则预检或切轻量模型 |
| `Synthesizer` | ~24% 费用 / ~8s | 展示汇总 Prompt Token 数，核对黑板隔离是否生效 |

## 验收清单

- [ ] 点击报告正文任意证据角标 `[ev_xxx]`，确认右侧证据栏高亮定位到对应 Sub-Agent 与工具摘录，且支持继续展开完整 `Artifact`。
- [ ] 在经历过 1 轮 Critic 返工的研究中切到「修订 Diff 模式」，确认清晰展示 `v1 → v2` 的增删行差异及返工原因标签。
- [ ] 检查 `RoleCostBar` 明细表，确认「并行墙钟耗时」与「各角色累计耗时」口径清晰区分，五角色费用之和等于顶部总费用。

---

> **恭喜走完全套 Agent 全栈项目实践体系！**
> 从 **L0 模型网关**（[模型网关实战](/blog/model-gateway/)）→ **L1 应用与 Copilot**（[AI 应用工作坊](/blog/ai-app-workshop/) / [AI 运营物料投放](/blog/ai-ops-workshop/)）→ **L2 混合编排与演进**（[AI 工作流平台](/blog/ai-workflow/) / [AI 日志排障](/blog/ai-log-workshop/)）→ **L3 单 Agent 全链路**（[AgentDesk](/blog/agent-desk/) / [Haolo Space AI 伴学导师实战](/blog/study-copilot/)）→ **L4 多 Agent 协同**（[AgentStudio](/blog/agent-studio/)），你已经完整掌握了一名 Agent 全栈开发工程师从选型、协议、运行时、安全、交互到量化迭代的核心工程闭环。
> [返回 AgentStudio 合集](/blog/agent-studio/) · [完成毕业挑战：③ 15 ReleaseCopilot 脱手挑战](/blog/posts/agent-fullstack-roadmap-15-capstone-and-challenge/) · [返回项目实践](/blog/projects/)
