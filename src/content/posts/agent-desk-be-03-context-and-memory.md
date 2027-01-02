---
title: '后端 03 · 上下文工程与双层记忆：工具裁剪、预算压缩与长期记忆治理'
published: 2026-12-23T21:25:00+08:00
updated: 2027-01-02T21:40:00+08:00
description: '攻克长任务 Agent 最常见的变傻、失忆与 Token 爆炸：落地 Artifact 大输出落盘分页回读、四区 Token 预算管理、保护审批与近期轮次的 Compaction 摘要压缩，以及可去重可删除的用户长期记忆体系。'
tags: [后端, AgentDesk, Agent, 上下文工程, Memory, Java, Spring Boot]
category: AgentDesk全栈实战
draft: false
---

> [!NOTE]
> [上一篇：后端 02 Checkpoint 与 HITL 审批](/blog/posts/agent-desk-be-02-checkpoint-and-hitl/) · [下一篇：后端 04 MCP Client 与沙箱安全](/blog/posts/agent-desk-be-04-mcp-client-and-sandbox/) · [对应前端 02](/blog/posts/agent-desk-fe-02-parts-and-tool-cards/) · [项目合集](/blog/agent-desk/) · [理论对照：③ 02 Context 工程](/blog/posts/agent-fullstack-roadmap-02-prompt-context-engineering/) · [③ 13 记忆系统](/blog/posts/agent-fullstack-roadmap-13-memory-personalization-and-graph-rag/)

跑通前两篇后，3 步以内的短任务已经非常顺滑。但一旦让 Agent 处理真实研发任务（读一份 800 行代码、查 30 条日志、连跑 7 步工具、跨越 6 轮追问），马上会出现业内统称的 **上下文腐烂（Context Rot）** 现象：

1. **工具大输出一次冲垮窗口**：某次工具调用直接吐回 40KB JSON，接下来的每一步模型都要重复付费重读这 40KB，第 5 步账单直接翻 10 倍，且模型注意力被垃圾字段稀释，开始漏掉用户在第 1 句交代的约束。
2. **粗暴截断导致失忆或协议报错**：简单用 `subList` 丢掉旧消息，很容易把 `assistant(tool_calls)` 留下却把对应的 `tool(tool_call_id)` 切掉，直接触发上游模型 `400 invalid message sequence`；或者把用户刚在审批卡片里修改的约束截没了。
3. **跨会话失忆或记忆污染**：用户昨天刚告诉 Agent「我们团队接口响应统一包在 `ApiResponse<T>` 里」，今天新开会话又得重说一遍；反过来，如果把每句闲聊都无脑塞进向量库，旧的过时结论又会不断污染新任务。

这篇围绕 **上下文工程（Context Engineering）** 与 **双层记忆（Short-Term + Long-Term Memory）**，在 Spring Boot 里搭出可控、可观测、可清理的内存治理层。

### 后端文件地图

| 类 / 文件 | 职责 |
| --- | --- |
| `db/migration/V3__context_memory.sql` | 建立 `agent_artifacts`（大输出落盘）与 `user_memories`（长期记忆）表 |
| `context/ArtifactStore.java` | 超阈值工具输出转存落盘，并暴露内置只读工具 `read_artifact` 分页回读 |
| `context/ContextBudgetManager.java` | 四区 Token 预算评估、结构化 Compaction 压缩与成对消息完整性保护 |
| `context/MemoryService.java` | 长期记忆提取、按 `memory_key` 冲突覆盖（UPSERT）与透明管理接口 |

## 1. 第一道防线：工具大输出转存 `Artifact`，按需分页回读

不要让任何工具把 20KB 以上原文直接塞进 `messages`！在 `toolDispatcher` 拿到工具原始输出后，统一经过 `ArtifactStore.guardOutput()`：

- **<= 1,500 字符**：直接返回给模型；
- **> 1,500 字符**：原文落入 `agent_artifacts` 表（生成 `art_01J...`），只把 **「头 800 字 + 尾 400 字 + 总字节/总行数 + `artifactId`」** 拼成紧凑观察摘要返回模型，并在 SSE `tool.result` 里附带 `artifactId` 供前端展示「展开查看完整产物」。

同时给 Agent 提供一把轻量内置只读工具 `read_artifact(artifactId, offsetLine, limitLines)`（每次最多读 80 行）。这样模型真的需要核对第 200~260 行细节时，可以精准翻页查看，而不是把整份文件永久背在上下文里走 8 步！

```java
@Service
public final class ArtifactStore {
    private static final int INLINE_LIMIT = 1500;

    public GuardedOutput guard(String runId, String userId, String toolName, String rawText) {
        if (rawText.length() <= INLINE_LIMIT) {
            return new GuardedOutput(rawText, null, false);
        }
        String artifactId = "art_" + UUID.randomUUID().toString().replace("-", "").substring(0, 16);
        int lineCount = (int) rawText.lines().count();
        artifactRepo.insert(artifactId, runId, userId, toolName, rawText, rawText.length(), lineCount);

        String head = rawText.substring(0, 800);
        String tail = rawText.substring(rawText.length() - 400);
        String summary = """
                [输出已截断并转存为 Artifact: %s，共 %d 字符 / %d 行]
                如需查看特定区间，请调用 read_artifact(artifactId="%s", offsetLine=..., limitLines=80)。
                --- 开头片段 ---
                %s
                --- 结尾片段 ---
                %s
                """.formatted(artifactId, rawText.length(), lineCount, artifactId, head, tail);
        return new GuardedOutput(summary, artifactId, true);
    }
}
```

## 2. 第二道防线：四区 Token 预算与安全 Compaction 压缩

