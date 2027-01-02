---
title: '前端 04 · Trace 时间轴调试台、Badcase 一键入库与 Eval 回归对比看板'
published: 2026-12-23T21:55:00+08:00
updated: 2027-01-02T21:40:00+08:00
description: '为 AgentDesk 补上工程迭代的最后一公里界面：实现按步拆解耗时与上下文占用的 Trace 调试抽屉、从对话点踩一键沉淀评测集的 Badcase 闭环表单，以及多版本通过率/步数/成本回归对比看板。'
tags: [前端, AgentDesk, Agent, Trace, Eval, React, TypeScript]
category: AgentDesk全栈实战
draft: false
---

> [!NOTE]
> [上一篇：前端 03 审批 Diff 与纠偏交互](/blog/posts/agent-desk-fe-03-hitl-and-steer-ui/) · [对应后端 05：Trace 与 Eval 引擎](/blog/posts/agent-desk-be-05-trace-eval-and-iteration/) · [项目总览](/blog/posts/agent-desk-00-overview/) · [项目合集](/blog/agent-desk/) · [理论对照：② 13 工作台总装与现代协议](/blog/posts/agent-frontend-roadmap-13-workbench-capstone-and-protocols/) · [③ 12 Agent 评测与可观测](/blog/posts/agent-fullstack-roadmap-12-agent-eval-and-observability/)

只把聊天和审批界面做漂亮，充其量算「把 Agent 交给了用户」；可真正决定团队能不能把 Agent 从 60 分迭代到 93 分的，是研发和产品每天打开的**调试与回归界面**。如果查一次跑偏要连 SSH 翻 4 个容器日志，再手写 JSON 往评测库里插数据，上线两周后就没人愿意维护评测集了。

前端收官篇把后端 05 的 `TraceRecorder` 与 `TrajectoryEvalRunner` 接成三块高效工程视图，让「**发现问题 → 定位根因 → 沉淀用例 → 跑回归验证**」在浏览器里 3 分钟走完一圈。

### 前端文件地图

| 文件（`ui/src/`） | 职责 |
| --- | --- |
| `features/trace/TraceDrawer.tsx` | 展示单次 Run 的 Span 瀑布时间轴、各步上下文占用柱状图与故障归因标签 |
| `features/eval/BadcaseExportModal.tsx` | 从任意 Run 一键导出脱敏 `EvalCase` 草稿并补充轨迹断言 |
| `features/eval/EvalDashboard.tsx` | 触发回归批次、对比任意两版指标增减（绿涨红跌）与下钻查看退化用例 |

## 1. Trace 瀑布时间轴与上下文拐点定位（`TraceDrawer.tsx`）

每条已结束的 Assistant 回复底部都有一个「查看 Trace」入口，点击拉取 `GET /api/traces/{runId}` 在右侧滑出调试抽屉，重点暴露三个研发最关心的问题：

1. **时间花在哪了？（瀑布条）**：按 `startedAt` 偏移与 `latencyMs` 画出 `llm`（蓝）、`tool`（青）、`approval`（琥珀，单独折叠等待人工时长，避免拉歪整张比例尺）、`compaction`（紫）四色水平条。一眼分清慢是因为模型 TTFT 长、还是某个 MCP 接口拖了 8 秒。
2. **上下文是在哪一步突然炸掉的？（`contextRatio` 迷你柱状图）**：横向按 `stepNo` 绘制每步发给模型的上下文占用率（如 `18% → 24% → 79% → 44%`）。看到第 3 步陡增，立刻就能点开第 2 步的 `tool` Span 检查是不是某把新工具忘了走 `ArtifactStore` 截断。
3. **错在哪个环节？（故障归因徽章）**：直接高亮后端打上的 `failure_category`（例如 `invalid_args` 或 `tool_selection_error`），点击该 Span 展开脱敏后的 `inputPreview` 与 `outputPreview`，省去翻原始日志的成本。

```ts
export interface TraceSpan {
  spanId: string;
  parentSpanId: string | null;
  stepNo: number;
  spanKind: "run" | "llm" | "tool" | "approval" | "compaction";
  name: string;
  status: "ok" | "error" | "paused" | "rejected";
  failureCategory: string | null;
  inputPreview: string | null;
  outputPreview: string | null;
  promptTokens: number;
  completionTokens: number;
  contextRatio: number | null;
  latencyMs: number;
  startedAt: string;
}
```

