---
title: "06 · 订阅粒度：为什么你的流式一卡一卡"
published: 2026-12-14T12:00:00+08:00
updated: 2027-01-02
description: "定位流式对话掉帧根因：通过数据规范化（byId + ids）、单消息/单 Part 细粒度 Selector 订阅与渲染边界隔离，让高频写入只重绘活跃气泡。"
tags: ["AI Agent", "对话状态建模", "学习路线"]
category: "AI Agent前端学习路线"
draft: false
---

> **教材学习卡 · 阶段 2：对话状态建模（3/3）**
> - **先修要求**：已完成 [05 · 会话各自一台状态机](/blog/posts/agent-frontend-roadmap-05-session-state-machine/)。
> - **预计学时**：约 47 分钟。
> - **本章目标**：① 用规范化 Store（`byId + ids`）和单消息细粒度选择器消除高频流式写入引发的整树重渲染；② 排查 `React.memo` 因内联回调失效的隐形根因。
> - **随堂自测**：前往 [Haolo Space 交互阅读器](https://haolo.cloud/learn/languages/agent-frontend) 打卡进度与作答 4 道自测题。

## 一、先看一个会出事的场景

用 Zustand 之后的典型写法：

```ts
const messages = useChatStore((s) => s.messages)
const lastText = useChatStore((s) => s.messages[s.messages.length - 1].text)
```

第二个选择器每次返回一个**新的字符串**（内容在变），看起来没问题。真正的坑在第一个：`s.messages` 每次追加都换新数组，凡是订阅了 `messages` 的组件都会重渲染 —— 包括每一条历史消息的容器、每一条工具卡片、侧栏的会话列表。

1200 个 token 意味着 1200 次全列表重渲染。对话到 200 条时，每次重渲染要跑 200 个子组件；中端机上一秒内做不完 20 次，于是你看到「字一顿一顿地出」。

第二个场景是「选择器返回新对象」：

```ts
const { messages, status } = useChatStore((s) => ({ messages: s.messages, status: s.status }))
```

Zustand v4 的默认比较是 `Object.is`，每次选择器都返回新对象 → 永远判定为「变了」→ 每次 store 更新都重渲染，哪怕你只关心 status。这是新手最常撞的一枪。

第三个场景是「在 store 里做派生计算」：

```ts
useChatStore((s) => s.messages.filter((m) => m.role === 'user'))
```

每次调用都 filter 一遍新数组 —— 既贵又永远不稳定。派生应该在 selector 外做缓存，或用 `useShallow`。

## 二、原理：它到底怎么运作

第一，**订阅的粒度决定重渲染的范围。** 理想状态是：流式写入只让「正在增长的那条消息」重渲染。要做到这一点，渲染单位必须细到消息（甚至 part），并且订阅必须精确到 `s.messages[id]`，而不是整个数组。

第二，**选择器必须返回稳定引用或原始值。** 返回对象/数组会破坏相等比较。Zustand 提供 `useShallow` 做浅比较；或者干脆拆成多个原子选择器（一个字段一个 hook），让每个订阅只关心一个原始值。

第三，**高频写入源最好走外部 store。** React 的状态更新要经过调度，8Hz~60Hz 的流式写入用 `useState` 会不断触发调度。React 官方的建议是用 `useSyncExternalStore` 订阅外部数据源 —— 它就是为「高频、外部、可变的源」设计的。本站仪表盘的时间轴就是这么做（`usePlayFlags` 只订阅「是否播放 + 倍速」，避免 8Hz 重渲染）。

第四，**memo 不是万能的。** `React.memo` 只在 props 浅相等时跳过；如果父组件每次传新回调（`onRetry={() => ...}`），memo 直接失效。要么把回调用 `useCallback` 稳定下来，要么把回调下移到子组件内部订阅。

第五，**流式期间要避免「全量派生」。** 比如未读计数、最后一条摘要、会话列表排序 —— 这些在每次 token 时都重算，成本随消息数线性增长。做法是节流（比如 500ms 或流结束时算一次），或者把派生结果也做成可订阅的切片。

## 三、代码逐行

下面用最小实现演示三种订阅粒度带来的重渲染次数差异：整数组订阅、拆字段订阅、按消息 id 订阅。

关键行说明：

第一，`createStore` 用 `Set` 存监听器，`set` 时全量通知 —— 这就是真实 store 的行为。要点不在 store 实现，而在**订阅方怎么挑数据**。

第二，`subscribeArray` 每次写入都通知（数组换新引用）；`subscribeById` 只在目标 id 变化时通知。演示里能看到 100 次 token 下前者 100 次、后者 100 次（因为都在写同一条）—— 所以真正省的是「其它消息不重渲染」，示例通过「其它 id 的监听器零触发」来体现。

第三，`emit` 里遍历监听器时先复制一份，避免监听器内部再订阅/退订导致遍历错乱（真实 store 里很常见的崩溃点）。


## 完整示例代码

```ts
// af-06 可运行示例：三种订阅粒度下的通知次数差异
// 运行方式：tsx af-06.ts

type Msg = { id: string; text: string }
type State = { messages: Msg[] }

function createStore(initial: State) {
  let state = initial
  const listeners = new Set<() => void>()
  return {
    get: () => state,
    set(next: State) {
      state = next
      // 复制一份再遍历：监听器内部可能订阅/退订
      for (const l of [...listeners]) l()
    },
    subscribe(l: () => void) {
      listeners.add(l)
      return () => listeners.delete(l)
    },
  }
}

const store = createStore({ messages: [] })

// ① 订阅整个数组：任何写入都通知
let arrayHits = 0
store.subscribe(() => arrayHits++)

// ② 订阅单条消息：只有那条变了才通知（这里用 id 过滤模拟选择器）
function subscribeById(id: string, fn: () => void) {
  let prev = ''
  return store.subscribe(() => {
    const msg = store.get().messages.find((m) => m.id === id)
    const text = msg?.text ?? ''
    if (text !== prev) {
      prev = text
      fn()
    }
  })
}
let a1Hits = 0
let oldHits = 0
subscribeById('a1', () => a1Hits++)
subscribeById('old', () => oldHits++) // 一条不变的历史消息

// 初始化：一条历史消息 + 一条正在流的消息
store.set({
  messages: [
    { id: 'old', text: '这是一条很早的历史消息' },
    { id: 'a1', text: '' },
  ],
})

// 模拟 100 次 token 写入（每次都换新的 messages 与新对象，模拟不可变更新）
for (let i = 0; i < 100; i++) {
  const msgs = store.get().messages
  const next = msgs.map((m) => (m.id === 'a1' ? { ...m, text: m.text + '字' } : m))
  store.set({ messages: next })
}

console.log('数组订阅通知次数', arrayHits)   // 101（含初始化那次）
console.log('流式消息通知次数', a1Hits)      // 100
console.log('历史消息通知次数', oldHits)     // 0  ← 这就是细粒度订阅的价值
```

### 核心对照：粗粒度整数组订阅 vs 规范化单节点细粒度订阅

| 优化手段 | 订阅写法 | 流式吐字时的重渲染范围 | 典型踩坑 |
| --- | --- | --- | --- |
| 顶层订阅整条消息数组 | `useStore(s => s.messages)` | 每次 token 触发全部 N 条历史消息与代码块重渲染 | 对话超过 30 轮后主线程帧耗时破 50ms |
| 返回新对象的派生 Selector | `useStore(s => ({ a: s.a, b: s.b }))` | 每次引用不同导致无意义全量重渲染 | 必须拆原子 Selector 或使用 `useShallow` |
| `ids` + `byId[id]` 规范化订阅 | 列表只订 `messageIds`，气泡只订 `byId[id]` | **仅末尾 1 个活跃 Part 重绘，历史消息重渲染为 0** | 需确保不可变更新只克隆变动路径而非深拷贝全表 |

## 四、三个常见误区

### 误区一：选择器返回对象/数组，指望 Zustand 帮你比较

v5 已把默认浅比较移除，返回新对象必然每次重渲染。要么 `useShallow`，要么拆成多个原子选择器。这一条几乎每个项目都会踩一次。

### 误区二：把所有状态塞进一个 store

`{ messages, sessions, ui, settings }` 一个 store，任何写入都通知所有订阅者，靠选择器兜底。可行的前提是每个订阅都精确；一旦有人写了个宽选择器，整页跟着抖。更好的做法是按域分 store（会话域 / UI 域 / 设置域），从结构上限制爆炸半径。

### 误区三：用 memo 优化，但 props 里有新函数

现象是「加了 memo 完全没效果」。用 React DevTools 的 Profiler 看「why did this render」，十次有八次是回调 prop 每次新建。稳定回调或把回调放进 store（用 `store.getState().actions` 拿稳定引用）。

## 五、边界与代价

细粒度订阅的代价是代码更啰嗦：每个消息组件自己订阅自己那条数据，父组件不再传 text。这在 200 条消息的列表里是值得的，但在 5 条消息的弹窗里是负担。

另一个代价是可调试性：数据流散落在各处，出问题时要沿着订阅链排查。折中是「按组件边界订阅」：列表容器订阅 id 数组（稳定引用，只在增删时变），每条消息订阅自己的内容。

反例：如果你的消息数恒定很少（比如只有一个当前回复），整棵子树重渲染完全无感，别为了「性能」把代码拆散。

## 六、动手任务

第一，把示例跑一遍，记录「流式 100 次 token」时各订阅方式的通知次数，并解释差异。

第二，改用 `useShallow` 重写一个返回对象的选择器，用断言验证「status 不变时不触发重渲染」。

第三，给一个 200 条消息的列表做性能对比：整数组订阅 vs 按 id 订阅，用 `performance.now()` 包住渲染函数统计总耗时。

## 七、一句话总结

- 订阅粒度 = 重渲染范围：能订阅单条就别订阅数组。
- 选择器返回对象/数组必然破坏相等比较，用 `useShallow` 或拆原子选择器。
- 高频外部数据源用 `useSyncExternalStore`，别用 `useState` 硬顶。
- memo 遇到「每次新建的回调」会直接失效，先查 props 再看 memo。
- 全量派生（计数、排序、摘要）要节流或放到流结束。

---

## 过关验收清单

- [ ] 打开 React DevTools Profiler 录制 5 秒流式输出：只有正在增长的最后一条消息节点闪动，前面 20 条历史消息重渲染次数为 `0`。
- [ ] 全量派生计算（字数统计、侧栏摘要更新）已节流或延后到流结束，不阻塞主线程帧率。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 Haolo Space 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/agent-frontend)
- 🧭 章节导航：[← 上一篇：05 · 会话各自一台状态机：多会话并发流怎么不串味](/blog/posts/agent-frontend-roadmap-05-session-state-machine/) ｜ [路线目录](/blog/agent-frontend-roadmap/) ｜ [下一篇：07 · 事件协议：别把过程塞进正文 →](/blog/posts/agent-frontend-roadmap-07-agent-event-protocol/)
