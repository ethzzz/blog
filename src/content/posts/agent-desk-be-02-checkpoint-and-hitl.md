---
title: '后端 02 · Checkpoint 状态机与 Human-in-the-loop 挂起、改参审批与中途纠偏'
published: 2026-12-23T21:20:00+08:00
updated: 2027-01-02T21:40:00+08:00
description: '拆解自主 Agent 写操作安全的核心机制：按工具风险分级触发无线程占用 Checkpoint 挂起，实现原样批准、改参再校验放行、驳回注因继续探索三种裁决，用数据库 CAS 防止并发重复执行，并支持运行中 Steer 插话纠偏。'
tags: [后端, AgentDesk, Agent, HITL, Checkpoint, Java, Spring Boot]
category: AgentDesk全栈实战
draft: false
---

> [!NOTE]
> [上一篇：后端 01 Runtime 与可续传 SSE](/blog/posts/agent-desk-be-01-runtime-and-sse/) · [下一篇：后端 03 上下文工程与双层记忆](/blog/posts/agent-desk-be-03-context-and-memory/) · [对应前端 03](/blog/posts/agent-desk-fe-03-hitl-and-steer-ui/) · [项目合集](/blog/agent-desk/) · [理论对照：③ 05 框架与状态图编排](/blog/posts/agent-fullstack-roadmap-05-frameworks-langgraph-llamaindex-crewai/)

只读工具（查文档、查日志、算公式）可以让 Agent 放手连跑 5 步；一旦涉及**写副作用**（创建工单、提交 PR 评论、改配置、发告警消息），直接放行就是生产事故的倒计时。

很多入门教程的做法是「写操作直接结束对话，返回一个草案让前端单独调业务接口」。这在单步任务里够用，但在真正的多步自主 Agent 里会断腿——因为**批准或驳回一个工具之后，Agent 往往还要基于结果继续跑第 4、5 步**（例如：用户驳回了「把优先级标为 P0」并备注「先改成 P2，再把受影响接口列表补进正文」，Agent 应该立刻理解这个反馈并重新发起一次合规的工单草稿！）。

这篇在 Spring Boot 中落地生产级的 **Checkpoint 持久化 + 三态审批续跑 + Steer 中途纠偏**。

### 后端文件地图

| 类 / 文件 | 职责 |
| --- | --- |
| `db/migration/V2__checkpoint_hitl.sql` | 建立 `agent_checkpoints`、`agent_approvals`、`agent_steer_queue` 表 |
| `checkpoint/ToolRiskLevel.java` | 三级工具风险分类（`READ_ONLY` / `WRITE_CONFIRM` / `FORBIDDEN`） |
| `checkpoint/CheckpointStore.java` | 序列化并保存/恢复运行上下文（消息栈、剩余待执行工具、已耗预算） |
| `checkpoint/ApprovalService.java` | 数据库 CAS 抢占审批锁、改参二次 Schema 校验与原地续跑 |
| `checkpoint/SteerQueue.java` | 接收运行中途用户插话，在下一循环开头原子取出注入上下文 |

## 1. 表结构设计：`agent_checkpoints` 与 `agent_approvals`

为什么把 `Checkpoint` 和 `Approval` 拆成两张表？因为一个长任务中途可能先后触发 2~3 次审批，而每次续跑只需要恢复**最新一份 Checkpoint**；审批记录则需要独立保留完整审计轨迹（模型原始参数 vs 人工修改后参数、审批人、决策时间与理由）：

