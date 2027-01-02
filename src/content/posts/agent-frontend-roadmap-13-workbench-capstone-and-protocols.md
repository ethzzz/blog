---
title: "13 · 前端工作台总装、现代协议生态（AG-UI / Vercel AI SDK / MCP Apps）与向全栈跃迁"
published: 2027-01-02T21:10:00+08:00
updated: 2027-01-02
description: "AI Agent 前端实战收官总装章：把前 12 节拼成完整 Agent 前端工作台，横向拆解 2026–2027 三大现代交互协议（AG-UI、Vercel AI SDK UIMessage、MCP Apps SEP-1865）与 Artifact 沙箱分栏，配 12 条硬验收与向 ③ Agent 全栈的跃迁地图。"
tags: ["AI Agent", "前端总装", "AG-UI", "MCP Apps", "Vercel AI SDK", "学习路线"]
category: "AI Agent前端学习路线"
draft: false
---

> **教材学习卡 · 阶段 5：总装验收与现代协议生态（全路线收官章）**
> - **先修要求**：已完成前四阶段（`01–12` 节），跑通过 SSE 帧解码、多会话 FSM、`Message Parts`、工具卡片与长列表调度。
> - **预计学时**：约 60 分钟（含协议适配器实战与总装 12 条验收）。
> - **本章目标**：① 把前 12 节零散机制总装成一套可扩展的 Agent 前端工作台架构；② 彻底看懂 **AG-UI、Vercel AI SDK、MCP Apps（`SEP-1865`）** 三大现代前端协议的定位与适配边界；③ 掌握 Artifact 沙箱分栏与多模态附件输入防坑；④ 完成验收并平滑跃迁到 [③ Agent 全栈开发路线](/blog/agent-fullstack-roadmap/)。

---

## 一、全路线总装：把 12 节零件拼成一套生产级 Agent 前端工作台

前 12 节我们拆解了流式解码、渲染节流、竞态取消、消息分片、会话状态机、订阅粒度、事件协议、工具卡片、审批控制、编排画布与千条长列表。真实上线时，它们应该被收敛进下面这棵清晰的目录树，而不是堆在一个 2,000 行的 `ChatPage.tsx` 里：

```text
agent-workbench-fe/
├── src/
│   ├── transport/
│   │   ├── sseParser.ts             # 第 01 节：TextDecoder({ stream: true }) + \n\n 抗半包切帧
│   │   ├── streamClient.ts          # 第 03 节：AbortController + requestId 代次守卫 + Last-Event-ID 续传
│   │   └── protocolAdapter.ts       # 本节：把自定义 SSE / AG-UI / AI SDK 流统一归一为内部事件
│   ├── store/
│   │   ├── sessionFsm.ts            # 第 05 节：每会话独立有限状态机（idle/streaming/waiting_approval/error）
│   │   ├── messageStore.ts          # 第 04、06 节：byId + ids 规范化 Message Parts + 单消息细粒度 Selector
│   │   └── rafBatcher.ts            # 第 02 节：高频 delta 队列按 requestAnimationFrame 合并提交
│   ├── components/
│   │   ├── VirtualMessageList.tsx   # 第 12 节：千条会话虚拟滚动 + 智能贴底（上翻即停）
│   │   ├── ToolCardRegistry.tsx     # 第 07–08 节：按 toolName/schema 动态派发渲染器与审批表单
│   │   ├── ApprovalDiffCard.tsx     # 第 09 节：非阻塞内联审批、参数 Diff 对比与防重提交锁
│   │   ├── ArtifactSandboxPane.tsx  # 本节：右侧分栏预览（代码/HTML/图表/MCP App 沙箱 iframe）
│   │   └── MultimodalComposer.tsx   # 本节：粘贴图片压缩、文件扩展名与体积预检、发送/停止切换
│   └── canvas/                      # 第 10–11 节：需要工作流编排时按需懒加载的 DAG 画布模块
└── tests/
    └── stream-e2e.spec.ts           # 第 12 节：分片乱码、连点竞态、审批防重与 60fps 自动化回归
```

> **对照站内两份真实落地前端实录**：
> - **React + Vite 伴学工作台与跨站阅读器抽屉**：[Haolo Space AI 伴学前端 M1–M6](/blog/posts/study-copilot-fe-05-streaming-ux-and-learn-drawer/)（含 16ms 乐观步骤、60fps rAF 批渲染、可编辑 HITL 审批面板与学习中心联动抽屉）；
> - **React 19 自主 Agent 工作台**：[AgentDesk 前端 01–04](/blog/posts/agent-desk-fe-01-stream-and-session-fsm/)（含 `Last-Event-ID` 断线续传与 Trace 调试台）。

---

## 二、2026–2027 三大现代 Agent 前端协议全景对照

写完手搓 SSE 后，进一线团队你立刻会遇到三个高频名词：**Vercel AI SDK**、**AG-UI 协议** 和 **MCP Apps**。记住它们各自解决的层面，就不会被满天飞的 SDK 绕晕：

