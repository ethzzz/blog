---
title: '前端 02 · Message Parts 模型、细粒度订阅与 JSON Schema 动态工具卡片'
published: 2026-12-23T21:45:00+08:00
updated: 2027-01-02T21:40:00+08:00
description: '彻底告别把所有内容塞进一坨字符串的聊天渲染：将 Assistant 回复拆解为有序 MessagePart 数组，用 Zustand 单 Part 细粒度订阅消除整页卡顿，并落地工具卡片注册表与大 Artifact 懒加载抽屉。'
tags: [前端, AgentDesk, Agent, React, TypeScript, 状态管理, 性能优化]
category: AgentDesk全栈实战
draft: false
---

> [!NOTE]
> [上一篇：前端 01 流式消费与多会话状态机](/blog/posts/agent-desk-fe-01-stream-and-session-fsm/) · [下一篇：前端 03 审批 Diff 与纠偏交互](/blog/posts/agent-desk-fe-03-hitl-and-steer-ui/) · [对应后端 03](/blog/posts/agent-desk-be-03-context-and-memory/) · [对应后端 04](/blog/posts/agent-desk-be-04-mcp-client-and-sandbox/) · [理论对照：② 04 Message Parts](/blog/posts/agent-frontend-roadmap-04-message-parts-model/) · [② 08 工具卡片](/blog/posts/agent-frontend-roadmap-08-tool-cards-and-schema/)

普通聊天应用的每条消息只有 `{ role, content: string }`；可一旦做 Agent 工作台，单次回答内部可能依次包含：**第 1 步思考 → 调用知识库检索 → 调用 Python 沙箱 → 第 2 步思考 → 发起工单审批卡 → 审批后的工具结果 → 最终带引用的 Markdown 总结**。

如果你试图把这些东西拼成一个字符串再拿正则拆组件，很快就会掉进两个泥潭：
- 一边流式追加正文，整条消息里的 6 张工具卡片和前面 40 条历史消息跟着全量重渲染，页面明显掉帧；
- 后面接进一个全新的 MCP 工具，前端为了渲染它的入参和结果就得改核心聊天组件，耦合越来越重。

这篇用 **Message Parts 模型 + 细粒度订阅 + 声明式工具卡片注册表** 彻底解决这两个工程难题。

### 前端文件地图

| 文件（`ui/src/`） | 职责 |
| --- | --- |
| `model/parts.ts` | 定义 5 类有序 `MessagePart` 与归一化存储结构（`byId` + `ids[]`） |
| `store/partsStore.ts` | 按 `partId` 精准更新与单 Part Selector，隔离高频增量写入 |
| `components/ToolCardRegistry.tsx` | 专有工具卡片（沙箱终端/检索卡）+ 基于 JSON Schema 的通用 MCP 回退卡片 |
| `components/ArtifactDrawer.tsx` | 对接 `/api/artifacts/{id}` 的分页懒加载大产物预览抽屉 |

## 1. 消息模型升级：一条回复是一组有序 `MessagePart`

把后端 9 类 SSE 事件直接投影为 5 种强类型 `MessagePart`，按到达顺序排列在同一条 Assistant 消息下：

```ts
export type MessagePart =
  | { id: string; kind: "reasoning"; step: number; text: string; collapsed: boolean }
  | {
      id: string;
      kind: "tool";
      step: number;
      toolName: string;
      risk: "READ_ONLY" | "WRITE_CONFIRM";
      status: "running" | "waiting_approval" | "ok" | "error" | "rejected";
      args: Record<string, unknown>;
      summary?: string;
      artifactId?: string;
      latencyMs?: number;
    }
  | {
      id: string;
      kind: "approval";
      approvalId: string;
      toolName: string;
      args: Record<string, unknown>;
      argsSchema: Record<string, unknown>;
      decisionState: "pending" | "approved" | "edited" | "rejected" | "expired";
      expiresAt: string;
    }
  | { id: string; kind: "text"; markdown: string; streaming: boolean }
  | { id: string; kind: "system_notice"; level: "info" | "warn"; text: string }; // 如上下文压缩或 Steer 生效提示
```

### 为什么把 `parts` 做成归一化字典而不是嵌套数组？

如果把 `sessions -> messages -> parts` 全嵌在一棵深对象里，每次 `answer.delta` 来都 `map()` 拷贝整条消息数组，列表组件订阅了 `messages` 就会整棵树一起重跑。改成归一化存储后：

```ts
interface PartsSlice {
  messagePartIds: Record<string, string[]>;   // messageId -> [partId1, partId2...]
  partsById: Record<string, MessagePart>;     // partId -> MessagePart（高频写入只改这一条！）
}
```

渲染层的订阅边界立刻变得极其干净：
- `MessageItem` 只订阅 `state.messagePartIds[messageId]`（只有新工具卡或新 Part 诞生时才重渲染一次，流式吐字期间 **0 次重渲染**）；
- `TextPartView` 只订阅 `state.partsById[partId]`（流式吐字时，全屏只有正在生长的这一个 `TextPartView` 节点在更新！）。

