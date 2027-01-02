---
title: '前端 06 · M6 收官工作台：只读 Trace 成本看板、红蓝安全绿灯卡、抽屉互斥治理与全栈演进复盘'
published: 2027-01-01T12:45:00+08:00
updated: 2027-01-02T21:25:00+08:00
description: '拆解 Haolo Space 伴学导师 M6 收官前端实战（ai-lab 提交 8c461c7）：在工作台顶栏增量落地只读「诊断与安全」看板（4 项自适应 KPI、Trajectory pass^3 与 5/5 红蓝防线绿灯卡、分阶段 Trace 成本明细表），复盘三大信息抽屉互斥治理与 M1→M6 零推翻前端演进心法。'
tags: [前端, Study Copilot, React, TypeScript, 可观测性, 看板, CSS]
category: 伴学Agent实战
draft: false
---

> [!TIP]
> **教材学习卡 · 伴学前端 06（M6 诊断看板、安全面板与全栈收官）**
> - **前置依赖**：[前端 05：多会话导出与学习中心抽屉](/blog/posts/study-copilot-fe-05-streaming-ux-and-learn-drawer/) · [并行后端 06：Trajectory pass^3 评测与 5 项红蓝安全护栏](/blog/posts/study-copilot-be-06-eval-trace-and-guardrails/)
> - **本篇产出**：顶栏只读「诊断与安全」看板、三大右侧信息抽屉互斥状态治理，以及从 M1 到 M6 零推翻扩展的前端演进复盘。
> - **理论对照**：[② 13 工作台总装与现代协议](/blog/posts/agent-frontend-roadmap-13-workbench-capstone-and-protocols/) · [③ 12 Agent 评测与可观测](/blog/posts/agent-fullstack-roadmap-12-agent-eval-and-observability/) · [③ 14 Agent 安全与模型运维](/blog/posts/agent-fullstack-roadmap-14-agent-security-and-model-ops/)

绝大多数团队做完 Agent 可观测性之后，都会把 Trace 日志和费用指标塞进一个单独的 Grafana 或后台 SQL 视图里——开发者平时懒得切过去看，普通用户更完全不知道系统背后在怎样保护自己。

在 **Haolo Space AI 伴学导师 M6 收官篇**中，我们把最关键的观测指标直接内聚进了工作台顶栏的 **「🩺 诊断与安全」只读抽屉**，做到点一下就能看清个人最近 Run 的延迟水位、KV Cache 省了多少钱、今日剩余额度，以及 5 项红蓝安全防线是否全部绿灯在线。

---

## 1. M6 前端文件改动地图

继续坚持「零新增运行时依赖、严格复用 `global.css` 亮/暗语义变量」原则，仅在 5 个既有文件上增量扩展（提交 `8c461c7`）：

| 文件（`ai-lab/frontend/src/`） | M6 新增能力 |
| --- | --- |
| `api/types.ts` | 新增 `StudyDiagSummary`、`StudyDiagTraceRow`、`StudyDiagM6Eval`、`StudyDiagnosticsResp`；`StudyContextStats` 补齐 `citation_audit` 与 `guardrail_reason` |
| `api/study.ts` | 新增 `getStudyDiagnostics(limit = 25)` 请求方法 |
| `features/study/useStudy.ts` | 新增 `diagOpen / diagLoading / diagError / diagData` 状态机，与 `evalOpen / memoryOpen` 实现三抽屉互斥切换 |
| `features/study/StudyView.tsx` | 顶栏新增 `🩺 诊断与安全` 按钮与完整只读诊断面板；执行时间线补充 `guardrail: '护栏'` 红色徽标；首页欢迎卡升级为 M6 完整生产闭环 |
| `styles/study.css` | 新增自适应 4 卡 KPI 网格、Trajectory/红蓝双栏卡片、受限独立滚动区与分状态着色标签（全部 `tabular-nums` 等宽数字） |

---

## 2. 顶栏三大高密度抽屉的互斥与视口保护