| 方案 / 协议 | 核心定位 | 典型事件 / 数据形态 | 最佳适用场景 | 选型注意点 |
| --- | --- | --- | --- | --- |
| **自研标准 SSE（本路线主线）** | 零框架耦合、完全可控 | `meta` / `step` / `tool_start` / `delta` / `approval_required` / `done` | 已有 Java/Python/Go 后端、需精细控权限审批与跨站嵌入 | 前后端需用一份共享 TypeScript/OpenAPI 契约锁死字段 |
| **Vercel AI SDK（`UIMessage` Stream）** | TS/Next.js 全栈首选开发套件 | `useChat` + `UIMessage.parts`（`text` / `reasoning` / `tool-invocation`） | Next.js / Node 全栈快速交付标准聊天与工具调用 UI | 若后端是复杂 Python LangGraph / Java 状态机，需配流协议适配层 |
| **AG-UI（Agent-User Interaction）** | 开放的「后端 Agent ↔ 前端 UI」双向事件标准 | 标准化 SSE JSON 帧：`RUN_STARTED`、`TEXT_MESSAGE_CONTENT`、`TOOL_CALL_START/END`、`STATE_DELTA`、`RUN_FINISHED` | 前端需要一套代码同时对接 LangGraph、CrewAI、Mastra 等异构后端框架 | 关注 `STATE_DELTA` 与本地多会话 FSM 的冲突合并顺序 |
| **MCP Apps（`SEP-1865`，2026 稳定）** | MCP 工具自带可交互 UI 的开放扩展 | 工具返回 `_meta.ui.resourceUri`（`ui://...`，MIME 为 `text/html;profile=mcp-app`）+ 沙箱 `iframe` + 双向 JSON-RPC | 第三方/跨团队 MCP 工具要在聊天流里直接内嵌交互看板、表单、图表 | **安全红线**：宿主必须用严格 `sandbox` + CSP（默认 `connect-src 'none'`）隔离 `iframe`，绝不透传主站 Cookie |

### 关键架构技巧：用薄适配层把外部协议统一收口为内部事件

不要把 `AG-UI` 或 `Vercel AI SDK` 的原始事件结构直接散落到 20 个 React 组件里！在 `transport/protocolAdapter.ts` 做一层 40 行的归一化映射，后端换框架时前端 UI 组件一行不用改：

```ts
// transport/protocolAdapter.ts：将 AG-UI 或自定义 SSE 统一映射为工作台内部标准事件
export type WorkbenchEvent =
  | { type: "run_start"; runId: string }
  | { type: "text_delta"; messageId: string; delta: string }
  | { type: "tool_start"; callId: string; toolName: string; argsPreview?: string }
  | { type: "tool_end"; callId: string; ok: boolean; result: unknown }
  | { type: "state_patch"; patch: Record<string, unknown> }
  | { type: "approval_required"; callId: string; action: string; args: Record<string, unknown> }
  | { type: "run_done"; usage?: { inputTokens: number; outputTokens: number } };

export function normalizeAgUiFrame(raw: Record<string, unknown>): WorkbenchEvent | null {
  switch (raw.type) {
    case "RUN_STARTED":
      return { type: "run_start", runId: String(raw.runId ?? "") };
    case "TEXT_MESSAGE_CONTENT":
      return {
        type: "text_delta",
        messageId: String(raw.messageId ?? "active"),
        delta: String(raw.delta ?? ""),
      };
    case "TOOL_CALL_START":
      return {
        type: "tool_start",
        callId: String(raw.toolCallId ?? ""),
        toolName: String(raw.toolCallName ?? ""),
      };
    case "TOOL_CALL_END":
      return {
        type: "tool_end",
        callId: String(raw.toolCallId ?? ""),
        ok: raw.error == null,
        result: raw.result,
      };
    case "STATE_DELTA":
      return {
        type: "state_patch",
        patch: (raw.delta as Record<string, unknown>) ?? {},
      };
    case "RUN_FINISHED":
      return { type: "run_done" };
    default:
      return null;
  }
}
```

---

## 三、现代工作台两大高频体验模块：Artifact 分栏与多模态输入

1. **右侧 Artifact 分栏与沙箱预览**：
   - 当 Agent 产出超过 20 行的代码、HTML 原型、Mermaid 架构图或数据报表时，把它抽到右侧独立分栏（`ArtifactSandboxPane`），左侧对话保持清爽可读；
   - 渲染 HTML/JS/MCP App 预览时，必须使用独立沙箱 `<iframe sandbox="allow-scripts">`（**绝不同时给 `allow-same-origin` 和 `allow-scripts`**），阻断子页面窃取主站 `localStorage` 与 Cookie；
   - 支持「版本切换（v1 / v2 Diff）+ 一键复制 + 导出文件」，让用户敢放心让 Agent 连续多轮改稿。
