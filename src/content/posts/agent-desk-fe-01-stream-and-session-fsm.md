---
title: '前端 01 · fetch + ReadableStream 消费层、Last-Event-ID 断线续传与多会话状态机'
published: 2026-12-23T21:40:00+08:00
updated: 2027-01-02T21:40:00+08:00
description: '搭建 AgentDesk React 19 前端底座：用 fetch + ReadableStream 实现抗半包与 UTF-8 截断的 SSE 消费层，落地帧级批量提交、Last-Event-ID 刷新续传、双端真取消，以及多会话并发不串流的状态机。'
tags: [前端, AgentDesk, Agent, React, TypeScript, SSE, 状态机]
category: AgentDesk全栈实战
draft: false
---

> [!NOTE]
> [项目总览与事件协议](/blog/posts/agent-desk-00-overview/) · [下一篇：前端 02 Message Parts 与工具卡片](/blog/posts/agent-desk-fe-02-parts-and-tool-cards/) · [对应后端 01](/blog/posts/agent-desk-be-01-runtime-and-sse/) · [理论对照：② 01 SSE 消费](/blog/posts/agent-frontend-roadmap-01-sse-fetch-readable-stream/) · [② 03 竞态与中断](/blog/posts/agent-frontend-roadmap-03-race-cancel-and-resume/) · [② 05 多会话状态机](/blog/posts/agent-frontend-roadmap-05-session-state-machine/)

写普通 ChatGPT 套壳页，一个 `useState("")` 加 `EventSource` 好像就能跑起来；可一接到 AgentDesk 这种多步、多会话、带鉴权、可中断可审批的真实工作台，这套玩具写法会立刻露出四个硬伤：

1. **原生 `EventSource` 局限太大**：无法自定义 `Authorization` 请求头，遇到 `401`/`403`/`429` 拿不到响应体错误码，还会自己盲目无限重连；
2. **多会话串流事故**：用户在会话 A 发起一个 40 秒的长任务，切去会话 B 看历史，会话 A 推来的 `answer.delta` 直接写进了会话 B 的屏幕；
3. **高频 token 把主线程打满**：模型每秒吐 80 个小 chunk，每次 `setState` 都触发 React 重渲染与整篇 Markdown 解析，页面风扇起飞、输入框打字卡顿；
4. **刷新丢失与假取消**：一刷新页面流断了只能干等；点了停止只断前端连接，后台还在继续烧 Token。

这一篇用 React 19 + TypeScript + Zustand 把流式底座和多会话状态机一次写透（底层原理可对照 [AI Agent 前端实战 01–05](/blog/agent-frontend-roadmap/)）。

### 前端文件地图

| 文件（`ui/src/`） | 职责 |
| --- | --- |
| `contracts/agentEvents.ts` | 与后端 9 类 SSE 事件严格对齐的判别联合类型（Discriminated Union） |
| `stream/AgentStreamClient.ts` | `fetch + ReadableStream` 抗截断 SSE 解析器、指数退避重连与 `Last-Event-ID` 续传 |
| `stream/deltaBatcher.ts` | 基于 `requestAnimationFrame` 的流式 delta 合帧提交器 |
| `store/sessionMachine.ts` | 按 `sessionId` 隔离的有限状态机与 `seq` 幂等去重护盾 |

## 1. 先锁死事件联合类型（`contracts/agentEvents.ts`）

用 TypeScript 判别联合类型把总览里的 9 类 SSE 事件固化下来，消费层一个 `switch (ev.type)` 即可获得完整类型推导与穷尽检查：

```ts
export type AgentEvent =
  | { type: "run.started"; seq: number; runId: string; sessionId: string; maxSteps: number; budgetTokens: number }
  | { type: "thought.delta"; seq: number; runId: string; step: number; partId: string; delta: string }
  | { type: "tool.call"; seq: number; runId: string; step: number; partId: string; tool: string; risk: "READ_ONLY" | "WRITE_CONFIRM"; args: Record<string, unknown> }
  | { type: "approval.required"; seq: number; runId: string; approvalId: string; partId: string; tool: string; args: Record<string, unknown>; argsSchema: Record<string, unknown>; expiresAt: string }
  | { type: "run.paused"; seq: number; runId: string; reason: "waiting_approval"; approvalId: string }
  | { type: "tool.result"; seq: number; runId: string; step: number; partId: string; ok: boolean; rejected?: boolean; summary: string; artifactId?: string; latencyMs: number }
  | { type: "answer.delta"; seq: number; runId: string; partId: string; delta: string }
  | { type: "usage.updated"; seq: number; runId: string; step: number; promptTokens: number; completionTokens: number; costUsd: number; contextRatio: number }
  | { type: "run.finished"; seq: number; runId: string; status: "completed" | "cancelled"; totalMs: number; totalCostUsd: number }
  | { type: "run.failed"; seq: number; runId: string; errorCode: string; message?: string };
```

## 2. 抗半包、抗乱码、可续传的 `AgentStreamClient`

网络 TCP 分块不会替你对齐换行符，也不会替你对齐中文 UTF-8 3 字节边界。消费层必须守住三条规则：
1. `new TextDecoder("utf-8")` 解码必须传 `{ stream: true }`，防止汉字被劈成两半出现 `` 乱码；
2. 维护行缓冲 `buffer`，按 `\r?\n\r?\n` 切完整 SSE 帧，忽略 `: ping` 心跳注释行；
3. 记住最新成功消费的 `lastSeq`（同步写入 `sessionStorage`）：遇到网络瞬断且非用户主动取消时，携带 `Last-Event-ID: <lastSeq>` 做最多 3 次指数退避重连；页面刷新后也能直接从 `sessionStorage` 读回 `runId + lastSeq` 无缝追平！