单靠工具截断还不够——一个 10 步任务加上多轮追问，上下文迟早会触及模型的最佳推理甜点区（通常远低于标称 128K，实战中超过 **24K~32K Token** 推理精度和工具选择准确率就会明显下滑）。

`ContextBudgetManager` 把每次发给模型的上下文划分为四个明确预算区（以 `budget = 24,000` Token 为例）：

| 分区 | 预算占比 | 内容 | 压缩策略 |
| --- | --- | --- | --- |
| **Zone A · 固定指令区** | ~20% (4.8K) | System Prompt + 工具 Schema 列表 | 不压缩，通过精简工具集控制体积 |
| **Zone B · 长期记忆区** | ~10% (2.4K) | 当前用户相关的 Top-K 长期记忆卡片 | 按相关性与置信度精选，绝不全量灌入 |
| **Zone C · 压缩事实账本** | ~20% (4.8K) | 早期多步交互浓缩后的结构化摘要 | 触发 Compaction 时滚动合并更新 |
| **Zone D · 近期原样窗口** | ~50% (12K) | 最近 2~3 轮完整对话、所有未完结工具与人工审批裁决 | **受保护区，原样保留不丢细节** |

### 触发 Compaction 的三条硬规则（绝不破坏消息合法性）

每轮调用模型前估算总 Token；当超过预算 **75%** 时，执行一次结构化压缩：

1. **按「完整交互原子组」切分**：把 `assistant(tool_calls)` 及其对应的全部 `tool(tool_call_id)` 绑成一个不可分割的原子块，绝不从中间切断，彻底消灭 `400 tool_call_id mismatch` 错误。
2. **受保护消息不进压缩池**：最近 2 组完整交互、以及所有带 `approval_decision` 标记的人工改参/驳回记录保留在 Zone D 原文，防止模型刚被人类纠正完一转眼又忘了。
3. **用结构化事实账本替代散文摘要**：调用轻量模型（如 `qwen-turbo` / `gpt-4o-mini`）按固定四段模板压缩早期历史：
   - **目标与硬约束**（用户明确要求不可违反的条件）；
   - **已核实事实与证据 ID**（保留 `artifactId`、`traceId`、接口名等精确标识符，严禁泛化丢失）；
   - **已执行写操作与人工裁决**（记录已创建的工单号或被驳回的方案，防止重复执行）；
   - **当前待推进事项**。

压缩完成后顺手发一条 `context.compacted` 事件，前端顶部预算条立刻从 `81%` 回落到 `46%`，开发者在 Trace 面板里也能清楚看到压缩前后节省了多少 Token。

## 3. 第三道防线：克制、可治理的用户长期记忆（`MemoryService`）

很多团队把「长期记忆」做成黑盒向量库，结果越用越乱：用户改过三次技术栈偏好，系统三条都召回，模型彻底精神分裂。AgentDesk 采用 **「结构化键值卡片 + 冲突覆盖 + 用户可见可删」** 的务实设计：

```sql
CREATE TABLE user_memories (
  id          VARCHAR(36)  PRIMARY KEY,
  user_id     VARCHAR(64)  NOT NULL,
  category    VARCHAR(32)  NOT NULL, -- preference | project_rule | workflow_habit
  memory_key  VARCHAR(80)  NOT NULL, -- 语义唯一键，如 "api_response_wrapper"、"default_ticket_priority"
  content     VARCHAR(400) NOT NULL,
  source_run  VARCHAR(36)  NULL,
  updated_at  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uk_user_mem_key (user_id, category, memory_key)
);
```

核心运行闭环只有三步：

1. **异步提炼而非同步卡主流程**：每次 Run 正常进入 `completed` 后，后台虚拟线程异步扫描本次对话中用户显式表达的长期约束（或审批时的反复纠偏），仅当置信度高时提取 `{ category, memory_key, content }`；闲聊、一次性临时数据（如某个具体订单号）一律不入长期记忆。
2. **同 `memory_key` 原子覆盖（UPSERT）**：如果用户之前记过 `default_ticket_priority = P1`，今天明确改成「以后工单默认填 P2」，按 `(user_id, category, memory_key)` 直接覆盖更新，从根源消灭新旧记忆打架。
3. **透明可控（Trust & Control）**：向前端暴露 `GET /api/memories` 与 `DELETE /api/memories/{id}`。用户在侧边栏随时能看见 Agent 记住了自己哪几条偏好，觉得不对一键删掉——**把控制权交还给用户，是 Agent 产品建立信任的最短路径**。

## 验收清单

- [ ] 让某只读工具返回 25KB 模拟日志，验证 `agent_artifacts` 成功落盘、模型上下文仅收到 ~1.5KB 摘要，且模型能主动调用 `read_artifact` 精准读取指定行区间。
- [ ] 构造 8 轮工具调用触发 75% 预算阈值，验证 Compaction 触发后没有产生孤立 `tool` 消息（上游不报 400），且第 1 轮的人工审批约束在压缩账本中完整保留。
- [ ] 在会话 1 声明「以后输出 SQL 都用 MySQL 8.4 语法」，新开会话 2 验证 `user_memories` 被正确注入；随后更新为「改用 PostgreSQL 16」，核对数据库仅保留 1 条更新后的记录而非 2 条冲突记录。
- [ ] 调用 `DELETE /api/memories/{id}` 后再开会话 3，确认该记忆不再注入。

[下一篇 · 后端 04：MCP Client 动态工具路由、受限执行沙箱与间接提示注入防线](/blog/posts/agent-desk-be-04-mcp-client-and-sandbox/)
