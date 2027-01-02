---
title: '后端 01 · Spring Boot Agent Runtime、三道硬闸门与可续传 SSE 事件流'
published: 2026-12-23T21:15:00+08:00
updated: 2027-01-02T21:40:00+08:00
description: '搭建 AgentDesk 后端底座：用 Flyway 建立会话/运行/事件日志表，基于 Java 21 虚拟线程实现受控 ReAct 循环与三道硬闸门，落地先落库再推 SSE、Last-Event-ID 断线追平与服务端真取消。'
tags: [后端, AgentDesk, Agent, Java, Spring Boot, SSE, MySQL]
category: AgentDesk全栈实战
draft: false
---

> [!NOTE]
> [项目总览与事件协议](/blog/posts/agent-desk-00-overview/) · [下一篇：后端 02 Checkpoint 与 HITL 审批](/blog/posts/agent-desk-be-02-checkpoint-and-hitl/) · [对应前端 01](/blog/posts/agent-desk-fe-01-stream-and-session-fsm/) · [项目合集](/blog/agent-desk/) · [理论对照：③ 03 Loop 工程与故障控制](/blog/posts/agent-fullstack-roadmap-03-loop-engineering/)

把普通 Spring Boot 接口升级成 **Agent Runtime（运行时）**，第一个思维转换是：**一次用户提问不再对应一次 200ms 的同步 HTTP 响应，而是一次持续 10~90 秒、跨越多步模型推理与外部工具调用的长生命周期异步任务（Run）**。

如果把循环直接写在 `Controller` 里往 `SseEmitter` 边算边推，上线第一天就会撞上四个事故：
1. 用户手滑刷新浏览器，刚跑了 4 步的结果凭空消失，后台其实还在偷偷扣 Token；
2. 用户点了「停止」，前端 `AbortController` 断了连接，服务端却不知道，上游大模型照旧把剩余 3000 个 Token 生成完；
3. 模型陷入工具调用死循环，一路把单次请求的预算打爆；
4. 两个线程并发往同一个 `SseEmitter` 写心跳帧和业务帧，直接抛出 `IllegalStateException` 断流。

这篇从零搭好 AgentDesk 后端运行时的四块核心地基，把这四个坑一次根治。

### 后端文件地图

| 类 / 文件 | 职责 |
| --- | --- |
| `db/migration/V1__agent_runtime.sql` | 建立 `agent_sessions`、`agent_runs`、`agent_events` 三张基础运行表 |
| `runtime/EventStore.java` | 单调递增 `seq` 写事件日志 + 按 `afterSeq` 顺序回放 |
| `runtime/SseHub.java` | 管理 `runId -> SseEmitter` 订阅、单线程串行发送与心跳保活 |
| `runtime/CancellationRegistry.java` | 登记在途运行的取消信号与在途 HTTP 调用句柄，实现真取消 |
| `runtime/AgentRuntimeService.java` | ReAct 执行主循环、三道硬闸门与对接模型网关透传 |

## 1. 数据建模：事件表是唯一真相源（`V1__agent_runtime.sql`）

坚持第一条架构铁律：**SSE 只是实时通知通道，`agent_events` 才是事实账本**。哪怕网络闪断 3 次或用户切换标签页回来，只要拿着最后收到的 `seq` 重连，就能 100% 不丢不重地回放历史并无缝切回实时流：

```sql
CREATE TABLE agent_sessions (
  id          VARCHAR(36)  PRIMARY KEY,
  user_id     VARCHAR(64)  NOT NULL,
  title       VARCHAR(120) NOT NULL DEFAULT '新任务',
  created_at  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_sessions_user_time (user_id, updated_at DESC)
);

CREATE TABLE agent_runs (
  id              VARCHAR(36)  PRIMARY KEY,
  session_id      VARCHAR(36)  NOT NULL,
  user_id         VARCHAR(64)  NOT NULL,
  prompt          TEXT         NOT NULL,
  status          VARCHAR(24)  NOT NULL, -- running | waiting_approval | completed | cancelled | failed
  step_count      INT          NOT NULL DEFAULT 0,
  max_steps       INT          NOT NULL DEFAULT 10,
  prompt_tokens   INT          NOT NULL DEFAULT 0,
  completion_tokens INT        NOT NULL DEFAULT 0,
  budget_tokens   INT          NOT NULL DEFAULT 24000,
  error_code      VARCHAR(64)  NULL,
  created_at      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  finished_at     TIMESTAMP(3) NULL,
  INDEX idx_runs_session (session_id, created_at DESC),
  INDEX idx_runs_user_status (user_id, status)
);

CREATE TABLE agent_events (
  run_id      VARCHAR(36)  NOT NULL,
  seq         BIGINT       NOT NULL,
  event_type  VARCHAR(32)  NOT NULL,
  payload     JSON         NOT NULL,
  created_at  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (run_id, seq)
);
```

注意 `(run_id, seq)` 复合主键：单个 Run 内的事件号 `seq` 严格从 `1` 递增（由单 Run 内存 `AtomicLong` 生成，因为同一时刻只有一个运行时线程在推进该 Run），落库有序、回放范围查询 `WHERE run_id = ? AND seq > ? ORDER BY seq ASC` 直接走聚簇主键索引，毫秒级返回。

