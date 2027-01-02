---
title: "04 · 消息模型：把一条消息拆成 part，而不是一坨字符串"
published: 2026-12-14T11:00:00+08:00
updated: 2027-01-02
description: "告别把思考、工具调用与引用全揉进单字符串的旧模型，以有序 MessagePart 联合类型重构对话数据结构，支持增量追加、独立渲染与持久序列化。"
tags: ["AI Agent", "对话状态建模", "学习路线"]
category: "AI Agent前端学习路线"
draft: false
---

> **教材学习卡 · 阶段 2：对话状态建模（1/3）**
> - **先修要求**：已完成阶段 1（`01–03` 节流式链路）。
> - **预计学时**：约 46 分钟。
> - **本章目标**：① 把扁平 `content: string` 升级为结构化 `Message Parts`（文本、思考、工具调用、引用、卡片）；② 用 `toolCallId` 精准关联并发工具结果；③ 掌握终态持久化与大字段截断原则。
> - **随堂自测**：前往 [Haolo Space 交互阅读器](https://haolo.cloud/learn/languages/agent-frontend) 打卡进度与作答 4 道自测题。

## 一、先看一个会出事的场景

最常见的起点是 `messages: { role, content: string }[]`。第一个 tool call 需求来了，于是把工具结果塞进 content：

```ts
{ role: 'assistant', content: '我来查一下天气\n[调用 get_weather]\n{...结果 JSON...}\n所以今天多云' }
```

三个月后你会发现四件事全做不了。第一，工具卡片没法折叠 —— 它只是字符串的一部分。第二，无法重放某一次工具调用（重试单个工具），因为参数和结果都被拍平在文本里。第三，流式时没法「先展示工具调用的骨架、再填结果」，只能等全部到齐。第四，国际化 / 复制 / 导出全部要正则拆字符串。

第二个场景是「消息不可变」被破坏。有人直接改对象：

```ts
msg.content += token   // 就地改
```

React 看到引用没变，不重渲染；于是你补一句 `setMessages([...messages])`，但数组里的对象还是同一批被就地改过的，浅比较一个都没发现变化 —— 结果一半更新一半不更新，非常难查。

## 二、原理：它到底怎么运作

第一，**消息是容器，part 是内容单元。** 一条 assistant 消息由若干 part 顺序组成：`text`（文本片段）、`tool_call`（工具调用，含 name/args/状态）、`tool_result`（结果，含引用 id）、`thinking`（推理摘要）、`citation`（检索引用）、`image` 等。这样工具卡片、折叠、重试、导出都变成「按 part 渲染」，而不是字符串处理。

第二，**流式只追加/更新最后一个 part。** 一段文本流对应一个 text part，token 到来时只改那个 part 的 `text` 字段（创建新对象），消息本身的 part 数组换一项。这样中间过程永远是「结构稳定、内容增长」，UI 不需要猜测。

第三，**消息要不可变，但结构要共享。** 更新一条消息 = 生成新的 message 对象 + 新的 messages 数组，未改动的消息保持同一引用。这样按消息 memo 的组件只重渲染变化的那条 —— 这是长对话不卡的根基。

第四，**状态要显式。** 每条消息带 `status: 'pending' | 'streaming' | 'done' | 'error' | 'stopped'`，part 里的 tool 带 `status: 'calling' | 'ok' | 'failed'`。不要用「内容是否为空」「是否有 loading」去反推状态 —— 反推逻辑一旦有两处，必然不同步。

第五，**part 的 id 要稳定。** 流式时不断新建 part 会让 React key 变化、动画重放、输入框失焦。做法是「流开始时创建一个 text part 并复用」，直到遇到工具调用才结束它、开新的 part。

## 三、代码逐行

下面实现一套最小但完整的消息模型：`Message`/`Part` 类型、`applyDelta`（只更新最后一个 text part）、`upsertToolResult`（按 toolCallId 关联结果），并验证「未改动消息引用不变」。

关键行说明：

第一，`applyDelta` 里先找到最后一条 assistant 消息；如果它没有 text part 就追加一个。**注意是最后一条**，不是「id 匹配的那条」—— 流式期间用户可能已经发了新消息，用 id 匹配反而绕。

第二，`parts.map` 时只有命中的那个 part 换新对象，其余保持引用。这让「按 part 做 memo」成为可能。

第三，`upsertToolResult` 用 `toolCallId` 关联而不是数组下标。工具可能并发（一次返回多个 call），下标会错位。

第四，示例末尾打印了「旧消息引用是否相等」，用来验证结构共享真的生效 —— 这类不变量最适合写成断言，改动模型时立刻能发现退化。


## 完整示例代码

```ts
// af-04 可运行示例：Part 模型 + 只更新最后一个 text part + 结构共享
// 运行方式：tsx af-04.ts

type PartStatus = 'streaming' | 'ok' | 'failed'
type TextPart = { type: 'text'; id: string; text: string; status: PartStatus }
type ToolCallPart = { type: 'tool_call'; id: string; name: string; args: unknown; status: 'calling' | 'ok' | 'failed' }
type ToolResultPart = { type: 'tool_result'; id: string; callId: string; result: unknown }
type Part = TextPart | ToolCallPart | ToolResultPart

type MsgStatus = 'streaming' | 'done' | 'error' | 'stopped'
type Message = { id: string; role: 'user' | 'assistant'; parts: Part[]; status: MsgStatus }

const lastAssistant = (msgs: Message[]) => {
  for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === 'assistant') return i
  return -1
}

/** 追加文本：只动最后一条 assistant 的最后一个 text part，其它消息引用不变 */
function applyDelta(msgs: Message[], delta: string): Message[] {
  const index = lastAssistant(msgs)
  if (index < 0) return msgs
  const msg = msgs[index]
  const parts = [...msg.parts]
  const tail = parts[parts.length - 1]
  if (tail && tail.type === 'text') {
    parts[parts.length - 1] = { ...tail, text: tail.text + delta }
  } else {
    parts.push({ type: 'text', id: `t-${msg.parts.length}`, text: delta, status: 'streaming' })
  }
  const next = [...msgs]
  next[index] = { ...msg, parts }
  return next
}

/** 工具结果按 callId 挂到对应位置，并把调用状态改成 ok */
function upsertToolResult(msgs: Message[], callId: string, result: unknown): Message[] {
  return msgs.map((m) => {
    const hit = m.parts.some((p) => p.type === 'tool_call' && p.id === callId)
    if (!hit) return m // 未命中：保持引用，让 memo 生效
    const parts: Part[] = []
    for (const p of m.parts) {
      if (p.type === 'tool_call' && p.id === callId) parts.push({ ...p, status: 'ok' })
      else parts.push(p)
    }
    parts.push({ type: 'tool_result', id: `r-${callId}`, callId, result })
    return { ...m, parts }
  })
}

// ---- 验证结构共享与顺序 ----
const user: Message = { id: 'u1', role: 'user', parts: [{ type: 'text', id: 't0', text: '今天天气？', status: 'ok' }], status: 'done' }
const a1: Message = { id: 'a1', role: 'assistant', parts: [], status: 'streaming' }
let msgs = [user, a1]

msgs = applyDelta(msgs, '我查一下')
msgs = applyDelta(msgs, '。')
msgs = [...msgs.slice(0, 1), { ...msgs[1], parts: [...msgs[1].parts, { type: 'tool_call', id: 'c1', name: 'get_weather', args: { city: '深圳' }, status: 'calling' }] }]
msgs = upsertToolResult(msgs, 'c1', { temp: 26, text: '多云' })
msgs = applyDelta(msgs, '今天多云，26 度。')

console.log(msgs[1].parts.map((p) => p.type).join(' → '))
// text → tool_call → tool_result → text
console.log('用户消息引用未变:', msgs[0] === user) // true
console.log('文本内容:', (msgs[1].parts[0] as TextPart).text) // 我查一下。
```

### 核心对照：纯字符串模型 vs 有序 `MessagePart[]` 模型

| 维度 | `content: string` 字符串拼接 | `parts: MessagePart[]` 结构化分片（推荐） | 对工程演进的影响 |
| --- | --- | --- | --- |
| 思考 + 工具 + 正文混排 | 靠特殊标签/正则硬拆，极易和正文代码块冲突 | 每类内容为独立可辨识联合类型（`text`/`reasoning`/`tool`/`citation`） | 新增图表、审批卡、Artifact 只需加一种 Part |
| 复制/导出纯净回答 | 还得用正则清洗过程噪音 | 只过滤 `part.type === "text"` 直接拼装 | 一键复制与 Markdown 导出零污染 |
| 局部更新性能 | 任意工具状态变化都改整条字符串 | 仅更新目标 `partId` 对应卡片节点 | 与细粒度订阅配合实现单卡独立刷新 |
| 历史回放与协议兼容 | 前后端解析规则紧耦合 | 直接对齐 Vercel AI SDK `UIMessage.parts` 与 AG-UI | 换后端框架只需改薄适配层，UI 零重写 |

## 四、三个常见误区

### 误区一：content 用 `string | Part[]` 兼容两种

看起来平滑迁移，实际每个渲染点都要判断两种形状，三个月后代码里到处是 `typeof content === 'string'`。正确做法是一次性迁移（写一个 `fromLegacy()` 转换函数），内部统一 Part[]，边界处才处理老数据。

### 误区二：把「工具结果」挂到消息顶层

`message.toolResults: Record<string, Result>` 看着省事，但它丢了顺序与分组：一次回复里「先搜 A、再搜 B、最后总结」的时间线无法还原。结果应该作为 part 出现在时间线的正确位置。

### 误区三：用数组下标当 key

`key={index}` 在追加时看似没事，一旦「重试某条消息导致它被替换」或「删掉中间一条」，后面所有组件的 state（比如展开态、滚动位置）都会错位到邻居身上。key 用消息 id 或 clientId。

## 五、边界与代价

Part 模型会让状态体积变大（每条消息多一层数组与状态字段）。在「一周几百条消息」的量级下无所谓，但要考虑持久化：localStorage 有 5MB 上限，Part 模型 + 工具结果很容易超。做法是只持久化「终态」并对工具结果做截断（比如长文本只留前 2KB + 摘要），别把整段原始响应存进去。

另一个代价是迁移成本：老会话的历史数据是老格式，需要一次转换并记住版本号（`schemaVersion`），否则以后每次改模型都要猜。

反例：如果产品就是「一问一答纯文本，没有工具、没有附件」，Part 模型是过度设计 —— 一个 `string` 足够，别为了「将来可能」付现在的复杂度。判断标准是「是否有非文本内容或需要单独重试的单元」。

## 六、动手任务

第一，实现 `applyDelta(msgs, delta)` 与 `upsertToolResult(msgs, callId, result)`，保证不修改入参。

第二，写三个断言：未改动消息引用不变；连续 append 三次 delta 只产生一个 text part；工具结果按 callId 正确挂到对应 part。

第三，给消息加 `schemaVersion`，写一个 `migrate()` 把老的 `{role, content}` 转成 Part 模型，并验证转换后渲染顺序不变。

## 七、一句话总结

- 消息是容器，part 是内容单元：文本、工具调用、结果、引用各自成 part。
- 流式只动最后一个 part，消息与数组保持不可变，未改动的引用必须不变。
- 状态显式化（消息 status + part status），不要靠内容反推。
- 工具结果用 toolCallId 关联，不用下标。
- key 用 id，别用 index；持久化只存终态并截断大字段。

---

## 过关验收清单

- [ ] 一条消息内同时包含思考过程、2 个并发工具调用和最终 Markdown 文本时，所有 part 按唯一 `id` 与 `toolCallId` 准确归位，不靠数组下标猜位置。
- [ ] 刷新页面从持久化恢复历史消息时，仅还原终态结构且超大原始工具载荷已被截断。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 Haolo Space 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/agent-frontend)
- 🧭 章节导航：[← 上一篇：03 · 竞态、取消与断点续写：让一条流只属于一个请求](/blog/posts/agent-frontend-roadmap-03-race-cancel-and-resume/) ｜ [路线目录](/blog/agent-frontend-roadmap/) ｜ [下一篇：05 · 会话各自一台状态机：多会话并发流怎么不串味 →](/blog/posts/agent-frontend-roadmap-05-session-state-machine/)
