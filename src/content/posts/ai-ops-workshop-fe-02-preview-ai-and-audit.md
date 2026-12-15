---
title: '前端 02 · 六人预演对比、AI 建议应用与审计回溯交互'
published: 2026-11-28T09:25:00+08:00
updated: 2026-12-15T20:58:00+08:00
description: '实现六人投放预演与改前改后人群对比视图、两阶段可核对的 AI 建议应用流、模拟客户端实况查询，以及审核员审计面板的需求与提案追溯。'
tags: [前端, JavaScript, AI交互, 运营后台, 可视化]
category: AI运营投放实战
draft: false
---

> [!NOTE]
> [上一篇：前端 01 工作台骨架与表单](/blog/posts/ai-ops-workshop-fe-01-workbench-and-form/) · [项目总览](/blog/posts/ai-ops-workshop-00-overview/) · [对应后端 03](/blog/posts/ai-ops-workshop-be-03-ai-contract-and-eval/) · [项目合集](/blog/ai-ops-workshop/)

把配置表单做成「能存数据库」只是起点，真正让运营敢改规则、让审核员敢点发布的是四块辅助决策交互：**六人预演表、AI 提案两阶段应用与人群 Diff、模拟客户端实况预览、审计面板关联回溯**。前端第二篇把这四条交互链路串成完整闭环。

## 1. 六人预演表与命中/获胜双口径展示

点击「预演」或「对比改动」共用 `showPreview(withDiff)`：
- 统一向 `/api/preview` 或 `/api/compare` 提交当前表单 `config`、预演时点 `at` 以及 `excludeId: selected?.id`（编辑已有活动时不与自身已发布版本冲突）。
- 顶部摘要明确分开统计**「命中人数」**（`row.matched`）与**「预计获胜人数」**（`row.wouldWin`），一旦后端返回的 `data.conflicts.length > 0`，立即追加同优先级排期冲突警示。
- 表格逐行用 `document.createElement("tr")` + `textContent` 渲染每个用户的四列信息：用户 ID、是否命中、是否预计获胜、排除原因列表（无原因时显示 `—`），杜绝字符串拼 HTML 带来的 XSS 风险。

## 2. AI 建议的两阶段交互与 `before` 快照对比

AI 助手绝不能在拿到模型响应的瞬间直接覆盖运营正在编辑的表单。前端把 AI 辅助拆成**「先看建议与证据 → 手动点击应用 → 对比人群差异 → 人工保存」**四步：

1. **生成建议只读展示**：提交 `#assistant` 表单前，先清空旧 `proposal` 和展示区并隐藏「应用到表单」按钮。请求 `/api/ai/suggest` 成功后，把完整 `proposal`（含 `patch`、`evidence` 与待确认问题）以格式化 JSON 渲染到 `#suggestion`，再点亮 `#apply` 按钮。
2. **应用前自动拍下 `before` 快照**：运营核对证据后点击「应用到表单」，触发三件关键动作：

```js
$("apply").onclick = action(() => {
  before = read();
  fill(proposal.patch);
  appliedId = proposal.id;
  formChanged = true;
  return "已更新表单。可以先预演，再保存。";
});
```

   - 用 `before = read()` 留住应用前的表单配置，为后续人群 Diff 提供基线；
   - 只把 `proposal.patch` 里模型确认过的字段回填进表单，未提及或待确认字段保留原样等待人工核对；
   - 记录 `appliedId = proposal.id` 并置 `formChanged = true`，确保下次保存草稿时把本次提案 ID 传给后端挂入审计快照。

3. **一键对比人群变化**：点击「对比改动」调用 `showPreview(true)`（若未应用过 AI 建议则提示先应用），请求 `/api/compare` 后在摘要区直接展示 `delta.added` 与 `delta.removed`——例如最低版本从 `2.4.0` 提到 `2.5.0` 时，页面明确标出「移除 `u02`」。
4. **切换活动自动清空临时态**：在 `refresh()` 里切换活动或新建草稿时，同步清空 `before`、`proposal`、`appliedId`、预演表格和建议预览，防止把 A 活动的提案错误挂到 B 活动上。

## 3. 模拟客户端结果验证与素材跳转

工作台底部的「查看线上结果」直接请求 `GET /api/resolve?user=...&at=...`，用来对照「草稿预演」与「线上真实下发」的区别：
- 草稿尚未发布或仍在审核中时，选择 `u01` 点击查询，展示的仍然是已发布的「通用引导」；
- 审核员发布定向活动后再次查询，`u01` 变为定向教程并动态创建 `<a>` 链接「打开演练素材」指向 `result.path`，而 `u02` 仍看到通用引导；
- 审核员执行「下线」后再查 `u01`，立即回落为通用引导。

## 4. 审计面板的需求与提案回溯

每次 `refresh()` 加载选中活动时，前端同步请求 `GET /api/campaigns/:id/audit`，按修订号顺序渲染每一步变更记录（`#修订号 操作人 · 动作 · 状态`）。

当最新一条审计记录关联了 `proposal` 时，面板自动追加**「关联需求（`latest.brief`）」**与**「原始 AI 建议（`latest.proposal`）」**。审核员切号进来后，无需私聊问运营「这条规则谁提的」，在一个页面里就能并排核对三样东西：
1. 原始业务需求原文；
2. AI 提取的证据与待确认项；
3. 运营最终冻结提交的投放表单与六人预演结果。

## 浏览器端验收清单

- [ ] 将默认新草稿最低版本先改为 `2.4.0`，向 AI 发送完整需求并点击「生成建议」，界面显示 `patch.minAppVersion = "2.5.0"` 与原文证据「至少 2.5.0」，此时表单值尚未被改动。
- [ ] 点击「应用到表单」再点「对比改动」，摘要区明确标出预计获胜人群移除了 `u02`。
- [ ] 发送模糊需求「Link 2 教程，本周五下线」，建议区列出下线时间待确认项，表单原日期不被瞎改。
- [ ] 保存并提交审核后切换 `reviewer-local`，在审计区完整看到历史记录、关联原始需求与原始 AI 建议，并能在发布前后通过「查看线上结果」对比 `u01` 与 `u02` 的实际素材变化。

参考源码：[app.mjs](/blog/ai-ops-workshop/app.mjs)

[回顾后端系列 · 后端 01](/blog/posts/ai-ops-workshop-be-01-schema-and-rules/) · [返回项目合集](/blog/ai-ops-workshop/)
