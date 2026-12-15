---
title: '前端 02 · 查询轨迹、诊断报告与可定位证据时间线'
published: 2026-12-01T09:25:00+08:00
updated: 2026-12-15T20:55:00+08:00
description: '拆解排障工作台的结果渲染与交互设计：把两轮查询轨迹、三态诊断报告与可点击定位的日志时间线串成可复核工作流，并做好无障碍焦点与防注入。'
tags: [前端, React, TypeScript, 可观测性, 无障碍]
category: AI日志排障实战
draft: false
---

> [!NOTE]
> [上一篇：前端 01 请求层与查询表单](/blog/posts/ai-log-workshop-fe-01-app-and-auth/) · [项目总览](/blog/posts/ai-log-workshop-00-overview/) · [对应后端 02](/blog/posts/ai-log-workshop-be-02-query-and-trace/) · [项目合集](/blog/ai-log-workshop/)

AI 排障工具能不能获得研发信任，关键不在界面多炫，而在**每句结论旁边都有可点击回看的原始证据，且系统老老实实交代查了什么、漏没漏日志、是不是降级回了规则**。前端第二篇聚焦结果区三块面板的交互设计与浏览器验收。

## 1. 三块核心面板的职责分工

工作台结果区分为「查询过程」「诊断报告」「日志时间线」三个互补视图，共同构成可复核闭环：

| 面板 | 数据来源 | 回答排查人的哪个问题 |
| --- | --- | --- |
| 查询过程（`steps`） | `result.steps[]` | 系统到底执行了几轮查询？时间窗、服务、关键词和关联 ID 对不对？有没有截断（`partial`）？ |
| 诊断报告（`finding`） | `result.finding` + `result.modelStatus` | 结论处于什么置信级别？是模型分析还是规则回退？直接原因和下一步查什么？ |
| 日志时间线（`logs`） | `result.logs[]` | 按时间顺序到底发生了什么？报告引用的证据原文长什么样？ |

所有时间统一通过 `Intl.DateTimeFormat("zh-CN", { hour12: false, ... })` 格式化显示，同时在 `<time>` 元素的 `dateTime` 与 `title` 属性保留后端原始 ISO 时间戳，兼顾人类扫读与精确排障复制。

## 2. 诚实展示三态报告与模型降级信号

前端绝不把「证据不足」或「模型回退」包装成确定结论：

1. **三态结论标签**：根据 `result.finding.status` 映射明确的视觉徽标与语义文案：

| 后端 `finding.status` | 界面徽标 | 排查人预期交互 | 对应演练场景 |
| --- | --- | --- | --- |
| `likely` | 初步定位 | 先读直接原因，再点击证据按钮跳看原文 | 创建订单返回 502 |
| `insufficient` | 证据不足 | 读已知症状与「下一步核查」中的缺口提示 | 只有网关 504 |
| `no_match` | 无匹配 | 回到左侧「查询过程」核对实际时间窗和筛选词 | 输入不存在的关键词 |

2. **分析来源透明提示**：报告顶部直接展示 `modelStatus` 的真实来源——`used` 显示「模型辅助分析」，`fallback` 显示「部分步骤使用规则回退」，`disabled` 显示「规则分析」。
3. **截断告警显式提示**：只要某一轮查询的 `step.partial` 为 `true`，该步骤卡片底部立即提示「查询已截断或部分日志被跳过」，提醒排查人缩小时间范围复查。

## 3. 证据按钮到日志行的联动定位与无障碍焦点

诊断报告里的每一枚证据按钮都绑定了 `finding.evidenceIds` 中的日志 ID。按钮展示对应的服务名与错误码（`entry?.service` + `entry?.code || entry?.level`），点击时触发 `showEvidence(id)`：

```ts
function showEvidence(id: string) {
  setSelected(id);
  const row = document.getElementById("log-" + id);
  row?.scrollIntoView({ block: "center", behavior: "smooth" });
  row?.focus({ preventScroll: true });
}
```

这里有三个容易被忽略的工程细节：
- **状态高亮与 DOM 滚动同步**：`selected` 状态驱动对应 `<li>` 添加 `.selected` 高亮边框；`scrollIntoView({ block: "center", behavior: "smooth" })` 将目标日志滚到视口中央，避免被顶部栏挡住。
- **程序化焦点迁移（无障碍）**：日志行 `<li id={"log-" + entry.id} tabIndex={-1}>` 设为可编程聚焦但不打断正常 Tab 顺序；调用 `focus({ preventScroll: true })` 让键盘用户和屏幕阅读器直接停在对应日志行上，同时避免浏览器瞬间跳动打断平滑滚动。
- **区域加载与异常语义**：工作区外层绑定 `aria-busy={busy}`，错误提示使用 `role="alert"`，查询等待提示使用 `role="status"`，保证异步状态切换对辅助技术可感知。

## 4. 日志纯文本渲染与窄屏阅读适配

线上日志里经常夹杂原始请求体、HTML 片段或异常堆栈。前端全程使用 React JSX 文本插值（绝不使用 `dangerouslySetInnerHTML`），保证任何日志消息都以纯文本展示，防止恶意日志触发前端 XSS。

布局上，大屏采用两列（左侧查询过程 + 右侧诊断报告）叠加底部通栏时间线；窄屏下三块面板按「表单 → 查询过程 → 诊断报告 → 日志时间线」顺序纵向流式排列，长日志消息配合 CSS 断词自动换行，不出现横向滚动条遮挡时间或级别标签。

## 浏览器端验收清单

- [ ] 运行默认 502 场景，分别点击 `INVENTORY_TIMEOUT` 与 `HTTP_502` 两枚证据按钮，页面平滑滚至对应日志行、高亮选中并移入键盘焦点，且两者属于同一 `traceId` 的不同服务。
- [ ] 核对时间线，确认同时间窗内另一条 `traceId` 不同的缓存超时日志未被混入。
- [ ] 运行「只有网关日志」504 场景，确认报告状态为「证据不足」，保留网关日志引用并清晰标出待查下游缺口。
- [ ] 构造无匹配关键词，确认显示「无匹配」与空日志提示，无报错崩溃。
- [ ] 将浏览器视口缩窄至移动端宽度，确认三块区域顺序可读、长日志自动换行且无水平溢出。

[回顾后端系列 · 后端 01](/blog/posts/ai-log-workshop-be-01-setup-and-sources/) · [返回项目合集](/blog/ai-log-workshop/) · [打开在线演练](https://haolo.cloud/ai-log-workbench/)
