---
title: '后端 02 · 子 Agent 上下文隔离、版本化共享黑板与并发写冲突治理'
published: 2026-12-23T22:10:00+08:00
updated: 2027-01-02T21:40:00+08:00
description: '解决多 Agent 协同中最致命的上下文爆炸与信息传真失真问题：落地 SubAgentContextFactory 短窗口隔离装配、强制带证据引用的黑板产物 Schema，以及基于 baseVersion 乐观锁 CAS 的并发写冲突治理。'
tags: [后端, AgentStudio, Multi-Agent, 上下文隔离, 黑板模式, Java, Spring Boot]
category: MultiAgent协同实战
draft: false
---

> [!NOTE]
> [上一篇：后端 01 协同模式与规划闸门](/blog/posts/agent-studio-be-01-patterns-and-planner/) · [下一篇：后端 03 并发调度、Critic 仲裁与熔断](/blog/posts/agent-studio-be-03-concurrency-critic-and-budget/) · [对应前端 02](/blog/posts/agent-studio-fe-02-takeover-and-blackboard-ui/) · [项目合集](/blog/agent-studio/) · [理论对照：③ 02 Context 工程](/blog/posts/agent-fullstack-roadmap-02-prompt-context-engineering/) · [③ 10 多 Agent 架构](/blog/posts/agent-fullstack-roadmap-10-multi-agent-architecture/)

许多第一次写 Multi-Agent 的工程师都会犯一个经典错误：**把主会话的全部历史消息原封不动地喂给每一个子 Agent，或者让子 Agent 干完活后把自己的 20 条工具调用对话全部贴回主上下文**。

结果非常惨烈：
- 3 个子 Agent 各读了 15KB 文档，全贴回主干就是 45KB 噪音，到了 `Synthesizer` 汇总阶段 Token 费用呈平方级暴涨；
- 角色之间严重串味：`Verifier` 本该老老实实用 Python 沙箱算压测数据，结果看到 `Researcher` 聊天记录里的口头猜测，直接顺着猜、连脚本都不跑了！

这篇用两大核心组件把这个问题彻底立住：**子 Agent 上下文隔离（`SubAgentContextFactory`）** 与 **版本化共享黑板（`BlackboardStore`）**。

### 后端文件地图

| 类 / 文件 | 职责 |
| --- | --- |
| `db/migration/V2__blackboard_artifacts.sql` | 建立版本化共享黑板表 `study_artifacts`（含 `version`、`base_version`、`author_role`） |
| `blackboard/ArtifactPayload.java` | 强约束交接物 Schema（`summary`、`claims[]`、`evidenceRefs[]`、`openQuestions[]`） |
| `blackboard/BlackboardStore.java` | 基于乐观锁 `baseVersion` CAS 的安全写入与全版本历史读取 |
| `blackboard/SubAgentContextFactory.java` | 为不同角色装配「最小必要上下文 + 专属最小工具集」 |

## 1. 上下文隔离原则：只传结构化黑板，绝不传聊天记录

`SubAgentContextFactory` 在启动任意一个子 Agent 时，强制给它一张**全新、干净的短上下文窗口**，严格只放四块内容：

1. **角色专属系统指令**：例如 `researcher` 只负责找真实文档与日志证据、`verifier` 只负责写沙箱脚本验算数字，各自遵守清晰的输出格式；
2. **本子任务边界**：只给它自己的 `goal`、`acceptanceCriteria` 与单任务 `tokenQuota`；
3. **上游依赖的黑板产物**：只查 `task.dependsOn()` 对应的**最新版 `study_artifacts`**（每份上限 2,500 字），不塞无关泳道的历史，更不塞上游子 Agent 调工具时的中间试错过程；
4. **角色最小工具子集（<= 6 把）**：

| 角色 (`role`) | 专属工具白名单 | 为什么这样隔离？ |
| --- | --- | --- |
| `researcher` | `mcp.kb.search`、`search_logs`、`read_artifact` | 专注查证与摘录，杜绝乱跑代码 |
| `verifier` | `sandbox.run_python`、`query_metrics`、`read_artifact` | 强迫用真实脚本和指标说话，杜绝空口编数 |
| `critic` | `read_artifact`（纯只读核对黑板与原始证据） | 独立反方视角，不带生成包袱 |
| `synthesizer` | 无外部写工具，仅读取全量最新黑板产物成稿 | 防止汇总阶段临时发散再去乱查新东西 |

## 2. 强制结构化交接物（`ArtifactPayload`）：防止传话失真

为什么子 Agent 交差不能只吐一段散文？因为散文里很容易混进「可能」「大概」「业内普遍认为」这类没依据的话，到了汇总层就会被包装成铁板钉钉的结论。

我们要求每个子 Agent 结束前必须把产物收敛成统一的 `ArtifactPayload` JSON（后端用 Jackson + 校验器强检验，缺证据 ID 直接打回本子任务重试 1 次）：

