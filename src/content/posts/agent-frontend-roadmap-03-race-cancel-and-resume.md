---
title: "03 · 竞态、取消与断点续写：让一条流只属于一个请求"
published: 2026-12-14T10:30:00+08:00
updated: 2027-01-02
description: "攻克流式对话中的连点竞态、旧请求迟到覆盖、客户端/服务端双端真取消，以及基于序列号与 Last-Event-ID 的断线断点续写机制。"
tags: ["AI Agent", "流式链路", "学习路线"]
category: "AI Agent前端学习路线"
draft: false
---

> **教材学习卡 · 阶段 1：流式链路（3/3）**
> - **先修要求**：已完成 [02 · 增量渲染：token 到屏幕之间要过几道闸](/blog/posts/agent-frontend-roadmap-02-incremental-rendering/)。
> - **预计学时**：约 45 分钟。
> - **本章目标**：① 用 `requestId` 代次守卫消灭连点重生成导致的旧流串写；② 守住 `finally` 清理边界；③ 实现基于 `Last-Event-ID` / `seq` 的安全断点续写。
> - **随堂自测**：前往 [Haolo Space 交互阅读器](https://haolo.cloud/learn/languages/agent-frontend) 打卡进度与作答 4 道自测题。

## 一、先看一个会出事的场景

用户在同一个问题上连点了两次「重新生成」。你的代码很朴素：每次点击 `abort()` 上一个请求，然后开新的。结果是新回复的开头几个字被**旧请求的尾巴**覆盖了：

```
用户看到：这个问题的答这个问题的答案是……
```

原因：`abort()` 是异步的 —— 调用之后，已经进入事件队列的 chunk 回调仍会执行一次。如果回调里只做 `append(text)`，最后一次旧数据会追加到新消息上。

第二个场景是「切会话」。左栏有两个会话同时在流，用户切到会话 B，会话 A 的流继续往「当前选中的会话」写 —— 因为写状态时读的是 `selectedSessionId`，而不是发起请求时的那个 id。A 的内容就长到 B 的对话框里了。

第三个场景是「刷新丢半截」。回复到一半刷新页面，服务端其实还在生成，但前端重连后从头开始 —— 用户看到重复内容，且账单算了两遍。

## 二、原理：它到底怎么运作

第一，**每次请求必须有一个不可变的身份**。`requestId`（或 `streamId`）在发起时生成，一路带到每个回调里。所有写入都必须先断言「我的 requestId 还是当前的」，不是就直接 return。这比「靠 abort 保证不再回调」可靠得多，因为 abort 只是信号，不是同步屏障。

第二，**「停止」与「失败」是两种终态**。状态机要区分 `aborted`（用户主动）与 `error`（网络/服务端）。前者保留内容、不报错、允许重试；后者要标记消息为错误态并给出重试入口。混在一起会导致「用户点停止后弹红色错误框」。

第三，**续写靠游标，不靠猜**。服务端给每个 token 事件带递增 `seq`（或 `offset`）。客户端提交时记录已提交的 `seq`；重连时用 `?after=<seq>` 或 `Last-Event-ID` 让服务端续发。客户端收到 `seq <= lastSeq` 的事件时必须丢弃 —— 这是幂等性的最后一道防线（重连、双标签页、服务端重试都可能重复发送）。

第四，**多标签页是同一个用户的并发写入**。两个标签同时打开同一会话并发送，服务端要么按会话加锁（后发者被拒），要么在消息里带 `clientId + seq` 做去重。纯前端无法解决，但前端至少要能做到「发现别处已更新就重新拉取」，而不是互相覆盖。

第五，**乐观更新的临时 id 要能对上号。** 用户消息先本地插入（id 形如 `tmp-xxx`），服务端返回真实 id 后要做一次映射替换。如果直接改 id，React 的 key 会变、输入框焦点会丢 —— 稳妥做法是保留 `clientId` 作为 key，服务端 id 只作为属性。

## 三、代码逐行

下面实现 `createStreamSession`：每次 `send()` 生成 requestId，用 `AbortController` 取消上一个，并且用 seq 游标拒绝重复与过期事件。示例用假的服务端（一个会乱序、会重发的生成器）验证守卫是否生效。

关键行说明：

第一，`const my = ++current` —— 用自增序号而不是时间戳，避免同一毫秒内两次请求撞号。

第二，`isStale()` 同时检查 `my !== current` 与 `controller.signal.aborted`。前者防「新请求已开始但旧回调还在队列里」，后者防「自己已被取消但仍有一次回调」。

第三，`if (ev.seq <= lastSeq) return` —— 去重。注意用 `<=` 而不是 `<`：重复发送的正是「等于上一次」的那条。

第四，`catch` 里区分 `err.name === 'AbortError'`：主动取消走 `onStop`，其它走 `onError`。

第五，`finally` 里不要无条件把全局状态设成 idle —— 只有当 `my === current` 时才设，否则会把新请求的状态给清掉。这个 bug 非常常见：切会话时旧请求的 finally 把新会话的 loading 关掉。


## 完整示例代码

```ts
// af-03 可运行示例：requestId 守卫 + seq 去重 + 取消/错误分流
// 运行方式：tsx af-03.ts（用假服务端模拟乱序、重复、延迟回调）

type Ev = { seq: number; delta: string }
type FakeServer = (signal: AbortSignal, emit: (e: Ev) => void) => Promise<void>

/** 假服务端：先发 1、2，然后故意重复发 2，再发 3，最后延迟结束 */
const fakeServer: FakeServer = async (signal, emit) => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
  emit({ seq: 1, delta: 'A' })
  await wait(10)
  emit({ seq: 2, delta: 'B' })
  await wait(10)
  emit({ seq: 2, delta: 'B' }) // 重复
  await wait(10)
  emit({ seq: 3, delta: 'C' })
  await wait(30)
  if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
}

function createStreamSession(handlers: {
  onDelta: (text: string) => void
  onStop: () => void
  onError: (msg: string) => void
  onDone: () => void
}) {
  let current = 0
  let controller: AbortController | null = null
  let lastSeq = 0
  let text = ''

  return {
    get text() {
      return text
    },
    send() {
      controller?.abort()
      controller = new AbortController()
      const my = ++current
      lastSeq = 0
      text = ''
      const signal = controller.signal
      const isStale = () => my !== current || signal.aborted

      fakeServer(signal, (ev) => {
        // ① 身份守卫：旧请求的迟到回调必须丢弃
        if (isStale()) return
        // ② seq 去重：重复/过期事件丢弃（注意是 <=）
        if (ev.seq <= lastSeq) return
        lastSeq = ev.seq
        text += ev.delta
        handlers.onDelta(ev.delta)
      })
        .then(() => {
          if (isStale()) return
          handlers.onDone()
        })
        .catch((err: Error) => {
          if (isStale()) return
          if (err.name === 'AbortError') handlers.onStop()
          else handlers.onError(err.message)
        })
    },
    stop() {
      controller?.abort()
    },
  }
}

// ---- 演示：连点两次，验证内容不会串 ----
const s = createStreamSession({
  onDelta: (d) => console.log('delta', d),
  onStop: () => console.log('stopped'),
  onError: (m) => console.log('error', m),
  onDone: () => console.log('done, text =', s.text),
})
s.send()
setTimeout(() => s.send(), 5) // 第二个请求在第一个还没结束时开始
setTimeout(() => console.log('final text =', s.text, '（应为 ABC，不带重复 B）'), 200)
```

### 核心对照：流式取消与竞态防护四道防线

| 失效场景 | 常见错误写法 | 生产级正解 | 验收观测点 |
| --- | --- | --- | --- |
| 连点「重新生成」旧尾帧覆写新回复 | 只调 `abort()`，不校验请求代次 | 递增 `requestId` 令牌，所有回调与 `finally` 先比对代次 | 只有最新 `requestId` 允许写状态或切回 `idle` |
| 前端点停止但后端仍在烧 Token | 仅调用 `controller.abort()` | 同时发 `POST /cancel` 或监听服务端连接断开立即停流 | 网关日志显示上游模型连接 `< 300ms` 内中止 |
| `AbortError` 被当成报错弹窗 | `catch (err) { toast.error(err) }` | 单独识别 `err.name === "AbortError"`，归为正常中断 | 点击停止后保留已输出正文，零红色报错 |
| 弱网刷新或断线续传重复拼字 | 无游标直接重连重新追加 | 持久化 `runId + lastSeq`，续传按 `seq > lastSeq` 去重 | 刷新后自动接上剩余帧，不重字、不缺字 |

## 四、三个常见误区

### 误区一：`abort()` 之后就安全了

现象是偶发的内容错位。abort 只是通知，不是同步等待；已经 resolve 的 promise 回调、已入队的微任务都会继续跑。必须靠 requestId 守卫。

### 误区二：用 messageId 做唯一键

「重新生成」是同一个 messageId 产生不同内容；两个并发请求的 messageId 相同，你就无法区分。唯一键应该是 `requestId`，messageId 是「这段内容属于哪条消息」的归属关系。

### 误区三：把 seq 当成「一定会连续」

网络重连、服务端并行 worker、负载均衡都可能让 seq 跳号或重复。客户端能做的只有：丢弃重复、容忍跳号（不要期待 seq+1 一定来）、并在发现缺口时选择「继续累计」或「重新拉全量」，不能假设连续。

## 五、边界与代价

requestId 守卫的成本是每个回调都要带上下文，写起来啰嗦；但它换来的是「任何情况下内容不会串」这条硬保证，值得。

续写需要服务端配合：服务端要把已生成的内容按 seq 缓存一段时间（内存或 Redis），过期后只能整段重来。做缓存要设上限（比如 5 分钟 / 单用户 3 个并发流），否则是内存泄漏源。

多标签页的完整方案通常要服务端会话锁或广播（WebSocket）。如果只做前端，至少要在 `storage` 事件里监听其它标签页的写入并提示「会话已在别处更新」。

反例：单轮、无状态、不允许并发的场景（比如一次性的文本润色），不需要 requestId + seq 这套，一个全局 `loading` 就够了。判断标准是「同一个 UI 位置是否可能被两次请求写」。

## 六、动手任务

第一，把示例跑一遍，确认在「旧请求延迟回调 + 新请求已开始」时不会串内容。

第二，故意让假服务端重复发送同一个 seq，验证客户端丢弃了它（打印丢弃计数）。

第三，把「用户停止」与「网络错误」两条路径分别实现，要求前者不产生 error 状态、后者产生可重试的错误态，并写出两者的状态转换断言。

## 七、一句话总结

- 每个请求一个 requestId，所有写入先断言身份，别指望 abort 能当同步屏障。
- 停止 ≠ 失败：前者保留内容不报错，后者要可重试。
- 去重用 `seq <= lastSeq`，续写用游标，服务端要给缓存与上限。
- finally 里改全局状态前，先确认自己还是当前请求。
- 唯一键用 requestId + clientId，messageId 只表示归属。

---

## 过关验收清单

- [ ] 连续快速点击 3 次「重新生成」，前 2 个旧请求的残留 chunk 全部被 `requestId` 拦截丢弃，绝不污染第 3 次输出。
- [ ] 旧请求的 `finally` 块不会错误清空新请求的 `streaming` 状态。
- [ ] 模拟网络闪断后带 `seq` 重连续写，文本无重复拼接、无丢字。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 Haolo Space 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/agent-frontend)
- 🧭 章节导航：[← 上一篇：02 · 增量渲染：token 到屏幕之间要过几道闸](/blog/posts/agent-frontend-roadmap-02-incremental-rendering/) ｜ [路线目录](/blog/agent-frontend-roadmap/) ｜ [下一篇：04 · 消息模型：把一条消息拆成 part，而不是一坨字符串 →](/blog/posts/agent-frontend-roadmap-04-message-parts-model/)