## 2. 先落库、再广播 + `Last-Event-ID` 断线追平（`SseHub`）

`GET /api/runs/{runId}/events` 是浏览器消费事件流的唯一入口。这里最容易漏掉「**回放与实时流的无缝交接**」：如果先查历史 `seq <= 10` 发给前端，再去订阅实时流，期间刚好产生的 `seq = 11` 就会漏掉；如果先订阅再回放，则可能把 `10` 发两遍。

标准解法非常简洁——**先挂订阅缓存、再查库回放、最后按 `seq > lastSentSeq` 去重冲刷**：

```java
@Component
public final class SseHub {
    private final EventStore eventStore;
    private final Map<String, CopyOnWriteArrayList<ClientSubscription>> subs = new ConcurrentHashMap<>();

    public SseEmitter subscribe(String runId, String userId, long afterSeq) {
        // 先校验 runId 归属 userId，防止越权偷听他人运行流
        eventStore.assertOwner(runId, userId);

        SseEmitter emitter = new SseEmitter(0L); // 超时交由应用心跳与终态控制
        var sub = new ClientSubscription(emitter, afterSeq);
        subs.computeIfAbsent(runId, k -> new CopyOnWriteArrayList<>()).add(sub);

        Runnable cleanup = () -> remove(runId, sub);
        emitter.onCompletion(cleanup);
        emitter.onTimeout(cleanup);
        emitter.onError(ex -> cleanup.run());

        // 1. 回放数据库中 seq > afterSeq 的历史事件
        List<AgentEvent> history = eventStore.findAfter(runId, afterSeq);
        for (AgentEvent ev : history) {
            sub.sendOrdered(ev);
        }
        // 2. 开启实时态并冲刷回放期间缓冲的新事件（按 seq 严格去重）
        sub.markLiveAndDrain();

        // 3. 若该 Run 已进入终态或暂停态，回放完毕立即温和关闭连接
        if (eventStore.isTerminalOrPaused(runId)) {
            emitter.complete();
        }
        return emitter;
    }

    public AgentEvent emit(String runId, String eventType, Map<String, Object> payload) {
        // 铁律：先落库拿 seq，再推送在线订阅者
        AgentEvent saved = eventStore.append(runId, eventType, payload);
        var list = subs.getOrDefault(runId, new CopyOnWriteArrayList<>());
        for (ClientSubscription sub : list) {
            sub.onLiveEvent(saved);
        }
        return saved;
    }
}
```

### 生产必须注意的两个 SSE 细节

1. **单连接串行化写入**：`ClientSubscription` 内部用 `synchronized` 保护 `emitter.send(...)`，避免主循环线程和 15 秒心跳定时线程并发写同一连接抛异常；发送失败立即移除订阅，绝不影响后台 Run 继续推进。
2. **反代缓冲与超时配置**：Controller 返回 `SseEmitter` 前显式设置响应头 `X-Accel-Buffering: no` 与 `Cache-Control: no-cache`，Nginx 对应 location 配 `proxy_buffering off` 与 `proxy_read_timeout 300s`；每 15 秒发送一条 SSE 注释帧 `: ping\n\n` 防止中间网关 60 秒静默断连。

## 3. 服务端真取消：`CancellationRegistry`

为什么只靠前端 `AbortController.abort()` 不够？因为浏览器掐断 `GET /events` 只会让服务端 `SseEmitter` 触发 `onError`——**这可能是用户断网重连，也可能是用户切页面，绝不能把它等同于「取消任务」**！

因此必须把「断开监听」与「取消任务」彻底解耦：

- 刷新或断网：只断开 SSE，后台 Run 继续跑，重新连上凭 `Last-Event-ID` 接着看；
- 用户点击「停止」：前端显式调用 `POST /api/runs/{runId}/cancel`，后端触发 `CancellationRegistry.cancel(runId)`：

```java
@Component
public final class CancellationRegistry {
    private final Map<String, RunCancelToken> tokens = new ConcurrentHashMap<>();

    public RunCancelToken register(String runId) {
        RunCancelToken token = new RunCancelToken();
        tokens.put(runId, token);
        return token;
    }

    public void cancel(String runId) {
        RunCancelToken token = tokens.get(runId);
        if (token != null) {
            token.cancel(); // 置位 AtomicBoolean + 回调中止在途 HTTP/沙箱进程
        }
    }

    public void unregister(String runId) {
        tokens.remove(runId);
    }

    public static final class RunCancelToken {
        private final AtomicBoolean cancelled = new AtomicBoolean(false);
        private final CopyOnWriteArrayList<Runnable> hooks = new CopyOnWriteArrayList<>();

        public boolean isCancelled() { return cancelled.get(); }

        public void onCancel(Runnable hook) {
            if (cancelled.get()) {
                hook.run();
            } else {
                hooks.add(hook);
            }
        }

        void cancel() {
            if (cancelled.compareAndSet(false, true)) {
                hooks.forEach(Runnable::run);
            }
        }
    }
}
```