```sql
CREATE TABLE agent_checkpoints (
  run_id            VARCHAR(36)  PRIMARY KEY,
  step_no           INT          NOT NULL,
  messages_json     LONGTEXT     NOT NULL, -- 当前完整上下文消息栈
  pending_calls_json JSON        NOT NULL, -- 尚未执行的同轮 tool_calls（含当前待审批项）
  used_prompt_tokens INT         NOT NULL,
  used_completion_tokens INT     NOT NULL,
  used_cost_usd     DECIMAL(10,6) NOT NULL DEFAULT 0,
  updated_at        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
);

CREATE TABLE agent_approvals (
  id                VARCHAR(36)  PRIMARY KEY,
  run_id            VARCHAR(36)  NOT NULL,
  user_id           VARCHAR(64)  NOT NULL,
  part_id           VARCHAR(64)  NOT NULL,
  tool_call_id      VARCHAR(64)  NOT NULL,
  tool_name         VARCHAR(128) NOT NULL,
  original_args     JSON         NOT NULL,
  edited_args       JSON         NULL,
  status            VARCHAR(24)  NOT NULL DEFAULT 'pending', -- pending | approved | edited | rejected | expired
  decision_reason   VARCHAR(500) NULL,
  expires_at        TIMESTAMP(3) NOT NULL,
  decided_at        TIMESTAMP(3) NULL,
  INDEX idx_approvals_run_status (run_id, status)
);

CREATE TABLE agent_steer_queue (
  id                BIGINT       AUTO_INCREMENT PRIMARY KEY,
  run_id            VARCHAR(36)  NOT NULL,
  instruction       VARCHAR(1000) NOT NULL,
  consumed          TINYINT(1)   NOT NULL DEFAULT 0,
  created_at        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_steer_run_consumed (run_id, consumed, id)
);
```

## 2. 风险分级与无线程占用挂起

每把注册进系统的工具在声明阶段就必须标明风险等级：

- **`READ_ONLY`**：纯查询与无副作用计算，直接执行并推送 `tool.result`。
- **`WRITE_CONFIRM`**：任何会改变外部状态的工具，执行前必须挂起等待人工裁决。
- **`FORBIDDEN`**：禁止自动调用的危险动作（如删表、改权限），压根不暴露进 `toolSchemas`；若模型硬编出工具名，直接返回拒绝提示。

### 关键细节：同一轮模型返回多个 `tool_calls` 怎么办？

大模型经常在一步里同时发起 2 个工具调用：`[search_kb (READ_ONLY), create_ticket (WRITE_CONFIRM)]`。处理顺序必须严谨：

1. 顺序执行前面已就绪的 `READ_ONLY` 工具，把结果立刻追加进 `messages` 并推送 `tool.result`；
2. 遇到第一个 `WRITE_CONFIRM` 工具时停下：把**当前这一条和后面尚未执行的工具调用**打包放进 `pending_calls_json` 连同 `messages` 落入 `agent_checkpoints`；
3. 创建一条 15 分钟有效的 `agent_approvals` 记录，先后推送 `approval.required`（携带 `args` 与该工具的 `argsSchema` 供前端生成编辑表单）和 `run.paused`；
4. 把 `agent_runs.status` 置为 `waiting_approval`，方法返回 `paused = true`——`AgentRuntimeService` 的 `finally` 块立刻释放 `concurrency` 信号量与虚拟线程。哪怕用户半小时后才点确认，甚至期间服务器重启发版，现场丝毫无损。

## 3. 三种人工裁决与数据库 CAS 幂等续跑（`ApprovalService`）

用户点击前端审批按钮后调用 `POST /api/runs/{runId}/approve`。为了挡住**双击、多标签页并发点击、过期审批、越权审批**四类问题，后端先在单事务里跑原子 CAS 抢占：

```java
@Service
public final class ApprovalService {

    @Transactional
    public ResumeTicket decide(String runId, String userId, ApprovalDecisionRequest req) {
        ApprovalRow row = approvalRepo.findByIdAndRun(req.approvalId(), runId)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "审批单不存在"));

        if (!row.userId().equals(userId)) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "无权操作他人审批单");
        }
        if (row.expiresAt().isBefore(Instant.now())) {
            approvalRepo.markExpired(row.id());
            throw new ResponseStatusException(HttpStatus.CONFLICT, "审批单已过期，请重新发起任务");
        }

        // 若是 edit_and_approve，必须按工具原始 JSON Schema 二次强校验，防止前端绕过校验注入非法字段
        JsonNode finalArgs = row.originalArgs();
        String newApprovalStatus = switch (req.decision()) {
            case "approve" -> "approved";
            case "edit_and_approve" -> {
                finalArgs = toolRegistry.validateArgs(row.toolName(), req.editedArgs());
                yield "edited";
            }
            case "reject" -> "rejected";
            default -> throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "无效裁决类型");
        };

        // 原子 CAS：同时锁定审批单与 Run 状态，并发请求必有且仅有一个拿到 updated == 1
        int updatedApproval = approvalRepo.casDecide(
                row.id(), newApprovalStatus, finalArgs, req.reason());
        int updatedRun = runRepo.casTransition(runId, "waiting_approval", "running");
        if (updatedApproval != 1 || updatedRun != 1) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "该审批单已被处理");
        }

        return new ResumeTicket(runId, row, req.decision(), finalArgs, req.reason());
    }
}
```

