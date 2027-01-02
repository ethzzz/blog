---
title: "07 · 事件协议：别把过程塞进正文"
published: 2026-12-14T12:30:00+08:00
updated: 2027-01-02
description: "设计清晰的 Agent 前端事件协议：把思考步骤、工具入参/出参、检索引用与正文回复解耦为带序号和 callId 的结构化事件，告别往正文硬拼提示串。"
tags: ["AI Agent", "过程可视化", "学习路线"]
category: "AI Agent前端学习路线"
draft: false
---

> **教材学习卡 · 阶段 3：过程可视化（1/3）**
> - **先修要求**：已完成阶段 2（`04–06` 节对话状态建模）。
> - **预计学时**：约 44 分钟。
> - **本章目标**：① 把思考、检索、工具调用从正文里剥离成强类型事件协议；② 设计可折叠但不丢数据的过程卡片；③ 工具失败隔离在卡片内而不标红整条回复。
> - **随堂自测**：前往 [Haolo Space 交互阅读器](https://haolo.cloud/learn/languages/agent-frontend) 打卡进度与作答 4 道自测题。

## 一、先看一个会出事的场景

第一版把过程直接写进正文：

```
正在思考...
[调用 search_docs(query="退款政策")]
[结果] 共 3 条，第一条是……
根据以上资料，退款需要 7 个工作日。
```

上线后三个问题冒出来。第一，用户复制这段回复粘到工单里，会带着一堆内部 JSON。第二，产品要「思考过程默认折叠、只留一行摘要」，字符串没法折叠。第三，某次工具调用失败要单独重试，字符串里没有任何可寻址的东西，只能整段重生成，并再花一次钱。

第二个场景是「流式里混了两种负载」。正文 token 和工具事件走同一个 `data:` 字段，客户端只能靠正则 `/^\[(调用|结果)\]/` 去猜。某天工具名里带了方括号，正则直接崩，页面把 JSON 当正文渲染出来。

## 二、原理：它到底怎么运作

第一，**过程是事件流，不是文本。** 服务端应该把「模型输出」和「Agent 动作」放在不同的事件类型里：`text.delta`、`thinking.delta`、`tool.start`、`tool.end`、`retrieval.result`、`run.finish`。前端按事件类型分派到不同渲染器，正文只承载模型说的话。

第二，**每个动作都有生命周期。** 工具调用有 `start`（参数已完整）→ `progress`（可选）→ `end`（结果或错误）。只发结束事件的话，用户在前 5 秒什么都看不到；只发开始事件则永远转圈。生命周期让 UI 能显示「运行中 3.2s」。

第三，**事件要可归约（reducible）。** 给定一串事件，重放必须能得到同样的界面状态。这要求事件带 `seq` 与稳定的 id（`runId` / `toolCallId`）。可归约带来两个好处：刷新后可以从事件日志重建；出问题时能复现用户看到的东西。

第四，**折叠策略是产品决策，但结构必须支持。** 默认展开最新的动作、历史动作收成一行摘要（「搜索了 3 次文档 · 2.1s」）。这要求每个事件有「摘要字段」（可读的一句话），而不是让前端去截断 JSON。

第五，**可访问性。** 过程区频繁更新，如果全部 `aria-live="polite"`，读屏用户会被淹没。正确做法是只对「最终结果」与「需要用户决策」的内容播报，中间过程区设 `aria-live="off"`，并用 `role="log"` 标记它是日志区。

## 三、代码逐行

下面实现一个事件归约器：把混合类型的事件流归约成可渲染的「时间线」，并演示折叠摘要的生成。

关键行说明：

第一，`reduce(state, ev)` 是纯函数：同样的输入必然同样的输出。这样既能做单元测试，也能在服务端复用（服务端算一遍摘要，前端只渲染）。

第二，`case 'tool.start'` 时**先插入一个 running 项**，再等 `tool.end` 更新它 —— 而不是等结束后才插入。这是「过程可见」的关键：用户在看到结果的几秒里，至少知道在跑什么。

第三，`summary` 由事件自身提供（服务端写人话），前端只在缺失时兜底。让前端猜「这一步干了什么」永远不准。

第四，`collapseBefore` 保留最近 N 个动作展开、更早的折叠成摘要行。注意折叠的是**渲染**，不是丢弃数据 —— 用户点开还要能看。


## 完整示例代码

```ts
// af-07 可运行示例：事件流 → 可渲染时间线（纯函数归约 + 折叠摘要）
// 运行方式：tsx af-07.ts

type Ev =
  | { type: 'text.delta'; seq: number; delta: string }
  | { type: 'tool.start'; seq: number; callId: string; name: string; summary: string }
  | { type: 'tool.end'; seq: number; callId: string; ok: boolean; result: unknown; ms: number }
  | { type: 'run.finish'; seq: number; reason: 'stop' | 'error' }

type Item =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; callId: string; name: string; summary: string; status: 'running' | 'ok' | 'failed'; result?: unknown; ms?: number }

type Timeline = { items: Item[]; finished: boolean; reason?: string }

const initial: Timeline = { items: [], finished: false }

function reduce(state: Timeline, ev: Ev): Timeline {
  switch (ev.type) {
    case 'text.delta': {
      const items = [...state.items]
      const last = items[items.length - 1]
      if (last && last.kind === 'text') items[items.length - 1] = { ...last, text: last.text + ev.delta }
      else items.push({ kind: 'text', text: ev.delta })
      return { ...state, items }
    }
    case 'tool.start':
      // 先插入 running，过程立刻可见，而不是等结果回来才出现
      return {
        ...state,
        items: [...state.items, { kind: 'tool', callId: ev.callId, name: ev.name, summary: ev.summary, status: 'running' }],
      }
    case 'tool.end': {
      const items = state.items.map((it) =>
        it.kind === 'tool' && it.callId === ev.callId
          ? { ...it, status: ev.ok ? ('ok' as const) : ('failed' as const), result: ev.result, ms: ev.ms }
          : it,
      )
      return { ...state, items }
    }
    case 'run.finish':
      return { ...state, finished: true, reason: ev.reason }
    default:
      return state
  }
}

/** 一行摘要：给折叠态用（真实项目里由服务端给，这里演示口径） */
function summarize(t: Timeline): string {
  const tools = t.items.filter((i) => i.kind === 'tool')
  const ms = tools.reduce((s, i) => s + (i.kind === 'tool' ? i.ms ?? 0 : 0), 0)
  const failed = tools.filter((i) => i.kind === 'tool' && i.status === 'failed').length
  if (!tools.length) return `思考 ${t.items.filter((i) => i.kind === 'text').length} 段`
  return `${tools.length} 次工具调用${failed ? `（${failed} 失败）` : ''} · ${(ms / 1000).toFixed(1)}s`
}

// ---- 演示：一次带工具调用的完整过程 ----
const events: Ev[] = [
  { type: 'text.delta', seq: 1, delta: '我先查一下文档。' },
  { type: 'tool.start', seq: 2, callId: 'c1', name: 'search_docs', summary: '搜索文档：退款政策' },
  { type: 'tool.end', seq: 3, callId: 'c1', ok: true, result: { hits: 3 }, ms: 1200 },
  { type: 'text.delta', seq: 4, delta: '查到了：退款需要 7 个工作日。' },
  { type: 'run.finish', seq: 5, reason: 'stop' },
]

const final = events.reduce(reduce, initial)
console.log(final.items.map((i) => (i.kind === 'text' ? `text(${i.text.length})` : `${i.name}:${i.status}`)).join(' | '))
// text(8) | search_docs:ok | text(16)
console.log('摘要：', summarize(final))
console.log('是否结束：', final.finished, final.reason)
```

### 核心对照：正文拼接提示 vs 结构化 Agent 事件协议

| 事件类别 | 推荐字段契约 | 前端渲染归宿 | 不可省略的工程字段 |
| --- | --- | --- | --- |
| 生命周期事件 | `run_start` / `run_done` / `error` | 驱动会话 FSM 状态迁移与汇总耗时/Token | `runId`、`seq`（单调递增序号） |
| 思考与步骤事件 | `step` / `reasoning_delta` | 可折叠时间线步骤条，默认不抢正文视觉权重 | `stepId`、`status`（`running`/`done`） |
| 工具调用事件 | `tool_call_start` / `tool_call_end` | 独立工具卡片，支持并行多调用精准配对 | `callId`（关联起止，防止并发乱配） |
| 正文与引用事件 | `text_delta` / `sources` | 主回答 Markdown 流 + 合法范围角标联动抽屉 | `messageId`、`sourceIndex` |

## 四、三个常见误区

### 误区一：用 message role 表达一切

`role: 'tool'` 看起来很优雅，但工具不是「说话的人」，它是「被调用的动作」，还需要参数、耗时、状态、重试。把工具塞进 role 会让消息模型变成万能垃圾桶。

### 误区二：思考过程全量透传

直接把 reasoning token 全发到前端，既浪费带宽也让界面变噪音。产品上通常只显示「思考中…」加一句摘要；真要展示全文，也应该在折叠区里按需加载。

### 误区三：工具错误当成聊天错误

工具失败（比如 API 超时）通常**不该**让整条回复失败 —— Agent 可以换一个工具或直接说明。前端要把「工具错误」渲染成卡片内的错误态 + 「重试这一步」，而不是把整条消息标红。

## 五、边界与代价

事件协议需要服务端配合，前端单方面做不了。过渡办法是「适配层」：把服务端现有的混合文本用保守规则解析成事件，同时推动后端改造。适配层要可丢弃，别让它变成长期架构。

时间线的渲染成本随动作数增长，一个长任务可能有几十个工具调用。要虚拟化或折叠（见阶段四），否则滚动会越来越钝。

反例：如果产品是「纯问答，不接工具」，事件协议是多余的 —— 一个 text 流就够。

## 六、动手任务

第一，实现 `reduce()` 与三个事件类型的处理，写单测：乱序到达（先 end 后 start）时要能自愈或明确报错。

第二，写一个 `summarize(timeline)` 生成「搜索 3 次 · 读取 2 篇 · 耗时 8.4s」这类一行摘要。

第三，给过程区加 `aria-live="off"` 与 `role="log"`，并只对最终结果设 `polite`，用屏幕阅读器验证（或至少检查属性渲染）。

## 七、一句话总结

- 过程用事件表达（text/thinking/tool/retrieval），正文只放模型说的话。
- 每个动作有 start→end 生命周期，先插 running 项再更新，过程才可见。
- 事件要可归约：带 seq 与稳定 id，重放能得到同样的界面。
- 折叠是渲染策略不是数据丢弃；摘要由服务端写人话。
- 工具错误是卡片内错误态，不要把整条回复标红。

---

## 过关验收清单

- [ ] 过程事件（思考、检索、工具调用）与最终正文按 `event` 类型完全分离，不再靠正则从文本里抠标签。
- [ ] 工具出错时仅在对应工具卡片内渲染可读错误态与重试按钮，不影响正文与会话继续输入。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 Haolo Space 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/agent-frontend)
- 🧭 章节导航：[← 上一篇：06 · 订阅粒度：为什么你的流式一卡一卡](/blog/posts/agent-frontend-roadmap-06-subscription-granularity/) ｜ [路线目录](/blog/agent-frontend-roadmap/) ｜ [下一篇：08 · 工具卡片：JSON Schema 到表单，结果到渲染器 →](/blog/posts/agent-frontend-roadmap-08-tool-cards-and-schema/)
