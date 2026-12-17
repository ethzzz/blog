---
title: '前端 03 · 多轮调试台、双模型 A/B 对比、批量回归与质量趋势看板'
published: 2026-12-17T13:50:00+08:00
description: '拆解模型网关最复杂的前端模块：按项目隔离的多轮流式调试台、双模型并行 A/B 与原位重试、防原型污染的断言与性能阈值批量回归引擎，以及最近 10 批质量趋势与调度诊断视图。'
tags: [前端, 模型网关, React, AI评测, SSE, 状态机]
category: 模型网关实战
draft: false
---

> [!NOTE]
> [上一篇：前端 02 路由预览、成本与审计面](/blog/posts/model-gateway-fe-02-routing-cost-and-audit-ui/) · [项目总览](/blog/posts/model-gateway-00-overview/) · [对应后端 02](/blog/posts/model-gateway-be-02-proxy-and-smart-routing/) · [项目合集](/blog/model-gateway/)

模型网关前端最有工程含金量的部分不是常规配置表单，而是 **`src/features/playground/` 这一整套「调试 + A/B 对比 + 批量回归评测 + 质量趋势看板」工作台**，以及配套的 `activity/` 调用排障视图。前端收官篇拆解其中的状态机、竞态防护与评测规则引擎。

### 调试与评测模块地图

| 文件 | 职责 |
| --- | --- |
| `playgroundSession.ts` | 按项目 ID 隔离保存多轮对话、JSON 草稿、参数与活动 tab 的工作区状态模型 |
| `playgroundRequest.ts`、`playgroundTools.ts` | `/admin/playground` 流式/非流式执行器、TTFT 计时、工具调用片段聚合与 cURL 复现命令生成 |
| `PlaygroundPage.tsx`、`PlaygroundInspectors.tsx` | 多轮对话、双模型 A/B 对比、高级 JSON（三协议流式工具调用示例）与请求体预览 |
| `playgroundBatch.ts` | `matchesJson`、`checkResponse` 断言/性能阈值判定、`compareCaseRuns` 差值计算与 `executeCaseBatch` 调度器 |
| `ComparisonCases.tsx`、`ComparisonBatch.tsx`、`QualityBoard.tsx` | 回归用例管理、基线并排对比、批量执行/中途停止、批次复查与近 10 批质量趋势看板 |
| `activity/ActivityPage.tsx`、`CallTable.tsx` | 服务端筛选分页、TTFT/Fallback 标记、错误摘要与「调度决策」轨迹展开 |

## 1. 按项目隔离的会话工作区与并发取消防护

团队常常一边调项目 A 的客服提示词、一边切去项目 B 验代码生成。如果调试台只用一组扁平 state，切换项目就会互相覆盖甚至把旧项目的流式片段写进新项目。

前端用两层设计彻底解决：
1. **工作区状态提升到 `Console.tsx`**：`playgroundWorkspace` 用 `projects: Map<projectId, ...>` 按项目独立保存多轮历史与各模型的 JSON 草稿，切去「模型路由」改完配置再切回「调试台」，原对话上下文完好无损。
2. **切项目自动取消在途请求 + 路由防漂移**：切换项目或离开会话时，立即通过 `AbortController` 中止上一项目尚未结束的请求；发起单轮或重试请求时，同步携带当时的 `expectedTargets` 发给后端，如果路由目标已被改写，后端返回 `409 debug_route_changed` 提醒刷新路由后再试。
3. **失败/停止轮次原位重试**：对话里某条消息因上游超时失败或被用户按下停止，重试时复用该轮原始模型、参数与上下文，**原地更新该条回复**而不产生重复的用户消息；在双模型 A/B 对比中，则支持只重试失败的一侧并保留成功一侧的回答，同时提供每侧独立的 Bash cURL 复现命令。

## 2. 流式工具调用可视化与指标采集

高级 JSON 模式内置 OpenAI Chat Completions、OpenAI Responses 与 Anthropic Messages 三种协议的流式工具调用模板。`playgroundTools.ts` 在流式消费过程中把分散在多个 SSE chunk 里的函数名、参数碎片和相关事件实时聚合，与普通回答文本分开展示——调试 Agent 工具调用时，不用再肉眼去拼几十行被切碎的 JSON delta。

