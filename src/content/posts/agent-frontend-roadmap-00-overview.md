---
title: "AI Agent 前端实战总览：从流式机制、状态机到现代协议工作台"
published: 2026-12-14T09:00:00+08:00
updated: 2027-01-02
description: "AI 与 Agent 三阶体系第 ② 站总览：13 个实战章节 + 全书排雷速查附录，覆盖 SSE 流式链路、多会话状态机、过程可视化、编排画布性能治理、现代协议对照（AG-UI / Vercel AI SDK / MCP Apps）与工作台总装验收。"
tags: ["AI Agent", "前端", "SSE", "学习路线", "版本基线"]
category: "AI Agent前端学习路线"
draft: false
---

> [!NOTE]
> **全路线定位（AI 与 Agent 三阶体系 · 第 ② 站）**：
> 面向想把「简单聊天气泡」打磨成**企业级高响应 Agent 工作台**的前端与全栈工程师。全路线按「**流式链路 → 对话状态建模 → 过程可视化与审批 → 编排画布与性能 → 工作台总装与现代协议生态**」编排为 **5 阶段 13 章 + 速查附录**，每章都遵循「真实事故场景 → 底层原理 → 逐行代码 → 选型对照 → 可跑示例 → 验收清单 → 动手任务」。

> [!TIP]
> 本路线与 [Haolo Space 交互学习中心](https://haolo.cloud/learn/languages/agent-frontend) 双向同步：你可以在博客连贯精读，也可以前往学习中心打卡进度、记笔记并完成每节 4 道随堂自测。

---

## 一、按背景选起点 & 与 ①/③ 路线的衔接

| 你的当前基础 | 推荐起跳位置 | 本阶段通关标志 |
| --- | --- | --- |
| **刚完成 [① AI 应用开发](/blog/ai-app-roadmap/)** | 直接从 [01 · SSE 不是 EventSource](/blog/posts/agent-frontend-roadmap-01-sse-fetch-readable-stream/) 顺读 | 把单轮简单流式升级为抗半包、可并发多会话、带工具卡与审批的工业级前端 |
| **资深 React/TS 前端，刚切入 AI 产品** | 速过 `01–03` 流式地基 → **精读 `04–09`（Message Parts / 状态机 / 订阅粒度 / 工具卡与审批）**与 `13` 协议总装 | 一眼定位流式掉帧、旧请求串台与审批交互失控根因 |
| **做工作流 / 节点编排平台** | 重点精读 `10–12`（三层画布坐标、DAG 环检测与撤销、千条长列表调度）+ [L2 AI 工作流实战](/blog/ai-workflow/) | 掌握画布缩放命中测试、命令模式撤销与性能预算度量 |

---

## 二、2026–2027 前端 Agent 技术与协议基线

| 层面 | 本路线对齐基线 | 核心选型要点 |
| --- | --- | --- |
| **框架与语言** | **React 19 + TypeScript 5.x** | 严控订阅粒度与稳定回调，配合 `requestAnimationFrame` 批提交避免 60fps 掉帧 |
| **流式传输** | **原生 `fetch` + `ReadableStream` + `TextDecoder({ stream: true })` + `AbortController`** | 彻底放弃只能 GET 且无法带鉴权头的 `EventSource`；流结束以业务帧为准而非 TCP 关闭 |
| **状态管理** | **按会话独立 FSM + 规范化 `Message Parts` + 细粒度 Selector（Zustand / 外部 Store）** | 拒绝把所有过程塞进单条 `content: string` 与单个全局 `loading` 布尔 |
| **现代交互协议** | **标准自定义 SSE / AG-UI 开放协议 / Vercel AI SDK `UIMessage` / MCP Apps（`SEP-1865`）** | 第 13 章完整对照三大现代协议与沙箱 `iframe` Artifact 渲染，打通行业主流生态 |

---

## 三、五阶段完整章节索引（共 13 章 + 附录）

| 序号 | 章节主题 | 所属阶段 | 预计耗时 |
| :---: | --- | --- | :---: |
| 01 | [SSE 不是 EventSource：用 fetch + ReadableStream 手搓一条可靠的流](/blog/posts/agent-frontend-roadmap-01-sse-fetch-readable-stream/) | 阶段 1 · 流式链路 | 约 50 分钟 |
| 02 | [增量渲染：token 到屏幕之间要过几道闸](/blog/posts/agent-frontend-roadmap-02-incremental-rendering/) | 阶段 1 · 流式链路 | 约 48 分钟 |
| 03 | [竞态、取消与断点续写：让一条流只属于一个请求](/blog/posts/agent-frontend-roadmap-03-race-cancel-and-resume/) | 阶段 1 · 流式链路 | 约 45 分钟 |
| 04 | [消息模型：把一条消息拆成 part，而不是一坨字符串](/blog/posts/agent-frontend-roadmap-04-message-parts-model/) | 阶段 2 · 对话状态建模 | 约 46 分钟 |
| 05 | [会话各自一台状态机：多会话并发流怎么不串味](/blog/posts/agent-frontend-roadmap-05-session-state-machine/) | 阶段 2 · 对话状态建模 | 约 45 分钟 |
| 06 | [订阅粒度：为什么你的流式一卡一卡](/blog/posts/agent-frontend-roadmap-06-subscription-granularity/) | 阶段 2 · 对话状态建模 | 约 47 分钟 |
| 07 | [事件协议：别把过程塞进正文](/blog/posts/agent-frontend-roadmap-07-agent-event-protocol/) | 阶段 3 · 过程可视化 | 约 44 分钟 |
| 08 | [工具卡片：JSON Schema 到表单，结果到渲染器](/blog/posts/agent-frontend-roadmap-08-tool-cards-and-schema/) | 阶段 3 · 过程可视化 | 约 46 分钟 |
| 09 | [信任与控制：中断、批准、耗时与归因](/blog/posts/agent-frontend-roadmap-09-trust-approval-and-control/) | 阶段 3 · 过程可视化 | 约 45 分钟 |
| 10 | [画布地基：三层坐标、缩放平移与命中测试](/blog/posts/agent-frontend-roadmap-10-canvas-coords-and-hittest/) | 阶段 4 · 编排画布与性能 | 约 46 分钟 |
| 11 | [节点图与撤销：环检测、类型校验、命令模式](/blog/posts/agent-frontend-roadmap-11-node-graph-and-undo/) | 阶段 4 · 编排画布与性能 | 约 47 分钟 |
| 12 | [长列表与渲染调度：把 1000 条消息做顺](/blog/posts/agent-frontend-roadmap-12-long-list-and-scheduling/) | 阶段 4 · 编排画布与性能 | 约 48 分钟 |
| 13 | [前端工作台总装、现代协议生态（AG-UI / Vercel AI SDK / MCP Apps）与向全栈跃迁](/blog/posts/agent-frontend-roadmap-13-workbench-capstone-and-protocols/) | 阶段 5 · 总装与协议生态 | 约 60 分钟 |
| 附 | [附录 · AI Agent 前端实战全书速查手册与高频排雷 TOP 20](/blog/posts/agent-frontend-roadmap-appendix-quick-reference/) | 案头速查 · 排雷与面试索引 | 随时查阅 |

---

## 四、推荐学习节奏与真实前端对照

1. **先看事故再学概念**：每章开头都给出真实会报错或踩坑的场景，先理解「为什么需要这个机制」，再读原理。
2. **完整示例亲手跑一遍 + 逐条打勾验收清单**：把示例跑通后按动手任务故意破坏一处再修好。
3. **对照站内真实线上前端代码**：学习过程中可随时查阅 [Haolo Space 伴学前端 M1–M6](/blog/posts/study-copilot-fe-05-streaming-ux-and-learn-drawer/) 与 [AgentDesk 前端 01–04](/blog/posts/agent-desk-fe-01-stream-and-session-fsm/)，看这些模式如何在真实生产项目里落地。
4. **通关后迈入全栈精通**：学完第 13 章总装后，直接进入 **[③ Agent 全栈开发路线](/blog/agent-fullstack-roadmap/)** 补齐后端 Runtime、RAG、LangGraph、多 Agent、沙箱与安全降本。

👉 从第一章开始：[01 · SSE 不是 EventSource：用 fetch + ReadableStream 手搓一条可靠的流](/blog/posts/agent-frontend-roadmap-01-sse-fetch-readable-stream/)