```tsx
const TextPartView = React.memo(function TextPartView({ partId }: { partId: string }) {
  // 细粒度订阅：只有当前这一个 partId 的 markdown 变了才重渲染
  const part = useAgentStore((s) => s.partsById[partId]);
  if (!part || part.kind !== "text") return null;
  return <IncrementalMarkdown content={part.markdown} streaming={part.streaming} />;
});
```

实测在 300 条历史消息 + 12 张工具卡的会话里开启流式输出，用 React DevTools Profiler 抓帧：单帧渲染耗时从 28ms 降到 **< 2ms**，彻底消除输入卡顿。

## 2. 增量 Markdown 渲染防抖与安全输出

流式吐 Markdown 时有两个经典坑：
1. **未闭合代码块闪烁**：模型刚吐出 ```` ```java ```` 还没吐结束围栏，每来一个词就全量重算代码高亮非常耗 CPU；按双换行把已定稿段落缓存为静态块（`React.memo`），只对最后一块活跃段落做增量解析。
2. **绝不直接 `dangerouslySetInnerHTML` 渲染未清洗 HTML**：工具结果可能包含外部网页摘录，Markdown 渲染器必须禁用原始 HTML 注入（或经 DOMPurify 白名单过滤），并校验链接协议只允许 `http:` / `https:` / `mailto:`，防止 XSS。

## 3. 工具卡片注册表：专有卡片 + MCP 通用 Schema 卡片

后端 04 支持通过 MCP Client 动态挂入团队新工具，前端不可能每多一个 MCP 工具就发一版代码。正确架构是**注册表模式（Registry Pattern）+ 通用兜底卡片**：

| 工具匹配规则 | 专用渲染器 | 核心信息展示 |
| --- | --- | --- |
| `sandbox.run_python` | `SandboxTerminalCard` | 折叠展示待执行脚本源码 + 退出码徽章 + 等宽终端输出（失败标红 `Traceback`） |
| `mcp.kb.*` / `search_*` | `RetrievalCard` | 命中文档条数徽章 + 标题/章节列表，点击展开摘录片段 |
| `read_artifact` | `ArtifactSliceCard` | 显示读取行号范围（如 `L120–L200`），低噪音折叠态 |
| 其他任意新接入 MCP 工具 | `GenericSchemaToolCard`（兜底） | 自动把 `args` 键值按表格整齐排版，展示耗时、状态徽章与截断摘要 |

```tsx
const TOOL_RENDERERS: Array<{ match: (name: string) => boolean; Component: ToolCardComponent }> = [
  { match: (n) => n.startsWith("sandbox."), Component: SandboxTerminalCard },
  { match: (n) => n.includes("search") || n.startsWith("mcp.kb."), Component: RetrievalCard },
  { match: (n) => n === "read_artifact", Component: ArtifactSliceCard },
];

export function ToolPartCard({ partId }: { partId: string }) {
  const part = useAgentStore((s) => s.partsById[partId]);
  if (!part || part.kind !== "tool") return null;

  const matched = TOOL_RENDERERS.find((r) => r.match(part.toolName));
  const Renderer = matched ? matched.Component : GenericSchemaToolCard;
  return <Renderer part={part} />;
}
```

## 4. 大输出 `Artifact` 懒加载预览抽屉

配合后端 03 的 `ArtifactStore`（> 1,500 字自动落盘）：当 `tool.result` 带有 `artifactId` 时，工具卡片底部只渲染一个小巧按钮「查看完整输出（共 420 行）」。用户不点就不拉数据，保持列表轻快；点击后打开右侧 `ArtifactDrawer`，调用 `GET /api/artifacts/{id}?offsetLine=0&limitLines=120` 按需分页加载并支持一键复制。

## 5. 长列表滚动与自动吸底治理

当用户正在向上翻看第 2 步工具结果时，最烦人的体验是底部新来一个 token 就强行把滚动条扯回最底端。实现一条清晰的**吸底意图锁（Sticky Scroll Guard）**：

- 仅当滚动容器距离底部 `< 48px` 时认为处于「自动跟随态」；
- 一旦用户滚轮向上滚离底部，立刻关闭自动跟随并浮现「回到底部（有新内容）」胶囊按钮；
- 会话超过 100 个 Part 时接入 `@tanstack/react-virtual`（动态行高测量）保持 DOM 节点总数恒定在 30 个以内。

## 验收清单

- [ ] 在长会话中开启流式回复，使用 React DevTools Profiler 确认只有活跃的 `TextPartView` 发生 Commit，历史 `MessageItem` 和已完成 `ToolPartCard` 重渲染次数为 `0`。
- [ ] 在后端动态接入一个未在前端硬编码的新 MCP 工具，确认 `GenericSchemaToolCard` 正常渲染工具名、参数表、状态和耗时。
- [ ] 触发返回 20KB 数据的工具调用，确认卡片仅显示紧凑摘要与 `Artifact` 按钮，点击后抽屉分页拉取完整原文。
- [ ] 流式吐字期间向上滚动查看历史，确认滚动条不会被强制拉回底部。

[下一篇 · 前端 03：信任与控制流：高危审批参数 Diff、拒批纠偏、中途插话与记忆管理](/blog/posts/agent-desk-fe-03-hitl-and-steer-ui/)
