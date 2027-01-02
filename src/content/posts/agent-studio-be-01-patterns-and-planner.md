---
title: '后端 01 · Multi-Agent 架构选型、任务规划图与计划确认闸门'
published: 2026-12-23T22:05:00+08:00
updated: 2027-01-02T21:40:00+08:00
description: '对比 Supervisor、Handoff、Pipeline 与 Reflection 四种多 Agent 协同模式的工程取舍，落地 Spring Boot 任务规划器、DAG 环检测与上限校验，以及执行前挂起等待人类审阅修改的计划确认闸门。'
tags: [后端, AgentStudio, Multi-Agent, Java, Spring Boot, Planner]
category: MultiAgent协同实战
draft: false
---

> [!NOTE]
> [项目总览与多泳道协议](/blog/posts/agent-studio-00-overview/) · [下一篇：后端 02 上下文隔离与共享黑板](/blog/posts/agent-studio-be-02-isolation-and-blackboard/) · [对应前端 01](/blog/posts/agent-studio-fe-01-plan-and-multilane-stream/) · [项目合集](/blog/agent-studio/) · [理论对照：③ 10 多 Agent 架构与编排](/blog/posts/agent-fullstack-roadmap-10-multi-agent-architecture/)

落地 Multi-Agent 系统，最容易踩的第一个大坑不是代码写不出来，而是**上来就照搬「自由群聊」框架**——把 4 个角色丢进一个群里轮流发言，谁都能 `@` 谁。跑 3 次实验你就会发现：

- 角色之间频繁客套和重复复述，消耗 40% 无效 Token；
- 偶尔 A 叫 B 查、B 又把球踢回给 A，直到打满最大步数；
- 根本没法并发，因为群聊本质上是串行发言队列。

这篇先把四种多 Agent 编排模式摆上台面做工程选型，再在 Spring Boot 里搭出受控的 **Planner（规划器）+ 拓扑校验 + 人工确认闸门**。

### 后端文件地图

| 类 / 文件 | 职责 |
| --- | --- |
| `db/migration/V1__study_plan.sql` | 建立 `study_runs`、`study_tasks`、`study_events` 三张核心编排表 |
| `planner/StudyPlan.java` | 定义强类型任务规划 DAG（`taskId`、`role`、`dependsOn`、`acceptanceCriteria`、`tokenQuota`） |
| `planner/StudyPlanValidator.java` | 校验角色白名单、任务数上限（<= 8）、拓扑无环与总配额不超全局预算 |
| `planner/PlannerService.java` | 调用模型生成初始计划、校验通过后挂起至 `waiting_plan_confirm` 等待人工放行 |

## 1. 四种 Multi-Agent 编排模式怎么选？

| 编排模式 | 核心流转方式 | 优势 | 典型失控点 | 适用场景 |
| --- | --- | --- | --- | --- |
| **Pipeline（静态流水线）** | A → B → C 写死顺序 | 最稳定、最省钱、易调试 | 无法按课题动态增减调研分支 | 固定步骤的文档翻译/清洗 |
| **Supervisor（主从委派）** | 主管拆任务并发派发给专职 Sub-Agent，统一收口 | 可并行、职责清晰、代码掌控流转 | 若主管盲目拆出 15 个琐碎子任务会推高开销 | **深度研究、复杂分析与多源交付** |
| **Reflection（生成-评审）** | 生成者产出初稿，独立 Critic 按标准挑刺打回 | 显著压低幻觉与逻辑漏洞 | 不设返工上限容易吹毛求疵死循环 | 架构评审、代码/报告终审 |
| **Free Handoff（对等自由交接）** | 任意 Agent 自行决定把控制权转交给谁 | 极度灵活 | **最难排障、易互相踢皮球、成本不可预测** | 仅适合边界极简的客服路由（2~3 个专员） |

AgentStudio 的架构定型非常明确：**外层采用 Supervisor 并发委派，汇总阶段嵌入硬上限的 Reflection（Critic 最多打回 2 轮）**，所有调度权与熔断权牢牢握在 Java 后端手里。

## 2. 数据建模：研究主表与子任务 DAG 表

```sql
CREATE TABLE study_runs (
  id                VARCHAR(36)  PRIMARY KEY,
  user_id           VARCHAR(64)  NOT NULL,
  topic             TEXT         NOT NULL,
  status            VARCHAR(32)  NOT NULL, -- planning | waiting_plan_confirm | running | reviewing | completed | failed
  max_budget_usd    DECIMAL(8,4) NOT NULL DEFAULT 0.3000,
  max_handoffs      INT          NOT NULL DEFAULT 12,
  handoff_count     INT          NOT NULL DEFAULT 0,
  created_at        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  finished_at       TIMESTAMP(3) NULL,
  INDEX idx_study_user_time (user_id, created_at DESC)
);

CREATE TABLE study_tasks (
  study_id            VARCHAR(36)  NOT NULL,
  task_id             VARCHAR(40)  NOT NULL,
  role                VARCHAR(24)  NOT NULL, -- researcher | verifier | synthesizer
  title               VARCHAR(120) NOT NULL,
  goal                TEXT         NOT NULL,
  acceptance_criteria TEXT         NOT NULL,
  depends_on_json     JSON         NOT NULL, -- ["task_1", "task_2"]
  output_artifact_key VARCHAR(64)  NOT NULL,
  status              VARCHAR(24)  NOT NULL DEFAULT 'pending', -- pending | running | done | rework | degraded | taken_over
  rework_count        INT          NOT NULL DEFAULT 0,
  token_quota         INT          NOT NULL DEFAULT 6000,
  PRIMARY KEY (study_id, task_id)
);
```