同时，每次运行都会采集并展示：HTTP 状态码、请求 ID、实际承接的上游供应商与模型、是否触发备选切换、完成状态（`success` / `error` / `stopped`），以及从发出请求到首段可见文本的真实 **TTFT**。

## 3. 断言规则与性能阈值的回归判定引擎（`playgroundBatch.ts`）

双模型对比调通一条典型提示词后，点击即可保存为项目的 A/B 回归用例（存入 SQLite，长回答保留前 16,000 字符），并把满意的一次运行设为「基线」。

为了让回归不只是肉眼看文案，用例支持配置两类自动检查规则，由 `checkResponse()` 在单次与批量运行后逐侧计算 `pass` / `fail` / `skip`：

1. **内容与结构断言（`kind: "assertion"`）**：
   - 区分大小写的关键词包含检查；
   - JSON 字段路径存在性与标量精确值检查（如 `items.0.name`）——其中 `matchesJson()` 遍历路径时强制使用 `Object.hasOwn(value, key)`，避免把原型链上的 `toString` / `constructor` 误判为合法字段；
   - 工具调用函数名精确匹配（核对 `toolCalls` 数组）。
2. **相对基线的性能退化阈值（`kind: "performance"`）**：
   - 分别校验总耗时、TTFT、总 Token 相对成功基线的增幅是否超过设定百分比（`(after - before) * 100 <= before * limit`）；
   - **严谨的 `skip` 语义**：当本次调用未成功时全部跳过检查；当缺少成功基线、指标缺失或基线值为 0 时，跳过对应增幅检查并在 UI 显示「—」，避免除以零或拿失败样本污染通过率统计。

## 4. 批量执行调度器与近 10 批质量趋势看板

展开「批量回归」多选用例一键运行时，`executeCaseBatch()` 平衡了稳定性与速度：
- **用例间顺序执行，单用例内 A/B 两侧并行**：既避免同时发出几十条并发把测试账号瞬间打满 `429`，又保证每条用例的双模型对比耗时减半；
- **可随时安全中断**：点击停止触发 `AbortSignal`，取消当前用例尚未完成的请求和所有后续用例，而已经跑完的用例结果仍持久化写回原用例，不白跑；
- **快照级批次复查与精准重跑**：每轮批量运行在启动瞬间冻结当时的规则与基线并留存批次历史。点击「复查」即可回到当时的现场核对；系统自动识别「新增失败」（任一侧从基线成功变为未成功，已停止与无结果不计入）与「规则未通过」用例，支持一键发起「**重跑新增失败**」或「**重跑规则未通过**」新建批次；
- **质量趋势看板（`QualityBoard.tsx`）**：汇总当前批次的模型成功率、断言通过率、性能退化率与耗时/TTFT/Token 均值，并展示该项目最近 10 个批次的趋势折线，点击任意历史批次即可下钻复查。

## 5. 调用诊断与「调度决策」排障视图

在 `src/features/activity/` 的调用记录页，前端接入服务端筛选与分页（按项目、模型别名、HTTP 状态码、是否触发 Fallback 过滤），清晰呈现输入/输出 Token 拆分、TTFT、估算费用与脱敏错误摘要。对于启用了智能自动调度的路由，展开单条记录的「调度决策」即可直接看到后端 02 留存的 24 小时样本时间、候选排序和各上游被排除原因，把线上路由排障变成一分钟自查。

## 浏览器端验收清单

- [ ] 在调试台同时为项目 A、B 各自输入多轮对话并切换页面后再切回，确认双方草稿独立保留；发送途中切换项目确认在途请求被中止。
- [ ] 跑通一次双模型 A/B 对比，验证可单独重试失败侧、复制复现 cURL 命令，并将该对比保存为回归用例且设为基线。
- [ ] 为用例添加关键词 + JSON 路径 + 耗时增幅阈值规则，勾选多条用例执行批量回归，中途测试停止再复跑，验证批次历史、新增失败筛选与质量趋势看板数值准确。
- [ ] 在「调用记录」按状态码与备选切换筛选，展开智能调度记录核对决策轨迹完整展示。

[回顾后端系列 · 后端 01](/blog/posts/model-gateway-be-01-foundation-and-auth/) · [返回项目合集](/blog/model-gateway/) · [浏览项目实践](/blog/projects/)