```ts
export class AgentStreamClient {
  private abortController: AbortController | null = null;
  private lastSeq = 0;

  constructor(
    private readonly runId: string,
    initialSeq: number,
    private readonly onEvent: (ev: AgentEvent) => void,
    private readonly onTransportError: (err: Error) => void,
  ) {
    this.lastSeq = initialSeq;
  }

  async connect(maxRetries = 3): Promise<void> {
    let attempt = 0;
    while (attempt <= maxRetries) {
      this.abortController = new AbortController();
      try {
        const res = await fetch(`/api/runs/${this.runId}/events`, {
          method: "GET",
          headers: {
            Accept: "text/event-stream",
            ...(this.lastSeq > 0 ? { "Last-Event-ID": String(this.lastSeq) } : {}),
          },
          credentials: "include",
          signal: this.abortController.signal,
        });
        if (!res.ok || !res.body) {
          throw new Error(`SSE_HTTP_${res.status}`);
        }
        await this.consumeStream(res.body);
        return; // 正常到达 run.paused / run.finished，服务端关闭连接
      } catch (err) {
        if (this.abortController.signal.aborted) return; // 主动断开，不再重连
        attempt++;
        if (attempt > maxRetries) {
          this.onTransportError(err instanceof Error ? err : new Error(String(err)));
          return;
        }
        await new Promise((r) => setTimeout(r, 400 * 2 ** (attempt - 1)));
      }
    }
  }

  private async consumeStream(body: ReadableStream<Uint8Array>): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? ""; // 留住不完整的半帧

      for (const frame of frames) {
        if (!frame.trim() || frame.startsWith(":")) continue; // 跳过心跳注释
        let eventName = "message";
        const dataLines: string[] = [];
        for (const line of frame.split(/\r?\n/)) {
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
        }
        if (dataLines.length === 0) continue;
        const parsed = JSON.parse(dataLines.join("\n")) as Omit<AgentEvent, "type">;
        const ev = { ...parsed, type: eventName } as AgentEvent;
        if (ev.seq > this.lastSeq) {
          this.lastSeq = ev.seq;
          this.onEvent(ev);
        }
      }
    }
  }

  disconnect(): void {
    this.abortController?.abort();
  }
}
```

## 3. 帧级合批器（`deltaBatcher.ts`）：把每秒 80 次写入压到 60fps 内

`thought.delta` 与 `answer.delta` 是高频事件，如果每收到 2 个字就触发一次 Zustand `set()`，React 渲染队列会迅速堆积。把文本类 delta 先收进一个内存 `Map<partKey, string>`，只在下一个 `requestAnimationFrame`（或 32ms 兜底定时器，防止后台标签页 rAF 暂停导致堆积）到来时一次性冲刷进 store；而结构化事件（`tool.call`、`approval.required`、`run.finished`）到来前先立刻 `flush()` 保证严格顺序——既不乱序，又让页面丝滑稳定在 60fps。

## 4. 多会话并发状态机与双端真取消（`sessionMachine.ts`）

AgentDesk 允许用户在左侧同时打开 3 个会话，**会话 A 后台跑着 6 步沙箱分析，用户照常切到会话 B 提问，绝不能切会话就杀流或串流**。

状态模型的核心原则是：**按 `sessionId` 建 Map，每条会话各自一台独立状态机**，绝不用全局 `isLoading` 或 `currentStream`：

```text
idle ──(POST /api/runs)──▶ streaming ──(run.paused)──▶ paused_for_approval
                              │   ▲                          │
              (POST /cancel)  │   └──(POST /approve 成功)────┘
                              ▼
                          cancelling ──(run.finished: cancelled)──▶ idle
```

状态机防串流与幂等的三把锁：
1. **事件强绑定 `runId`**：消费回调只更新 `sessions[sessionId]` 中 `activeRunId === ev.runId` 的那一台状态机；过期 Run 的残余事件直接丢弃。
2. **`lastAppliedSeq` 单调护盾**：就算断线重连把 `seq = 12` 推了两遍，只要 `ev.seq <= session.lastAppliedSeq`，reducer 直接短路返回原状态，彻底杜绝「文本重复拼接」或「工具卡片长出两张」。
3. **双端真取消流程**：用户点「停止」时，状态机先切到 `cancelling`（禁用停止按钮防连点），先发 `POST /api/runs/{runId}/cancel` 通知 Spring Boot `CancellationRegistry` 立即掐断上游模型与沙箱，等待收到后端终态 `run.finished(status="cancelled")` 或 3 秒超时兜底后再关闭本地 `AgentStreamClient`。

## 验收清单

- [ ] 在 Chrome DevTools Network 面板切到 Slow 3G 并手动离线 2 秒再恢复，验证 `AgentStreamClient` 自动携带 `Last-Event-ID` 重连，无丢字、无重复工具卡片、无中文乱码。
- [ ] 在会话 A 发起长任务后立刻切到会话 B 发起新任务，验证两端独立流式更新、互不串流，切回会话 A 看到完整已累积进度。
- [ ] 任务进行到第 2 步时直接按 F5 刷新浏览器，验证页面从持久化 `runId + lastSeq` 自动续接事件流并补齐期间全部过程。
- [ ] 点击「停止」按钮，确认浏览器触发 `POST /api/runs/{runId}/cancel` 且后端日志立即中止上游模型连接。

[下一篇 · 前端 02：Message Parts 模型、细粒度订阅与 JSON Schema 动态工具卡片](/blog/posts/agent-desk-fe-02-parts-and-tool-cards/)