2. **多模态附件输入防坑（截图 / PDF / 语音）**：
   - 粘贴或选图后先在端侧用 Canvas 压到最长边 `<= 1600px` 再上传，避免一张 8MB 手机原图把首字延迟拖慢 4 秒；
   - 前端先做类型与体积拦截并展示上传进度，服务端必须二次校验文件魔数（Magic Bytes）；
   - 附件随消息入 `Message Parts` 存为缩略图 URL / 文件句柄，**绝不把几 MB 的 Base64 塞进 `localStorage` 撑爆 5MB 配额**。

### 必做「反例踩坑实验」（上线工作台前亲手验证）

1. **反例 1 · 给 Artifact `iframe` 同时开 `allow-scripts allow-same-origin`**：在本地用测试 HTML 在 `iframe` 内运行 `console.log(window.parent.localStorage.length)`，立刻能观察到子页直接穿透读取了主站存储——删掉 `allow-same-origin` 后立刻被浏览器安全沙箱拦截。
2. **反例 2 · 把 4MB 粘贴截图的 Base64 直接存进 `localStorage`**：连续发送 2 张未压缩截图后立刻触发 `QuotaExceededError`，导致会话草稿与设置全部写入失败；改为 Canvas 端侧压缩 + 服务端 URL 句柄后彻底根治。

---

## 四、前端工作台 12 条端到端硬验收清单

- [ ] **1. 抗分片乱码**：UTF-8 中文按单字节切分流式输入，零 `锟斤拷` 乱码且代码块缩进完整保留。
- [ ] **2. 帧率与订阅隔离**：高速吐字期间用 Profiler 录制 5 秒，仅末尾活跃消息节点更新，历史消息重渲染 `0` 次。
- [ ] **3. 智能贴底**：流式输出途中用户向上回看历史时立刻暂停自动滚底，滚回底部后自动恢复。
- [ ] **4. 竞态防护**：连点 3 次「重新生成」只保留最新 `requestId` 的输出，旧请求 `finally` 不误改状态。
- [ ] **5. 多会话并行**：会话 A 流式吐字期间切去会话 B 提问再切回 A，两边消息、步骤与停止按钮互不串味。
- [ ] **6. 结构化过程与工具卡**：思考过程、检索引用与工具入参/出参分离渲染，未知工具平滑回退通用 JSON 卡片。
- [ ] **7. 非阻塞 HITL 审批**：高危写操作内联展示参数 Diff 与可编辑表单，点击批准立刻上锁防弱网双发。
- [ ] **8. 断线与刷新恢复**：中途点「停止」或刷新页面后已生成内容完整保留，且状态不会卡死在 `streaming`。
- [ ] **9. 协议适配解耦**：业务 UI 组件仅消费内部归一化 `WorkbenchEvent`，切换后端协议不改组件树。
- [ ] **10. 沙箱安全隔离**：HTML / Artifact / MCP App 预览严格跑在无同源权限的沙箱 `iframe` 中，不暴露主站凭据。
- [ ] **11. 千条会话不卡顿**：加载 1,000 条含代码块与工具卡的历史消息，首屏与滚动帧率保持流畅。
- [ ] **12. 移动端可用**：手机窄屏下抽屉互斥（打开引用/侧栏自动收起另一侧）、输入栏不被键盘或底部手势条遮挡。

### 脱手微项目挑战（不给参考代码，1 周检验成色）
独立搭建一套 **「双栏 Artifact 代码/文档协同工作台」**：左侧支持多会话流式对话 + 工具步骤折叠 + 参数 Diff 审批卡，右侧分栏实时预览 Agent 生成的 Markdown/HTML Artifact（带沙箱 `iframe` 安全隔离与 v1/v2 版本 Diff 切换），并用 Playwright 跑通「断网重连 + 连点取消 + 1,000 条消息滚动」3 条自动化 E2E 用例。

---

## 五、通关下一站：从 Agent 前端迈向 Agent 全栈

做到这里，你已经掌握了绝大多数前端工程师最稀缺的 AI Agent 端侧工程能力！下一步强烈推荐直接进入 **[③ Agent 全栈开发路线（5 篇 15 章 + 附录）](/blog/agent-fullstack-roadmap/)**，把视角延伸到服务端的底层推理原理、KV Cache 稳定前缀、Checkpoint 状态机、生产级 RAG、LangGraph/MCP/A2A、多 Agent、沙箱、评测与安全降本，完成真正的 **Agent 全栈工程师** 闭环！

---

## 随堂自测与章节导航

- 🎯 回到总览与交互打卡：[前往 Haolo Space 交互阅读器 ↗](https://haolo.cloud/learn/languages/agent-frontend)
- 🧭 章节导航：[← 上一篇：12 · 长列表与渲染调度：把 1000 条消息做顺](/blog/posts/agent-frontend-roadmap-12-long-list-and-scheduling/) ｜ [路线目录](/blog/agent-frontend-roadmap/) ｜ [下一篇：附录 · 全书速查与高频排雷 TOP 20 →](/blog/posts/agent-frontend-roadmap-appendix-quick-reference/)