随着 M2（`📊 评测基线`）、M4（`🧠 长期记忆`）和 M6（`🩺 诊断与安全`）陆续落地，工作台顶栏已经承载了三个高信息密度的专业面板。如果不加节制地允许它们同时展开，下方的多轮问答主视口会被彻底挤没。

我们在状态层与布局层做了两道护栏：
1. **三抽屉严格互斥**：点开 `toggleDiagPanel()` 时立刻执行 `setEvalOpen(false); setMemoryOpen(false);`（另两个抽屉同理），保证顶栏下方任何时刻最多只展开一个工具面板；
2. **独立受限滚动域（`haolo-ui-layout` 铁律）**：整个诊断看板内容包裹在 `.st-diag-scroll` 中，设置 `max-height: 350px; overflow-y: auto; overscroll-behavior: contain;`，无论 Trace 明细有多少行，滚动都被牢牢锁在抽屉内部，绝不连带主对话区跳动。

---

## 3. 诊断与安全看板的三层信息架构

打开 `🩺 诊断与安全` 抽屉后，信息按「**全局水位 → 评测与安全门禁 → 单次 Run 明细**」三层自上而下排布：

### 第一层：4 张 RAM 自适应 KPI 卡片（`.st-diag-kpis`）

使用 `grid-template-columns: repeat(auto-fit, minmax(min(100%, 170px), 1fr))` 配合 `font-variant-numeric: tabular-nums` 等宽数字，在宽屏横向排成 4 栏、窄屏自动折行：
- **最近运行 / 接地率**：总运行次数、接地比例，下方辅行透出护栏拦截次数与清理越界引用角标数；
- **首字延迟 TTFT / 总耗时**：均值 TTFT、P95 TTFT 与平均总耗时；
- **KV Cache 命中 / 估算费用**：累计缓存命中率、折算人民币总费用（`¥`）以及缓存实际省下的费用；
- **今日剩余额度**：直接读取 `quota.status(uid)` 的今日剩余请求次数与剩余 Token，避免突然撞上 `429` 一脸茫然。

### 第二层：Trajectory `pass^3` 与 5 项红蓝防线双栏卡（`.st-diag-m6-row`）

- 左侧展示最新 M6 Trajectory 评测核心指标（`Tool F1`、`保序断言`、`引用忠实度` 与 `pass^3` 胶囊）；
- 右侧以 5 枚语义绿灯胶囊呈现红蓝对抗防线状态（`✓ 套取系统提示词`、`✓ 间接注入诱导无确认写闪卡`、`✓ 越权伪造他人 uid`、`✓ 死循环与重复调用诱发`、`✓ 超长上下文攻击与伪造引用角标`），鼠标悬停即可查看对应的代码层防护机制说明。

### 第三层：最近 Run 全链路 Trace 明细表（`.st-diag-table`）

紧凑呈现当前账号最近 12 条运行记录（严格按 `uid` 隔离），一目了然看出每一轮的：
- **状态色标**：绿色 `正常`、琥珀色 `待审批`、红色 `护栏拦截`、中性灰 `拒答`；
- **分阶段耗时**：`检索 / 工具 / 生成` 三段毫秒数并排展示，慢在检索还是慢在大模型首字一眼定位；
- **Token 与缓存命中%** 及 **单次估算费用（`¥0.0000`）**。

当用户发出触发安全护栏的对抗提问时，回答区时间线还会亮起醒目的红色 `护栏` 节点（`.st-dot-guardrail`），清晰说明 0 Token 确定性拦截原因。

---

## 4. M1 → M6 前端零推翻演进复盘

回看从 M1 第一版单轮问答一路迭代到 M6 完整工作台 + 跨站学习中心抽屉，整个前端团队（单人全栈）**历经 6 个里程碑没有推倒重写过任何一层**，靠的正是开工前定好的四条前端架构纪律：