拿到 `ResumeTicket` 事务提交后，立即在异步续跑线程中恢复 `Checkpoint`，按三种裁决分别衔接回 ReAct 循环：

| 裁决类型 | 服务端续跑动作 | 喂回给模型的 `tool` 观察消息 |
| --- | --- | --- |
| `approve` | 用 `originalArgs` 执行该工具，推送 `tool.result` | 工具真实返回结果 |
| `edit_and_approve` | 用通过二次校验的 `editedArgs` 执行工具，推送带 `edited: true` 的 `tool.result` | 工具返回结果 + 备注「用户已将参数修改为 `<editedArgs>` 后批准执行」 |
| `reject` | **不执行工具**，推送 `tool.result(ok=false, rejected=true)` | `"用户拒绝了本次工具调用，原因: <reason>。请根据用户要求调整方案或直接向用户说明，严禁未经修改重复发起相同调用。"` |

> [!TIP]
> 仔细看 `reject` 这一行——**驳回不是报错终止，而是把人类的纠偏意图变成一条高权重的 Observation 喂回循环**！模型看到拒绝原因后，就能顺理成章地修改工单优先级重新提请审批，或者改走只读方案收尾。这正是「可控 Agent」和「死板表单」的本质区别。

续跑完当前待审批工具以及 `pending_calls_json` 里同轮剩余工具后，无缝进入下一个 `while (ctx.step() < ctx.maxSteps())` 轮次，前端只需重新订阅 `GET /api/runs/{runId}/events?afterSeq=<lastSeq>` 即可丝滑接着看流式输出！

## 4. 运行中途纠偏：Steer 插话队列

真实使用中，用户经常在 Agent 跑到第 3 步时突然发现自己漏说了一个条件（「顺便只看最近 24 小时的数据，不要改测试库」）。如果只能点「停止 → 从头重写 Prompt」，前面查好的 3 步工具全白费了。

`POST /api/runs/{runId}/steer` 的实现极其轻量却体验极佳：

1. 前端随时把补充指令写入 `agent_steer_queue`（`consumed = 0`）；
2. `AgentRuntimeService` 在每轮调用模型前执行一次 `steerQueue.drainUnconsumed(runId)`；
3. 若队列非空，原子标记 `consumed = 1`，将补充指令以 `role: "user"` 追加到当前 `messages` 末尾，并推送一条 `steer.applied` 事件告诉前端「新指示已在第 N 步生效」。

这样既不粗暴打断正在执行的工具，又能让 Agent 在下一跳立刻修正航向。

## 验收清单

- [ ] 触发包含 `WRITE_CONFIRM` 工具的任务，验证收到 `approval.required` 与 `run.paused` 后，线程与信号量已释放，重启 Spring Boot 服务后再调用 `POST /api/runs/{runId}/approve` 仍能完整续跑至 `completed`。
- [ ] 使用 `edit_and_approve` 修改合法参数，确认工具实际拿到修改后的值；故意传入缺失必填字段的非法 JSON，确认后端 Schema 校验拦截并返回 `400`，审批单保持 `pending`。
- [ ] 使用 `reject` 并填写理由「请将优先级从 P0 改为 P2」，验证工具未执行，且 Agent 下一轮自动调整参数重新发起审批。
- [ ] 对同一 `approvalId` 并发发出 5 个批准请求，验证仅有 1 个返回 `200`、其余 4 个返回 `409`，写工具绝对只执行一次。

[下一篇 · 后端 03：上下文工程与双层记忆：工具裁剪、预算压缩与长期记忆治理](/blog/posts/agent-desk-be-03-context-and-memory/)
