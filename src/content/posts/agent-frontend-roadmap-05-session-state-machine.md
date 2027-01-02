---
title: "05 · 会话各自一台状态机：多会话并发流怎么不串味"
published: 2026-12-14T11:30:00+08:00
updated: 2027-01-02
description: "用「每会话独立有限状态机」替代全局 loading 布尔，根治多会话并发流串味、切会话丢进度、审批挂起态丢失等复杂状态 Bug。"
tags: ["AI Agent", "对话状态建模", "学习路线"]
category: "AI Agent前端学习路线"
draft: false
---

> **教材学习卡 · 阶段 2：对话状态建模（2/3）**
> - **先修要求**：已完成 [04 · 消息模型：把一条消息拆成 part](/blog/posts/agent-frontend-roadmap-04-message-parts-model/)。
> - **预计学时**：约 45 分钟。
> - **本章目标**：① 彻底淘汰全局单个 `loading` 布尔；② 为每个会话建立独立有限状态机（FSM），支持多会话后台并行流式不串台；③ 持久化时把未完成流安全归一。
> - **随堂自测**：前往 [Haolo Space 交互阅读器](https://haolo.cloud/learn/languages/agent-frontend) 打卡进度与作答 4 道自测题。

## 一、先看一个会出事的场景

产品加上左栏多会话之后，一个全局 `loading` 布尔立刻不够用了：

```ts
const [loading, setLoading] = useState(false)
```

会话 A 在流，用户切到会话 B 再发一句 —— A 的流还在跑，`loading` 是 true，B 的发送按钮被禁用；等 A 结束把 `loading` 置 false，B 的流其实还在跑，按钮却亮了。更糟的是「切回 A 时会发现 A 的内容还在长，但界面上的停止按钮消失了」。

第二个场景是「切走再切回，流断了」。有人把流交给组件持有（`useEffect` 里发起，`return` 时 abort），切会话组件卸载 → 流被取消 → 回来只剩半截内容，且无法续。

第三个场景是「刷新后彻底乱」。持久化时把 `loading: true` 也存进了 localStorage，刷新后界面永远显示「正在生成」，实际没有请求在跑。

## 二、原理：它到底怎么运作

第一，**把「会话」当成状态的所有者**。每个会话有自己的：消息列表、流状态（idle/streaming/awaiting_tool/error）、当前 requestId、错误信息、草稿。全局只放 UI 态：当前选中哪个会话、侧栏展开、输入框是否聚焦、全局提示。判断标准是「切会话时它该不该跟着变」—— 该变的就是全局态，不该变的是会话态。

第二，**流不属于组件，属于会话。** 请求应该在「发送动作」里发起并挂到会话上，组件只订阅。这样切会话不会取消流；回来接着看即可。组件卸载时只解订阅。

第三，**持久化只存终态。** `streaming` 是过程态，刷新后无法自动恢复（请求已经死了）。正确做法：持久化时把 `streaming` 归一成 `stopped`（或 `incomplete`），并在 UI 上给「重新生成」入口。存 `loading: true` 是纯 bug。

第四，**并发有上限。** 用户可能同时开 3 个会话在流。前端要限制并发（比如最多 2 个），并在超限时给出明确提示；否则既拖垮浏览器连接池，也让服务端限流触发。

第五，**「正在流」的状态要能派生。** `isStreaming = session.status === 'streaming'`，不要用 `pendingRequestId !== null` 之类间接判断。派生一次，全 UI 一致。

## 三、代码逐行

下面用一台「按会话分片」的小 store 演示：`sessions` 是 Record，`activeId` 是全局态；发送时只动目标会话，切走再回来流继续。

关键行说明：

第一，`state.sessions[id]` 是唯一真相，`activeId` 只决定「看哪个」。渲染侧用 `activeId` 选数据，写入侧用请求发起时的 `id` 定位 —— 这两个 id 必须分开，混用就是串味的根源。

第二，`send(id, text)` 里所有写入都用参数 `id`，绝不在回调里读 `activeId`。这一条如果写错，现象是「切到 B 后 A 的内容长在 B 上」。

第三，`patch(id, fn)` 生成新对象时只替换目标会话，其它会话引用不变 —— 配合按会话 memo，切会话不重渲染别的会话。

第四，持久化用 `seriali ze()` 把 `streaming` 归一成 `incomplete`，并在读取时校验版本。


## 完整示例代码

```ts
// af-05 可运行示例：按会话分片的 store，切走再回来流继续
// 运行方式：tsx af-05.ts

type StreamStatus = 'idle' | 'streaming' | 'incomplete' | 'error'
type Session = { id: string; title: string; messages: string[]; status: StreamStatus; reqId: number }

type State = { sessions: Record<string, Session>; activeId: string }

const makeSession = (id: string): Session => ({ id, title: id, messages: [], status: 'idle', reqId: 0 })

let state: State = { sessions: { a: makeSession('a'), b: makeSession('b') }, activeId: 'a' }
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

/** 只替换目标会话，其它会话引用不变（切会话不重渲染别的会话） */
function patch(id: string, fn: (s: Session) => Session) {
  state = { ...state, sessions: { ...state.sessions, [id]: fn(state.sessions[id]) } }
  emit()
}

function setActive(id: string) {
  state = { ...state, activeId: id }
  emit()
}

/** 假服务端：每 15ms 吐一个字 */
function fakeStream(onToken: (t: string) => void): Promise<void> {
  const chars = '这是会话内容还在继续生成'.split('')
  return new Promise((resolve) => {
    let i = 0
    const timer = setInterval(() => {
      if (i >= chars.length) {
        clearInterval(timer)
        resolve()
        return
      }
      onToken(chars[i++])
    }, 15)
  })
}

function send(sessionId: string, text: string) {
  const reqId = state.sessions[sessionId].reqId + 1
  patch(sessionId, (s) => ({ ...s, messages: [...s.messages, `用户：${text}`], status: 'streaming', reqId }))

  // ⚠️ 所有写入都用参数 sessionId，绝不读 state.activeId
  let acc = ''
  fakeStream((t) => {
    if (state.sessions[sessionId].reqId !== reqId) return // 身份守卫
    acc += t
    patch(sessionId, (s) => ({ ...s, messages: [...s.messages.slice(0, -1), `助手：${acc}`] }))
  }).then(() => {
    if (state.sessions[sessionId].reqId === reqId) patch(sessionId, (s) => ({ ...s, status: 'idle' }))
  })
}

// ---- 演示：a 在流时切到 b，再切回 a ----
send('a', '你好')
setTimeout(() => setActive('b'), 20)
setTimeout(() => setActive('a'), 60)
setTimeout(() => {
  console.log('active =', state.activeId)
  console.log('a 的消息：', state.sessions.a.messages)
  console.log('a 的状态：', state.sessions.a.status) // idle（流正常跑完）
  console.log('b 未被污染：', state.sessions.b.messages.length === 0) // true
}, 500)
```

### 核心对照：全局布尔态 vs 按 `sessionId` 隔离的有限状态机

| 状态维度 | 全局 `isLoading` + `currentSession` 写法 | `Record<SessionId, SessionState>` 独立 FSM（推荐） | 常见事故对照 |
| --- | --- | --- | --- |
| 后台会话继续流式输出 | 切去会话 B 后，会话 A 的增量被写进 B | 每条流闭包绑定发起时的 `sessionId`，按 ID 精准写入 | 彻底杜绝跨会话串流污染 |
| 审批挂起 / 中断 / 报错共存 | 5 个布尔组合出 32 种非法状态（如既 `loading` 又 `error`） | 显式状态枚举 `idle / streaming / waiting_approval / error` | 仅允许合法状态迁移表，杜绝“停止按钮卡死” |
| 切换会话时的 UI 响应 | 每次切换强制中止正在运行的流 | 仅切换 `activeSessionId` 指针，各会话流在后台独立推进 | 支持多任务并发，侧栏可实时显示运行中红点 |

## 四、三个常见误区

### 误区一：用「当前选中会话」当写入目标

这是最贵的一个。所有异步回调里都必须用「发起时的会话 id」，而不是「现在的选中会话」。判断方法：把网络调慢，然后在流式期间疯狂切会话，看内容会不会跑到别的框里。

### 误区二：把流放在组件里

`useEffect(() => { start(); return () => abort() }, [sessionId])` 看着很 React，实际把「流的生命周期」绑到了「挂载」。切会话卸载就取消，用户丢失正在生成的内容。流应该放在 store/服务层，组件只订阅。

### 误区三：全局只用一个 error

会话 A 报错，用户切到 B 也能看到 A 的红条。错误应该挂在会话上（`session.error`），只有全局性错误（比如登录过期）才放全局。

## 五、边界与代价

按会话分片会让 store 结构变深，选择器写起来更啰嗦（`s => s.sessions[id].messages`），但换来的是天然的隔离与细粒度订阅。

并发上限要和服务端的限流对齐，否则前端放行、服务端 429，用户看到的是「突然失败」而不是「请稍等」。建议前端主动限流并在 UI 上排队显示。

持久化的量要控制：多会话 × Part 模型 × 工具结果很容易撑爆 localStorage。实践是「只持久化最近 N 个会话的终态 + 每个会话最多 M 条消息」，更早的按需从服务端拉。

反例：如果产品只允许一个会话（比如单文档助手），整套分片是浪费 —— 一个 `session` 对象足够，别提前抽象。

## 六、动手任务

第一，实现 `send(sessionId, text)`，要求流式期间切换会话后再切回，内容仍然连续（写一个脚本模拟：send('a') → 立刻 activeId='b' → 等 50ms → activeId='a'，断言 a 的消息完整）。

第二，实现持久化与恢复：写入时把 `streaming` 转成 `incomplete`，读取后 UI 显示「上次生成被中断，点击继续」。

第三，加并发上限（2 个），超限时返回明确的错误对象而不是静默排队，并写出断言。

## 七、一句话总结

- 会话拥有状态，全局只放 UI 态；判断标准是「切会话该不该跟着变」。
- 流挂在会话上，不挂在组件上；组件只订阅，卸载只解订阅。
- 写入永远用「发起时的会话 id」，不要读「当前选中」。
- 持久化只存终态，`streaming` 要归一成「未完成」，别存 loading。
- 并发要有上限，并和 服务端限流对齐。

---

## 过关验收清单

- [ ] 会话 A 正在流式生成时切换到会话 B 发起新提问，切回 A 后两边流式进度、错误态与停止按钮互不干扰。
- [ ] 页面刷新重新载入时，不会把中断前的 `streaming` 永久锁死在“加载中”。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 Haolo Space 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/agent-frontend)
- 🧭 章节导航：[← 上一篇：04 · 消息模型：把一条消息拆成 part，而不是一坨字符串](/blog/posts/agent-frontend-roadmap-04-message-parts-model/) ｜ [路线目录](/blog/agent-frontend-roadmap/) ｜ [下一篇：06 · 订阅粒度：为什么你的流式一卡一卡 →](/blog/posts/agent-frontend-roadmap-06-subscription-granularity/)