模型调用客户端（Java `HttpClient` / `RestClient`）发起流式请求前，把 `httpCall::cancel` 或工作虚拟线程的 `Thread::interrupt` 挂到 `token.onCancel(...)` 上——用户一点停止，300ms 内即可掐断上游大模型连接，立省剩余输出 Token。

## 4. ReAct 主循环与三道硬闸门（`AgentRuntimeService`）

Java 21 虚拟线程（`Executors.newVirtualThreadPerTaskExecutor()`）天生适合 Agent 这种「大量 I/O 等待模型和工具返回」的并发模型。同时外层仍挂一个 `Semaphore`（例如上限 32）控制总并发，防止突发请求把数据库连接池和模型网关打满。

```java
@Service
public final class AgentRuntimeService {
    private final ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();
    private final Semaphore concurrency = new Semaphore(32);

    public void runLoop(RunExecutionContext ctx) {
        RunCancelToken cancelToken = cancellationRegistry.register(ctx.runId());
        long deadlineNanos = System.nanoTime() + Duration.ofSeconds(90).toNanos();
        try {
            sseHub.emit(ctx.runId(), "run.started", Map.of(
                    "runId", ctx.runId(),
                    "sessionId", ctx.sessionId(),
                    "maxSteps", ctx.maxSteps(),
                    "budgetTokens", ctx.budgetTokens()));

            while (ctx.step() < ctx.maxSteps()) {
                // 闸门 1：用户真取消
                if (cancelToken.isCancelled()) {
                    finishRun(ctx, "cancelled", null);
                    return;
                }
                // 闸门 2：总耗时与 Token 预算硬限
                if (System.nanoTime() > deadlineNanos) {
                    finishRun(ctx, "failed", "RUN_TIMEOUT");
                    return;
                }
                if (ctx.totalTokens() >= ctx.budgetTokens()) {
                    finishRun(ctx, "failed", "RUN_TOKEN_BUDGET_EXCEEDED");
                    return;
                }

                int stepNo = ctx.nextStep();
                // 透传 X-Agent-Run-Id / X-Agent-Step 接入模型网关单 Run 保护
                LlmStreamResult turn = gatewayClient.streamChatWithTools(
                        ctx.runId(), stepNo, "agent-desk", ctx.messages(), ctx.toolSchemas(),
                        cancelToken,
                        thoughtDelta -> sseHub.emit(ctx.runId(), "thought.delta",
                                Map.of("step", stepNo, "partId", "th_" + stepNo, "delta", thoughtDelta)),
                        answerDelta -> sseHub.emit(ctx.runId(), "answer.delta",
                                Map.of("partId", "ans_" + stepNo, "delta", answerDelta)));

                ctx.accumulateUsage(turn.promptTokens(), turn.completionTokens(), turn.costUsd());
                sseHub.emit(ctx.runId(), "usage.updated", ctx.usagePayload(stepNo));

                // 闸门 3：若模型网关触发 429 单 Run 死循环熔断，立即优雅收口
                if (turn.gatewayBlockedCode() != null) {
                    finishRun(ctx, "failed", turn.gatewayBlockedCode());
                    return;
                }

                if (turn.toolCalls().isEmpty()) {
                    finishRun(ctx, "completed", null);
                    return;
                }

                // 进入工具分发与审批检查（详见后端 02）
                boolean paused = toolDispatcher.dispatchOrPause(ctx, stepNo, turn.toolCalls(), cancelToken);
                if (paused) {
                    return; // 已写 Checkpoint 并发出 run.paused，立即释放线程
                }
            }
            finishRun(ctx, "failed", "MAX_STEPS_EXCEEDED");
        } catch (Exception ex) {
            if (cancelToken.isCancelled()) {
                finishRun(ctx, "cancelled", null);
            } else {
                finishRun(ctx, "failed", "RUNTIME_INTERNAL_ERROR");
            }
        } finally {
            cancellationRegistry.unregister(ctx.runId());
            concurrency.release();
        }
    }
}
```

## 验收清单

- [ ] 启动一个需执行 3 步工具的 Run，在第 2 步期间强制断开 `curl` SSE 连接，3 秒后携带 `Last-Event-ID: <第2步前seq>` 重新连接，确认中间事件按 `seq` 完整补发且无重复。
- [ ] 在流式输出正文期间调用 `POST /api/runs/{runId}/cancel`，验证服务端立即中断上游模型连接，`agent_runs.status` 变为 `cancelled` 且推送 `run.finished(status="cancelled")`。
- [ ] 将 `maxSteps` 设为 `2` 触发超限，验证返回明确错误码 `MAX_STEPS_EXCEEDED` 而非吞错挂起。
- [ ] 核对模型网关 `agent_runs` 表中已成功聚合该 `runId` 的步数与总 Token。

[下一篇 · 后端 02：Checkpoint 状态机与 Human-in-the-loop 挂起、改参审批与中途纠偏](/blog/posts/agent-desk-be-02-checkpoint-and-hitl/)
