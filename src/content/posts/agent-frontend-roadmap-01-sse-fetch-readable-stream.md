---
title: "01 · SSE 不是 EventSource：用 fetch + ReadableStream 手搓一条可靠的流"
published: 2026-12-14T09:30:00+08:00
updated: 2027-01-02
description: "摒弃 EventSource 的 GET 与无鉴权局限，用 fetch + ReadableStream + TextDecoder({ stream: true }) 手写抗半包、抗 UTF-8 跨块截断与可控取消的 SSE 流式消费层。"
tags: ["AI Agent", "流式链路", "学习路线"]
category: "AI Agent前端学习路线"
draft: false
---

> **教材学习卡 · 阶段 1：流式链路（1/3）**
> - **先修要求**：已完成 [00 · AI Agent 前端实战总览](/blog/posts/agent-frontend-roadmap-00-overview/)，熟悉 `fetch` 与基础异步 JS（零基础可先过 [① AI 应用开发 04 篇](/blog/posts/ai-app-roadmap-04-streaming-sse/)）。
> - **预计学时**：约 50 分钟。
> - **本章目标**：① 彻底抛弃 `EventSource` 局限；② 用 `fetch` + `ReadableStream` + `TextDecoder({ stream: true })` 写出抗半包与 UTF-8 截断的 SSE 解析器；③ 正确区分 `AbortError` 正常取消与断线重连。
> - **随堂自测**：前往 [Haolo Space 交互阅读器](https://haolo.cloud/learn/languages/agent-frontend) 打卡进度与作答 4 道自测题。

## 一、先看一个会出事的场景

第一版基本都是这么写的：

```ts
const es = new EventSource('/api/chat?q=' + encodeURIComponent(q))
es.onmessage = (e) => append(e.data)
```

本地跑得通，上线三件事同时爆。第一，问题一长就 414（URL 太长），因为 EventSource 只能 GET，把 prompt 塞进 query 是唯一办法。第二，要带 `Authorization` 头、要带 traceId、要按用户限流，全都做不到 —— EventSource 不支持自定义请求头。第三，也是最隐蔽的：网络抖动一下，浏览器会自动重连，**而且默认从断开处重放**，服务端如果没实现 `Last-Event-ID`，用户会看到回复从头再来一遍，或者两段回复拼成一句鬼话。

第二个场景是「乱码」。有人把 `fetch` 的流读出来了，但中文偶尔变成 `锟斤拷`：

```ts
const reader = res.body!.getReader()
let text = ''
while (true) {
  const { done, value } = await reader.read()
  if (done) break
  text += new TextDecoder().decode(value)   // ← 少了一个参数
}
```

少的是 `{ stream: true }`。UTF-8 里一个汉字占 3 字节，网络分片不会照顾字符边界，一个 chunk 很可能在汉字中间被切断。`decode` 默认认为「这段字节是完整的」，遇到残字节直接替换成 U+FFFD，而且**残字节被丢掉**，下一片接着解就永远补不回来了。

第三个场景是「半包」。有人按 chunk 直接 `JSON.parse`：

```ts
const { value } = await reader.read()
handleEvent(JSON.parse(new TextDecoder().decode(value)))
```

一次 `read()` 拿到的可能是「半个事件」，也可能是「一个半事件」。SSE 的边界是**空行**，不是 chunk。

## 二、原理：它到底怎么运作

第一，`text/event-stream` 是一个**行协议**。一个事件由若干 `field: value` 行组成，以空行结束。`data` 可以出现多次，按出现顺序用 `\n` 拼接；`event` 指定事件名；`id` 写入重连游标；`retry` 给重连间隔毫秒；以 `:` 开头的是注释行（常用来发心跳，防止中间层 60 秒空闲断连）。所以解析器的正确姿势是**维护一个缓冲区，按 `\n\n` 切帧，切不开就留着等下一片**。

第二，`ReadableStream` 的 `read()` 返回的是**字节块**，不是事件。`TextDecoder({ stream: true })` 的作用是让解码器保留跨块的不完整字节序列，下一块到来时接上。别忘了最后 `decode()` 一次（不带 stream）把残余字节冲出来。

第三，浏览器对 `fetch` 流的可读性有一个门槛：响应头必须有 `Content-Type: text/event-stream`，并且中间层不能缓冲。nginx 默认会对上游响应做缓冲，表现为「服务端日志显示已经吐了 20 个事件，浏览器一次收到全部」—— 必须 `proxy_buffering off;`（本站 SSE 已配）。同理 CDN、压缩中间件也可能整段缓冲，这层排查不能只盯前端。

第四，取消要用 `AbortController`。`controller.abort()` 之后 `read()` 会抛 `AbortError`，**这是正常路径不是异常**，要单独识别，否则「用户点了停止」会弹一个红色报错。

第五，重连不是免费的。EventSource 的自动重连语义是「重放」，对你的 token 流来说等于重复计费、重复追加。生产做法是自建：记住最后一个已提交的 `seq`，重连时带上 `?after=<seq>` 或 `Last-Event-ID`，服务端从那里续发；做不到续发就必须**整段重来并清空旧内容**，绝不能两段拼一起。

## 三、代码逐行

下面的 `parseSSEStream` 把上面几条都落到代码里，`main` 里用「故意在多字节字符中间切断」的分片模拟真实网络，验证不会出乱码、不会把半个事件当事件。

关键行说明：

第一，`new TextDecoder('utf-8')` 只创建一次。每次 `read` 都新建解码器会丢状态，跨块字节接不上。

第二，`decoder.decode(value, { stream: true })` —— 这个参数是「允许不完整」的开关，漏了就出替换字符。

第三，`buffer += chunk` 后 `while ((idx = buffer.indexOf('\n\n')) >= 0)`。用 `while` 不是 `if`：一次 read 可能带来 3 个事件；用 `if` 会让后两个滞留到下一次 read，表现为「回复一顿一顿」。

第四，`line.startsWith('data:')` 时取 `line.slice(5).replace(/^ /, '')`。SSE 规定字段名后可以有一个空格，去掉一个就好，不要 `trim()` —— 否则数据里的行首空格（markdown 缩进、代码块）会被吃掉。

第五，`finish()` 里再调一次 `decoder.decode()` 把尾部字节冲出来，并处理没有空行结尾的最后一个事件。流被服务端正常关闭时，最后一条往往不带结尾空行。


## 完整示例代码

```ts
// af-01 可运行示例：手写 SSE 解析器 + 故意在多字节字符中间切断的分片
// 运行方式：tsx af-01.ts（无依赖，浏览器里也能跑）

type Frame = { event: string; data: string; id?: string }

/** 把字节流切成完整的 SSE 帧；跨块的残包留在闭包里 */
function createSSEParser(onFrame: (f: Frame) => void) {
  const decoder = new TextDecoder('utf-8')
  let buffer = ''

  const emit = (raw: string) => {
    if (!raw.trim()) return
    let event = 'message'
    let id: string | undefined
    const dataLines: string[] = []
    for (const line of raw.split('\n')) {
      if (!line || line.startsWith(':')) continue // 空行与注释（心跳）
      const colon = line.indexOf(':')
      const field = colon === -1 ? line : line.slice(0, colon)
      // 只去掉字段名后的一个空格，绝不 trim（会吃掉 markdown 缩进）
      const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '')
      if (field === 'data') dataLines.push(value)
      else if (field === 'event') event = value
      else if (field === 'id') id = value
    }
    if (dataLines.length) onFrame({ event, data: dataLines.join('\n'), id })
  }

  return {
    push(chunk: Uint8Array) {
      buffer += decoder.decode(chunk, { stream: true })
      let idx = buffer.indexOf('\n\n')
      while (idx >= 0) {
        emit(buffer.slice(0, idx))
        buffer = buffer.slice(idx + 2)
        idx = buffer.indexOf('\n\n')
      }
    },
    finish() {
      buffer += decoder.decode() // 冲出残余字节
      emit(buffer)               // 处理没有结尾空行的最后一帧
      buffer = ''
    },
  }
}

// ---- 验证：把同一段流按 3 字节一切，模拟跨块切断 ----
const raw = [
  'event: token\ndata: 你好\n\n',
  'event: token\ndata: 世界\n\n',
  'event: done\ndata: {"reason":"stop"}\n\n',
].join('')

const bytes = new TextEncoder().encode(raw)
const frames: Frame[] = []
const parser = createSSEParser((f) => frames.push(f))
for (let i = 0; i < bytes.length; i += 3) {
  parser.push(bytes.slice(i, i + 3))
}
parser.finish()

console.log(frames.map((f) => f.data).join('|'))
// 你好|世界|{"reason":"stop"}
console.log('帧数', frames.length) // 3
```

### 核心对照：EventSource vs fetch + ReadableStream

| 维度 | 浏览器原生 `EventSource` | `fetch` + `ReadableStream`（推荐） | 工程决策点 |
| --- | --- | --- | --- |
| 请求方法与体量 | 仅支持 `GET`，长 Prompt 触发 `414` | 支持 `POST` JSON 请求体，长度无 URL 限制 | 对话与工具上下文必须用 `POST` |
| 鉴权与自定义头 | 不支持 `Authorization` / `X-Trace-Id` | 任意自定义 Header + 同域 Cookie | 企业 SSO 与网关追踪刚需 |
| 断线重连行为 | 浏览器静默自动重放，极易重复扣费/拼重字 | 显式管理 `AbortController` 与 `Last-Event-ID` | 不支持断点续传时宁可报错重来，绝不盲目重放 |
| UTF-8 多字节边界 | 浏览器内部处理 | 必须复用单个 `TextDecoder` 且传 `{ stream: true }` | 漏传 `{ stream: true }` 会随机出现 `锟斤拷` |

## 四、三个常见误区

### 误区一：EventSource 更省事，先用着

现象是上线后加不上鉴权头、改不成 POST、重连重放。它在「公开的、只读的、GET 能表达全部参数」的场景确实更省事，但对话式产品三条全踩。判断标准很简单：需要 POST 或需要自定义头，就别考虑它。

### 误区二：`JSON.parse` 包一层就安全了

现象是偶发 `Unexpected end of JSON input`。SSE 的 `data` 是文本，不是 JSON —— 服务端如果把多个 JSON 塞进一个 data，或者你的框架自动拼接了 data 行，解析位置就会错。协议层（分帧）和载荷层（你的 JSON）必须分开解：先切帧，再解载荷，解不开就是服务端 bug，要能报出来而不是 catch 掉。

### 误区三：把 `reader.read()` 的 done 当作「回复结束」

`done` 只表示连接关了。回复结束是**业务语义**，应该由服务端发一个显式的结束事件（`event: done`，或 data 里带 `finish_reason`）。否则代理超时、服务端异常退出、用户断网，三种情况在客户端长得一模一样，你无法区分「说完了」和「说到一半断了」。

## 五、边界与代价

自己解析 SSE 的代价是你要管所有边界：心跳间隔（建议 15 秒，小于常见 60 秒空闲超时）、退避重连（1s → 2s → 4s，上限 30s，且要在用户可见的位置提示「正在重连」）、连接复用（多次对话别每次新建 TCP，`keepalive` 或复用连接池）、以及代理层的缓冲。

性能上，`buffer += chunk` 在超长回复（几万字）下会退化成 O(n²) 拷贝。真实实现里缓冲区应该用数组收集再 join，或者一旦切出完整帧就把 buffer 截断 —— 上面代码每轮都截断，所以只在「单帧跨很多 chunk」时才慢，可以接受。

反例：如果你的场景就是「一次请求一个完整 JSON」（比如摘要生成，用户不看中间过程），别硬上流式。多出的解析、取消、重连成本换不来体验提升，还会让错误处理复杂一倍。

## 六、动手任务

在仓库里新建 `stream.ts`，完成三件事：

第一，把示例里的 `parseSSEStream` 抄下来，改成接受 `Response` 的 `body`，并统计收到的帧数。

第二，构造一个 5 个事件、每个 data 含中文的字符串，用「每 3 个字节切一刀」的方式喂给你的解析器，断言输出与原文完全一致。这一步专门抓 `TextDecoder` 漏参数。

第三，故意在最后不发空行，验证 `finish()` 能把最后一个事件补出来。

## 七、一句话总结

- SSE 是行协议：按 `\n\n` 切帧，缓冲区留残包，chunk 不是事件。
- `TextDecoder` 必须 `{ stream: true }`，结束再冲一次，否则中文必乱。
- 要 POST / 要认证头，就用 `fetch` + `ReadableStream`，别用 EventSource。
- 取消走 `AbortController`，`AbortError` 是正常路径；重连必须能续发，不能续就整段重来。
- 「结束」是业务事件，不是 TCP 的 `done`。

---

## 过关验收清单

- [ ] 手写的 `createSSEParser` 在汉字被拆成单字节分片时零乱码（`TextDecoder` 单例 + `{ stream: true }` + 尾部 `decode()` 冲刷）。
- [ ] 单次 `read()` 包含半帧或 3 帧粘连时，能按 `\n\n` 准确切分且不吃掉代码块行首空格。
- [ ] 调用 `controller.abort()` 停止生成时，能识别 `AbortError` 为正常中止而非弹红报错。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 Haolo Space 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/agent-frontend)
- 🧭 章节导航：[← 返回总览：AI Agent 前端实战总览](/blog/posts/agent-frontend-roadmap-00-overview/) ｜ [路线目录](/blog/agent-frontend-roadmap/) ｜ [下一篇：02 · 增量渲染：token 到屏幕之间要过几道闸 →](/blog/posts/agent-frontend-roadmap-02-incremental-rendering/)