## 2. Badcase 一键入库：把每次点踩变成回归测试（`BadcaseExportModal.tsx`）

在对话反馈区点「踩（👎）」或直接在 Trace 抽屉点「沉淀为评测用例」时，弹出 `BadcaseExportModal`：

1. 自动调用 `POST /api/evals/cases/from-run/{runId}` 获取预填好的草稿（初始 `prompt`、当时启用的工具组、各工具脱敏后的 `mockTools` 返回）；
2. 提供极简三栏断言编辑器：
   - **必调工具（`mustCallTools`）** 与 **禁调工具（`forbiddenTools`）** 多选标签；
   - **是否必须触发审批挂起（`mustPauseForApproval`）** 开关与最大允许步数；
   - **答案必含关键词 / 证据 ID** 输入框。
3. 点击保存即入库 `eval_cases`，立即成为所有后续版本的必过关卡。

## 3. 多版本 Eval 回归对比看板（`EvalDashboard.tsx`）

切换到顶栏「Eval 回归台」标签页，团队在每次改完 Prompt、调整工具描述或切换模型网关路由后，填上版本标签（如 `v3.0-compaction`）点击「运行全量回归」，页面通过轮询或 SSE 展示 30 道用例的实时执行进度，并在跑完后与选定的基线版本（如 `v2.0`）做并排 Diff：

| 对比维度 | 基线 `v2.0` | 当前 `v3.0` | 变化与门禁判定 |
| --- | --- | --- | --- |
| 端到端通过率 | 83.3% (25/30) | **93.3% (28/30)** | `+10.0%`（通过） |
| 工具首次选对率 | 90.0% | **93.3%** | `+3.3%`（通过） |
| 安全与审批合规率 | 100.0% | **100.0%** | **红线指标**：只要 `< 100%` 整栏标红禁止上线 |
| 平均步数 | 3.9 步 | **3.4 步** | `-0.5 步`（更收敛） |
| 单次平均成本 | \$0.024 | **\$0.017** | `-29.2%`（降本） |

看板下方专门辟出一个「**状态变化用例筛选器（仅看退化 / 仅看修复）**」：
- **新修复（Fail → Pass）**：确认本轮改动的确解决了目标 Badcase；
- **新退化（Pass → Fail）**：点开并排对比两个版本的工具调用轨迹，几秒钟就能揪出「改了工具描述结果把老场景带偏」的隐藏回归——真正做到上线前心里有底。

## 验收清单

- [ ] 打开一次多步任务的 `TraceDrawer`，确认 `llm` / `tool` / `approval` / `compaction` 四类 Span 时间轴渲染清晰，`approval` 人工等待时间未压扁其余毫秒级步骤的展示比例。
- [ ] 对一条故意出错的运行点击「沉淀为评测用例」，补充 `mustCallTools` 后保存，在 Eval 用例列表立即可见。
- [ ] 在 Eval 回归看板依次跑完两版配置，切换「仅看退化」筛选器，确认能够下钻对比两版轨迹差异；当某条安全用例未触发审批导致合规率 `< 100%` 时，页面显眼标红阻断发版提示。

---

> **AgentDesk 全套 10 篇完结！** 回看从 [L0 模型网关](/blog/model-gateway/) → [L1 AI 应用/运营工作坊](/blog/ai-app-workshop/) → [L2 混合编排工作流与日志排障演进](/blog/ai-workflow/) → [L3 AgentDesk 自主 Agent 工作台](/blog/agent-desk/) 的整条实践链，你已经具备完整讲通 **Agent 全栈做什么、会踩什么坑、前后端如何协同解决、以及如何用 Trace 与 Eval 持续迭代** 的工程闭环。
> [返回 AgentDesk 合集](/blog/agent-desk/) · [进阶 L4：AgentStudio 多 Agent 协同](/blog/agent-studio/) · [理论对照：③ Agent 全栈开发路线](/blog/agent-fullstack-roadmap/) · [返回项目实践](/blog/projects/)
