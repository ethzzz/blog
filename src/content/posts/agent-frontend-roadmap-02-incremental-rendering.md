---
title: "02 · 增量渲染：token 到屏幕之间要过几道闸"
published: 2026-12-14T10:00:00+08:00
updated: 2027-01-02
description: "拆解流式 token 到屏幕渲染的四道闸门：按帧节流合并（rAF/throttle）、Markdown 稳定前缀防围栏闪屏、粘底不抢滚动手势，以及 NDJSON 增量结构化解析。"
tags: ["AI Agent", "流式链路", "学习路线"]
category: "AI Agent前端学习路线"
draft: false
---

> **教材学习卡 · 阶段 1：流式链路（2/3）**
> - **先修要求**：已完成 [01 · 用 fetch + ReadableStream 手搓可靠的流](/blog/posts/agent-frontend-roadmap-01-sse-fetch-readable-stream/)。
> - **预计学时**：约 48 分钟。
> - **本章目标**：① 用 `rAF`/节流队列把高频 token 合并为按帧提交；② 解决流式 Markdown 未闭合围栏闪烁与自动滚底不抢夺用户手势的问题。
> - **随堂自测**：前往 [Haolo Space 交互阅读器](https://haolo.cloud/learn/languages/agent-frontend) 打卡进度与作答 4 道自测题。

## 一、先看一个会出事的场景

第一个版本通常是「收到一个 token 就 setState」：

```ts
onFrame((f) => setMessages((prev) => updateLast(prev, (m) => m.text + f.data)))
```

一个 800 字的回复，服务端吐 1200 个 token，于是 1200 次状态更新。React 会把它们批处理，但**批处理只合并同一事件循环内的更新**——流式回调是异步的，一次一个宏任务，于是你得到 1200 次提交。每次提交都要重新跑一遍整棵对话树的 render，其中包含 Markdown 解析和语法高亮。中端安卓上表现为：字一个个往外蹦，同时整个页面滚动卡成 PPT。

第二个场景更难看：**半截 Markdown 把整页样式带崩**。回复里正在输出一段代码块：

````markdown
这里是说明文字

```ts
const a = 1
```

后面的解释……
````

当流到 ```` ```ts ```` 而还没到收尾的 ```` ``` ```` 时，整段后续内容都被当成代码块 —— 页面突然变成一大块等宽灰底，等流完再「啪」地恢复。如果这时用户正在往上看历史消息，布局高度已经变了，滚动位置会跳。

第三个场景是「滚动打架」。有人每帧 `scrollToBottom()`：用户往上翻想看前面的内容，每来一个 token 就被拽回底部，完全无法阅读。

## 二、原理：它到底怎么运作

第一，**渲染频率应该由帧率决定，而不是由 token 频率决定**。屏幕 60Hz，人眼在 16ms 内看不到差别。把 token 先收进缓冲区，用 `requestAnimationFrame` 或 16~50ms 的定时器合并提交，1200 次更新压到 20~75 次，视觉上反而更连贯（真实产品的打字机效果本来也是匀速的，不是跟着 token 抖）。

第二，**Markdown 要区分「稳定前缀」与「尾部」。** 一段正在增长的 markdown，只有到最后一个空行为止的部分是稳定的；尾部可能正处于一个未闭合的代码块/表格/链接里。成熟做法是只对稳定前缀做完整解析，尾部按纯文本渲染（或用轻量行内解析），流结束后再整体解析一次。这样既不会样式崩，也不会每帧全量 re-parse。

第三，**增量解析的复杂度是有代价的。** 有人干脆每帧把整段文本重新 `md.render()` 一次，文本长到几千字后每次都要几十毫秒 —— 一帧就没了。要么做稳定前缀缓存（记住「前 N 个字符的解析结果」），要么只在稳定前缀变长时才重算。

第四，**自动滚动要区分「用户是否在底部」。** 判据是 `scrollHeight - scrollTop - clientHeight < 阈值`（比如 40px）。在底部才跟随；用户一旦往上翻就锁定，并显示「有新内容，点此回到底部」。这句话比任何性能优化都更能提升体感。

第五，**流式 JSON 是另一类问题。** 如果服务端流的是结构化输出（JSON），你不能等流完再 parse —— 要用增量解析器，或者用「按行 NDJSON」把大 JSON 拆成可独立解析的小块。试图用正则修补 JSON 是死路。

## 三、代码逐行

下面实现一个 `TokenMerger`：把任意频率的 token 收进缓冲，按固定节流窗口合并提交，并且提供「稳定前缀」切分函数。示例用 `setTimeout` 模拟屏幕帧，浏览器里换成 `requestAnimationFrame` 即可。

关键行说明：

第一，`pending` 累积、`flush` 一次性提交并清空。**提交的是增量而不是全量**，订阅方自己决定怎么拼 —— 这样即使是 React 外部 store 也能做细粒度更新。

第二，`schedule()` 里用 `timer === null` 做去重，保证一帧只排一次 flush；否则每个 token 都排一个定时器，等于没节流。

第三，`stablePrefix()` 找最后一个 `\n\n` 作为稳定边界，并额外检查「未闭合的代码围栏」：数一下前缀里 ```` ``` ```` 出现次数，奇数说明还在代码块里，把边界回退到那个围栏之前。这一步是「样式不崩」的关键。

第四，`pendingChars` 暴露给 UI 用于显示「正在输入」，但它不应该触发重渲染 —— 放在 ref 里，只在 flush 时连同文本一起提交。


## 完整示例代码

```ts
// af-02 可运行示例：token 合并器 + Markdown 稳定前缀切分
// 运行方式：tsx af-02.ts

type Listener = (delta: string, full: string) => void

/** 把高频 token 合并成低频提交；提交的是增量 */
function createTokenMerger(intervalMs = 50) {
  let pending = ''
  let full = ''
  let timer: ReturnType<typeof setTimeout> | null = null
  const listeners = new Set<Listener>()

  const flush = () => {
    timer = null
    if (!pending) return
    const delta = pending
    pending = ''
    full += delta
    for (const fn of listeners) fn(delta, full)
  }

  return {
    push(token: string) {
      pending += token
      if (timer === null) timer = setTimeout(flush, intervalMs)
    },
    /** 流结束：立刻把残留提交掉 */
    end() {
      if (timer !== null) clearTimeout(timer)
      flush()
    },
    subscribe(fn: Listener) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    get text() {
      return full
    },
  }
}

/**
 * 稳定前缀：最后一个空行为界；若前缀里代码围栏为奇数，回退到围栏之前。
 * 返回 { stable, tail }，stable 可以整体解析 markdown，tail 只当纯文本渲染。
 */
function stablePrefix(text: string): { stable: string; tail: string } {
  let cut = text.lastIndexOf('\n\n')
  if (cut < 0) return { stable: '', tail: text }
  cut += 2
  const head = text.slice(0, cut)
  const fences = (head.match(/^```/gm) || []).length
  if (fences % 2 === 1) {
    const lastFence = head.lastIndexOf('```')
    // 回退到围栏所在行的行首
    const lineStart = head.lastIndexOf('\n', lastFence - 1) + 1
    return { stable: text.slice(0, lineStart), tail: text.slice(lineStart) }
  }
  return { stable: head, tail: text.slice(cut) }
}

// ---- 演示一：稳定前缀（同步，先输出）----
const partial = '说明文字\n\n```ts\nconst a = 1\n'
console.log(stablePrefix(partial))
// { stable: '说明文字\n\n', tail: '```ts\nconst a = 1\n' }

// ---- 演示二：token 合并（异步，稍后输出）----
const merger = createTokenMerger(50)
let flushes = 0
merger.subscribe((_delta, full) => {
  flushes++
  if (flushes <= 3) console.log('flush#', flushes, '长度', full.length)
})

const tokens = Array.from({ length: 800 }, (_, i) => String.fromCharCode(0x4e00 + (i % 200)))
const t0 = Date.now()
tokens.forEach((tk, i) => setTimeout(() => merger.push(tk), i * 5))
setTimeout(() => {
  merger.end()
  console.log('总字符', merger.text.length, '期望 800', 'flush 次数', flushes, '耗时约', Date.now() - t0, 'ms')
}, tokens.length * 5 + 200)
```

### 核心对照：流式高频更新的四种调度策略

| 策略 | 适用场景 | 吞吐表现 | 典型翻车点 |
| --- | --- | --- | --- |
| 每 token 直接 `setState` | 仅限 1–2 句短提示 | 800 字触发上千次 React Commit，低端机掉帧 | 滚动卡成 PPT、主线程被 Markdown 重解析占满 |
| `debounce` 防抖 | 搜索框联想输入（**不适合流式**） | 持续吐字期间永远不触发，结束才整段闪现 | 用户误以为卡死，流式体验归零 |
| `requestAnimationFrame` / 16–50ms 节流合批 | **主流对话与工作台（推荐）** | 1200 次 token 压成 20–60 次帧提交，体感匀速丝滑 | 流结束 `done` 必须同步 `flush()`，防吞掉尾字 |
| 稳定前缀缓存 + 尾部纯文本 | 含长代码块/表格的深度技术回答 | 已闭合段落零重解析，未闭合围栏不闪屏 | 需正确统计奇数个 ```` ``` ```` 回退到行首 |

## 四、三个常见误区

### 误区一：用 debounce 做节流

debounce 的语义是「等安静下来再执行」，流式输出永远不会安静，于是表现为「一直不显示，最后一次性刷出来」。要的是**节流（throttle）**：固定窗口内最多执行一次，且窗口结束时一定执行（trailing）。

### 误区二：把 Markdown 解析写在 render 里

`const html = useMemo(() => md.render(text), [text])` 看起来已经优化了，但 `text` 每帧都变，memo 每次失效。真正的优化是**降低 text 的变化频率**（节流），或者**只解析稳定前缀**（缓存），二者都不做的话，任何 memo 都只是心理安慰。

### 误区三：每帧强制滚到底

现象是用户上翻读历史时被不断拽回底部。正确做法是「粘底」策略：只在用户处于底部时跟随，并提供一个「回到底部」的入口。顺带一提，`scrollTo({ behavior: 'smooth' })` 在流式场景里会互相打断，一般直接用 `scrollTop = scrollHeight` 更稳。

## 五、边界与代价

节流窗口不是越小越好。16ms 会让 React 每秒提交 60 次，长对话里仍然重；50ms（20fps）在打字机效果下已经足够流畅，而且提交次数降到 1/3。建议把窗口做成可调（低端设备 60~80ms，桌面 16~32ms）。

稳定前缀解析的代价是代码复杂度：你要处理围栏、表格、脚注等「可能跨行闭合」的结构。折中方案是只对代码围栏做特殊处理（最常见、破坏性最大），其它结构交给流结束后的整体解析。

反例：如果回复通常只有一两句话（比如表单填写的建议文案），整套节流 + 稳定前缀就是过度设计，直接把最后一个 chunk 设成 state 反而更简单。判断标准是「单次回复是否会长到影响帧率」。

## 六、动手任务

第一，把 `TokenMerger` 接上一个假的 token 源（每 5ms 吐一个随机汉字，共 800 个），统计 flush 次数与总字符数，确认字符不丢不重。

第二，写 `stablePrefix()` 的单测：输入「文字 + 未闭合代码块」，断言返回的稳定部分不含未闭合围栏。

第三，实现「粘底」判定函数 `isNearBottom(el, threshold)`，并用三个场景验证：在底部、距底部 20px、上翻一屏。

## 七、一句话总结

- 渲染频率跟屏幕走，不跟 token 走：节流合并，别 debounce。
- Markdown 只解析稳定前缀，未闭合围栏要回退，流完再整体解析一次。
- 自动滚动是「粘底」不是「锁底」，用户上翻就别抢。
- 结构化输出用增量解析或 NDJSON，别用正则修 JSON。
- 节流窗口要按设备可调，16ms 不一定比 50ms 更流畅。

---

## 过关验收清单

- [ ] 模拟每 5ms 推送 1 个 token，渲染提交频率稳定在每帧 1 次（<= 60fps），React 重渲染次数下降一个数量级。
- [ ] 用户在流式输出途中向上翻看历史消息时，界面立即暂停自动滚底；滚回底部后再自动恢复贴底。
- [ ] 流式输出未闭合的代码块或表格时，页面不出现剧烈跳动或排版崩溃。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 Haolo Space 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/agent-frontend)
- 🧭 章节导航：[← 上一篇：01 · SSE 不是 EventSource：用 fetch + ReadableStream 手搓一条可靠的流](/blog/posts/agent-frontend-roadmap-01-sse-fetch-readable-stream/) ｜ [路线目录](/blog/agent-frontend-roadmap/) ｜ [下一篇：03 · 竞态、取消与断点续写：让一条流只属于一个请求 →](/blog/posts/agent-frontend-roadmap-03-race-cancel-and-resume/)
