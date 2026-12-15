---
title: "AI Agent 前端实战总览：从核心机制到工程实战"
published: 2026-12-14T09:00:00+08:00
description: "照着 AI Agent 前端 JD 长的课：流式链路 → 对话状态 → 过程可视化 → 编排画布与性能，每节都停在「能跑出问题」和「能证明改对了」之间。"
tags: ["AI Agent", "前端", "SSE", "学习路线"]
category: "AI Agent前端学习路线"
draft: false
---

> [!NOTE]
> 照着 AI Agent 前端 JD 长的课：流式链路 → 对话状态 → 过程可视化 → 编排画布与性能，每节都停在「能跑出问题」和「能证明改对了」之间。

> [!TIP]
> 本路线共 **12 个实战章节**（预计总计约 **557 分钟**），并与 [NoteLab C 端分栏阅读器](https://haolo.cloud/learn/languages/agent-frontend) 双向同步：你可以在博客连贯阅读，也可以在 NoteLab 中打卡学习状态、记笔记并完成每节 4 道随堂自测。

---

## 一、四阶段能力目标

| 阶段 | 章节数 | 过关验收目标 |
|---|---|---|
| 阶段 1 · 流式链路 | 3 节 | 把「服务端一次性算完再返回」换成「边算边到」：自己解析 SSE 帧、处理半包与多字节字符、把 token 到屏幕的链路做成批量提交，并且能在取消、重连、断点续写这些真实事故里不丢不重。 |
| 阶段 2 · 对话状态建模 | 3 节 | 把「一个 messages 数组 + 一个 loading 布尔」升级成能支撑多轮、多会话、并发流的状态模型：消息拆成 part、会话各自一台状态机、订阅粒度细到单条消息，让流式高频写入不再拖垮整棵树。 |
| 阶段 3 · 过程可视化 | 3 节 | 把 Agent 的中间状态做成一等公民：思考、工具调用、检索结果各有自己的事件与渲染器，用户能看懂它在做什么、为什么这么做，也能在关键节点中断或批准。 |
| 阶段 4 · 编排画布与性能 | 3 节 | 把「拖拽式工作流设计器」拆成三件可验证的事：坐标与命中测试、节点图与撤销、长列表与渲染调度；并用性能预算与流式 E2E 让这些优化有数可依。 |

---

## 二、完整章节索引

| 序号 | 章节主题 | 所属阶段 | 预计耗时 |
| :---: | --- | --- | :---: |
| 01 | [SSE 不是 EventSource：用 fetch + ReadableStream 手搓一条可靠的流](/blog/posts/agent-frontend-roadmap-01-sse-fetch-readable-stream/) | 流式链路 | 约 50 分钟 |
| 02 | [增量渲染：token 到屏幕之间要过几道闸](/blog/posts/agent-frontend-roadmap-02-incremental-rendering/) | 流式链路 | 约 48 分钟 |
| 03 | [竞态、取消与断点续写：让一条流只属于一个请求](/blog/posts/agent-frontend-roadmap-03-race-cancel-and-resume/) | 流式链路 | 约 45 分钟 |
| 04 | [消息模型：把一条消息拆成 part，而不是一坨字符串](/blog/posts/agent-frontend-roadmap-04-message-parts-model/) | 对话状态建模 | 约 46 分钟 |
| 05 | [会话各自一台状态机：多会话并发流怎么不串味](/blog/posts/agent-frontend-roadmap-05-session-state-machine/) | 对话状态建模 | 约 45 分钟 |
| 06 | [订阅粒度：为什么你的流式一卡一卡](/blog/posts/agent-frontend-roadmap-06-subscription-granularity/) | 对话状态建模 | 约 47 分钟 |
| 07 | [事件协议：别把过程塞进正文](/blog/posts/agent-frontend-roadmap-07-agent-event-protocol/) | 过程可视化 | 约 44 分钟 |
| 08 | [工具卡片：JSON Schema 到表单，结果到渲染器](/blog/posts/agent-frontend-roadmap-08-tool-cards-and-schema/) | 过程可视化 | 约 46 分钟 |
| 09 | [信任与控制：中断、批准、耗时与归因](/blog/posts/agent-frontend-roadmap-09-trust-approval-and-control/) | 过程可视化 | 约 45 分钟 |
| 10 | [画布地基：三层坐标、缩放平移与命中测试](/blog/posts/agent-frontend-roadmap-10-canvas-coords-and-hittest/) | 编排画布与性能 | 约 46 分钟 |
| 11 | [节点图与撤销：环检测、类型校验、命令模式](/blog/posts/agent-frontend-roadmap-11-node-graph-and-undo/) | 编排画布与性能 | 约 47 分钟 |
| 12 | [长列表与渲染调度：把 1000 条消息做顺](/blog/posts/agent-frontend-roadmap-12-long-list-and-scheduling/) | 编排画布与性能 | 约 48 分钟 |

---

## 三、推荐学习节奏

1. **先看事故再学概念**：每章开头都给出真实会报错或踩坑的场景，先理解「为什么需要这个机制」，再读原理。
2. **完整示例亲手跑一遍**：把每章「完整示例代码」复制到本地运行，再按「动手任务」刻意制造一次错误并亲手修好。
3. **随堂测验检验盲区**：读完后前往 [NoteLab 交互学习页](https://haolo.cloud/learn/languages/agent-frontend) 完成本节 4 道自测题并标记「已完成」，系统会自动同步学习进度。

👉 从第一章开始：[01 · SSE 不是 EventSource：用 fetch + ReadableStream 手搓一条可靠的流](/blog/posts/agent-frontend-roadmap-01-sse-fetch-readable-stream/)