```java
public record ArtifactPayload(
        String summary,                 // <= 300 字核心结论摘要
        List<Claim> claims,             // 逐条可核验论断
        List<EvidenceRef> evidenceRefs, // 真实工具产出的证据清单（含 artifactId / 行号 / 指标快照）
        List<String> openQuestions      // 尚未查清或数据源缺失的诚实缺口
) {
    public record Claim(
            String claimId,             // 如 "c1"
            String statement,           // 具体结论，如 "RocketMQ 在 5 万 QPS 下 P99 延迟为 14ms"
            List<String> evidenceIds,   // 必须命中下方 evidenceRefs 中的 id，禁止空挂
            String confidence           // "high" | "medium" | "low"
    ) {}

    public record EvidenceRef(
            String id,                  // 如 "ev_verifier_01"
            String sourceTool,          // 如 "sandbox.run_python" 或 "mcp.kb.search"
            String snippet,             // 脱敏摘录 <= 240 字
            String artifactId           // 可选：指向完整大输出 Artifact
    ) {}
}
```

这套交接 Schema 带来三个立竿见影的红利：
- **下游省 Token**：`Synthesizer` 读 4 份结构化产物一共不到 4,000 Token，清晰得像数据库表；
- **Critic 有抓手**：评审员直接代码+语义双核对「是不是每条 `Claim` 都有真实 `evidenceIds` 支撑」；
- **前端可一键溯源**：最终报告里引用 `[ev_verifier_01]`，前端点一下就能直达对应子 Agent 的原始沙箱输出！

## 3. 版本化共享黑板与乐观锁 CAS（`BlackboardStore`）

黑板不是覆盖写死的 KV，而是**只追加新版本号**（Append-Only Versioning）的结构化存储——因为 Critic 打回返工时，或者人类通过前端接管修改某份产物时，我们需要完整保留 `v1 → v2 → v3` 的演进记录用于 Diff 审阅：

```sql
CREATE TABLE study_artifacts (
  study_id        VARCHAR(36)  NOT NULL,
  artifact_key    VARCHAR(64)  NOT NULL,
  version         INT          NOT NULL,
  author_role     VARCHAR(24)  NOT NULL, -- researcher | verifier | synthesizer | human_takeover
  task_id         VARCHAR(40)  NOT NULL,
  payload_json    JSON         NOT NULL,
  change_note     VARCHAR(300) NULL,
  created_at      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (study_id, artifact_key, version),
  INDEX idx_artifacts_study_task (study_id, task_id)
);
```

### 如何用 `baseVersion` 乐观锁挡住并发写冲突？

假设 `researcher` 返工刚写完 `v2`，而同一秒用户在前端看着 `v1` 点了「人工接管并保存」。如果没有并发保护，用户旧视图就会把刚刚返工好的 `v2` 静默覆盖掉！

`BlackboardStore.appendVersion()` 要求所有写入方（无论是子 Agent 还是人工接管接口）必须传入自己读取时看到的 `expectedBaseVersion`，在数据库事务里利用主键唯一约束 `(study_id, artifact_key, version)` 实现零额外锁表的原子 CAS：

```java
@Service
public final class BlackboardStore {

    @Transactional
    public ArtifactVersion appendVersion(
            String studyId,
            String artifactKey,
            int expectedBaseVersion,
            String authorRole,
            String taskId,
            ArtifactPayload payload,
            String changeNote) {

        validateEvidenceIntegrity(payload); // 硬校验：每条 high 置信度 Claim 必须引用存在的 evidenceId
        int currentMax = artifactRepo.findMaxVersion(studyId, artifactKey).orElse(0);
        if (currentMax != expectedBaseVersion) {
            throw new ResponseStatusException(
                    HttpStatus.CONFLICT,
                    "黑板产物 " + artifactKey + " 已被更新至 v" + currentMax + "，请刷新后合并修改");
        }
        int nextVersion = expectedBaseVersion + 1;
        try {
            artifactRepo.insert(studyId, artifactKey, nextVersion, authorRole, taskId, payload, changeNote);
        } catch (DataIntegrityViolationException race) {
            // 极端并发下唯一主键兜底，同样转为 409 Conflict
            throw new ResponseStatusException(HttpStatus.CONFLICT, "黑板产物并发写入冲突，请重试");
        }
        return new ArtifactVersion(studyId, artifactKey, nextVersion, authorRole, payload);
    }
}
```

写入成功后，立即推送 `blackboard.updated` 事件到多泳道 SSE，前端黑板抽屉与泳道版本徽章同步刷新。

## 验收清单

- [ ] 启动两个并行子任务（`researcher` 与 `verifier`），抓包检查发往模型网关的请求体，确认 `verifier` 的 `messages` 中不包含 `researcher` 的工具调用历史，且工具列表仅含沙箱与指标工具。
- [ ] 故意让模拟子 Agent 返回一条引用不存在 `evidenceId` 的 `Claim`，验证 `BlackboardStore.validateEvidenceIntegrity()` 拦截拒绝写入。
- [ ] 对同一 `artifactKey` 基于相同 `expectedBaseVersion = 1` 并发发起两次写入（如子 Agent 返工 + 人工接管），验证 1 次成功落为 `v2`、另 1 次稳定返回 `409 Conflict` 且 `v1` 历史完好保留。

[下一篇 · 后端 03：虚拟线程并发调度、Critic 反思仲裁与防踢皮球熔断](/blog/posts/agent-studio-be-03-concurrency-critic-and-budget/)