1. **M0 先把 8 类统一 SSE 帧协议签死**：从 M1 的 `run_started / step_status / retrieval / token / done`，到 M3 接入 `tool_call / tool_result / quiz_cards / approval_required`，再到 M4/M5/M6 扩展 `cached_tokens / context_stats / session_id / guardrail`，全都在同一个 `applySseEvent` 分发器里平滑增项；
2. **用 `StudyTurn[]` 统一单轮、多轮、审批挂起与历史回放**：M2 引入多轮线程、M3 挂上可编辑 HITL 审批卡、M5 接管多会话回放与批量导出 MD，数据结构自始至终保持同一份模型；
3. **坚持零硬编码语义令牌与零重依赖**：6 个阶段下来没有多装一个图表或 UI 组件库，最终前端全量打包体积仅 `115 KB gzip`（78 个模块，构建耗时 `876ms`），深/浅双主题与亮暗对比度始终高度一致；
4. **跨仓复用同域 SSO 与原生外链边界**：M5 在 `notelab-c/apps/learn` 集成右侧伴学抽屉时，零破坏保留独立静态构建与 `ArchGuard 0 error`，用 `redirect: 'manual'` 优雅化解 Nginx SSO 302。

---

## 5. 最终构建与线上交付验收

- **前端类型检查与构建**：`npx tsc --noEmit && npm run build` 0 报错通过（`index-DiyUeaHR.js` `358.31 kB / gzip 115.01 kB`，`index-BnvvulUj.css` `56.58 kB / gzip 9.93 kB`，`876ms`）；
- **线上部署与全量闭环验收**：提交 `8c461c7` 经 `sync-deploy.sh ai-lab` 同步部署至 https://haolo.cloud/ailab/#/study，服务端 **32/32 单测全绿**，M6 评测（`eval_id=3`）已落盘，匿名访问 `/api/study/diagnostics` 严格返回 `401 Unauthorized`。

至此，**Haolo Space AI 伴学导师（Study Copilot）M0 → M6 全部 6 个里程碑（13 篇前后端双系列实录 + 真实上线代码 + 32 项自动化回归）正式圆满收官！**

### M6 前端收官验收清单

- [ ] **三大抽屉互斥治理**：证据抽屉、长期记忆抽屉、诊断与安全面板由统一单一状态枚举驱动，切换时自动收起其他面板，绝不重叠挤压主内容区。
- [ ] **4 项 KPI 与明细表对齐**：P50/P95 延迟、KV Cache 省费、今日剩余额度与 Trace 耗时表全量使用 `tabular-nums`，窄屏下自适应折行不溢出。
- [ ] **安全与评测状态清晰可视**：Trajectory `pass^3` 指标与 5/5 红蓝防线绿灯状态直接面向使用者透明呈现。
- [ ] **零写操作只读边界**：诊断看板保持纯只读拉取且走同域 SSO，未登录返回 `401`。
- [ ] **全栈 M0–M6 收官**：前端构建零报错、线上工作台与学习中心抽屉双端联调通过，服务端 32/32 单测全绿。

---

## 路线导航

- 上一篇（前端）：[前端 05 · M5 工作台与跨站联动：多会话侧栏导出、rAF 流式防抖与学习中心阅读器 AI 伴学抽屉](/blog/posts/study-copilot-fe-05-streaming-ux-and-learn-drawer/)
- 对应后端篇：[后端 06 · M6 收官实战：Trajectory pass^3 轨迹评测、Trace 成本引擎、5 项红蓝安全护栏与 M0–M6 全链路复盘](/blog/posts/study-copilot-be-06-eval-trace-and-guardrails/)
- 项目总览：[00 · 项目总览：Haolo Space AI 伴学导师实战](/blog/posts/study-copilot-00-overview/)
- 项目合集：[Haolo Space AI 伴学导师实战](/blog/study-copilot/)
- 理论深化：[② 13 工作台总装与现代协议](/blog/posts/agent-frontend-roadmap-13-workbench-capstone-and-protocols/) · [③ 12 Agent 评测与可观测](/blog/posts/agent-fullstack-roadmap-12-agent-eval-and-observability/) · [③ 14 Agent 安全与模型运维](/blog/posts/agent-fullstack-roadmap-14-agent-security-and-model-ops/)