## 3. 结构化 Planner 与四道硬校验（`StudyPlanValidator`）

如果直接让 Planner 自由发挥，模型经常干出两件蠢事：要么把一个简单问题拆成 14 个大差不差的子任务（白烧 3 倍钱），要么写出 `task_a` 依赖 `task_b`、`task_b` 又依赖 `task_a` 的死锁循环。

因此 `PlannerService` 强制模型返回结构化 JSON，并立刻送进 `StudyPlanValidator` 过四道硬校验（校验不过最多让模型带错误提示自修复 1 次）：

```java
@Component
public final class StudyPlanValidator {
    private static final Set<String> ALLOWED_ROLES = Set.of("researcher", "verifier", "synthesizer");
    private static final int MAX_TASKS = 8;

    public List<List<StudyPlan.TaskSpec>> validateAndLayer(StudyPlan plan) {
        if (plan.tasks() == null || plan.tasks().isEmpty() || plan.tasks().size() > MAX_TASKS) {
            throw new IllegalArgumentException("子任务数量必须在 1 到 " + MAX_TASKS + " 个之间");
        }
        Map<String, StudyPlan.TaskSpec> byId = new LinkedHashMap<>();
        Set<String> artifactKeys = new HashSet<>();
        for (var t : plan.tasks()) {
            if (!ALLOWED_ROLES.contains(t.role())) {
                throw new IllegalArgumentException("不支持的子 Agent 角色: " + t.role());
            }
            if (byId.put(t.taskId(), t) != null) {
                throw new IllegalArgumentException("重复的 taskId: " + t.taskId());
            }
            if (!artifactKeys.add(t.outputArtifactKey())) {
                throw new IllegalArgumentException("两个子任务禁止写入同名黑板产物: " + t.outputArtifactKey());
            }
        }

        // 要求必须有且仅有 1 个 synthesizer 作为终层汇合节点
        long synthCount = plan.tasks().stream().filter(t -> t.role().equals("synthesizer")).count();
        if (synthCount != 1) {
            throw new IllegalArgumentException("任务图必须包含且仅包含 1 个 synthesizer 汇总节点");
        }

        // Kahn 拓扑分层：同时检测环形依赖与不存在的依赖 ID
        List<List<StudyPlan.TaskSpec>> layers = new ArrayList<>();
        Set<String> scheduled = new HashSet<>();
        while (scheduled.size() < byId.size()) {
            List<StudyPlan.TaskSpec> ready = plan.tasks().stream()
                    .filter(t -> !scheduled.contains(t.taskId()))
                    .filter(t -> t.dependsOn().stream().allMatch(dep -> {
                        if (!byId.containsKey(dep)) {
                            throw new IllegalArgumentException("依赖了不存在的 taskId: " + dep);
                        }
                        return scheduled.contains(dep);
                    }))
                    .toList();
            if (ready.isEmpty()) {
                throw new IllegalArgumentException("任务依赖存在环，请断开循环依赖");
            }
            ready.forEach(t -> scheduled.add(t.taskId()));
            layers.add(ready);
        }
        return layers;
    }
}
```

注意其中一条极易忽略的校验：**禁止两个并发子任务声明写入同一个 `outputArtifactKey`**。从规划阶段就把并行写冲突掐死在摇篮里，后面黑板合并会省心十倍。

## 4. 执行前挂起：计划确认闸门（Plan-before-Run）

多 Agent 一次完整执行可能花掉 40 秒和十几万 Token——如果 Planner 一开头就理解偏了（例如用户想评估「私有化部署成本」，Planner 却拆了 3 个任务去调研「公有云 SaaS 价格」），不经确认直接开跑等于全盘浪费。

因此 `PlannerService` 校验完初始计划后，**绝不直接启动并行执行**：
1. 把初始 `study_tasks` 落库，更新 `study_runs.status = 'waiting_plan_confirm'`；
2. 推送 SSE 事件 `plan.ready` 并释放工作线程；
3. 用户在前端增删子任务、改写某项 `acceptanceCriteria` 后，提交 `POST /api/studies/{id}/plan/confirm`；
4. 后端对用户改后的任务列表**再次跑一遍 `StudyPlanValidator.validateAndLayer()`**（防范前端误连出环），通过后原子 CAS 将状态从 `waiting_plan_confirm` 推进到 `running`，交由 `SupervisorEngine` 启动分层并发执行！

## 验收清单

- [ ] 构造含环形依赖（`t1 -> t2 -> t1`）和 10 个子任务的异常规划 JSON，验证 `StudyPlanValidator` 精准拦截并抛出明确中文提示。
- [ ] 提交研究课题后，确认系统停在 `waiting_plan_confirm` 且推送 `plan.ready`，此时下游 Sub-Agent 尚未产生任何模型调用费用。
- [ ] 调用 `POST /api/studies/{id}/plan/confirm` 删除 1 个无关子任务并修改验收标准，验证数据库保存修改后的任务图并立即进入并行执行；重复提交同一确认请求返回 `409`。

[下一篇 · 后端 02：子 Agent 上下文隔离、版本化共享黑板与并发写冲突治理](/blog/posts/agent-studio-be-02-isolation-and-blackboard/)
