---
title: '后端 02 · 双角色状态机、修订号与 MySQL 投放位锁'
published: 2026-11-28T09:10:00+08:00
updated: 2026-12-15T20:58:00+08:00
description: '实现运营与审核分离的完整状态机，用乐观修订号拦截过期操作，通过 MySQL 投放位排他行锁根治并发发布冲突，并用独立测试库跑通冒烟验证。'
tags: [后端, RBAC, MySQL, 状态机, 并发控制]
category: AI运营投放实战
draft: false
---

> [!NOTE]
> [上一篇：后端 01 建模与规则引擎](/blog/posts/ai-ops-workshop-be-01-schema-and-rules/) · [下一篇：后端 03 AI 提案与评测交付](/blog/posts/ai-ops-workshop-be-03-ai-contract-and-eval/) · [对应前端 01](/blog/posts/ai-ops-workshop-fe-01-workbench-and-form/) · [项目合集](/blog/ai-ops-workshop/)

投放系统一旦涉及多人协作和线上生效，仅靠「能增删改查」远远不够：运营改完草稿刚提交，审核员可能手里还拿着旧快照；两个审核员可能在同一毫秒点击发布两条同优先级、时段重叠的活动。后端第二篇专门解决状态机权限、过期覆盖与并发发布冲突。

## 1. 双角色状态机与权限矩阵

活动生命周期由 `POST /api/campaigns/:id/transition` 统一驱动，任何非法跨状态或越权角色调用都会被服务端直接拦截：

| 动作 | 允许角色 | 状态流转 | 线上投放影响 |
| --- | --- | --- | --- |
| 保存 / 编辑 | `operator` | 新建或更新 `draft` | 不影响线上 |
| `submit` | `operator` | `draft` → `in_review` | 不影响线上，锁定草稿待审 |
| `return` | `reviewer` | `in_review` → `draft` | 退回修改，记录审计 |
| `publish` | `reviewer` | `in_review` → `published` | 进入 `GET /api/resolve` 候选集 |
| `offline` | `reviewer` | `published` → `offline` | 立即退出候选集，兜底通用引导接管 |

一条关键安全边界：**编辑态与发布态严格分离**。`GET /api/resolve` 只查询数据库中状态为 `published` 的冻结配置；未提交或审核中的活动不会泄漏到模拟客户端。下线后原活动与审计历史保持只读留档，后续修订通过新建草稿完成。

## 2. 乐观修订号 `revision` 防过期覆盖

所有活动修改（`PATCH /api/campaigns/:id`）和状态流转（`POST /api/campaigns/:id/transition`）都必须携带调用方看到的 `revision`。

事务内先用 `SELECT ... FOR UPDATE` 锁定目标活动行，再核对三件事：
1. 当前角色是否允许执行该动作；
2. 当前状态是否匹配允许的前置状态；
3. 请求携带的 `revision` 是否严格等于数据库最新修订号。

只要修订号不等，服务端立刻回滚并返回 `409 STALE_REVISION`。例如两个审核窗口同时打开同一条 `in_review` 活动，第一个窗口发布成功后修订号递增，第二个窗口再点击发布就会收到 `409`，不会覆盖状态或产生重复发布审计。

## 3. MySQL 投放位锁解决并发发布冲突

单靠锁定「当前活动行」挡不住**两个不同活动 ID 的并发发布**：活动 A 和活动 B 优先级都是 `20`、排期有重叠，如果两个事务分别只锁各自的活动行，它们会同时查到「目前没有已发布冲突活动」，然后双双提交成功，导致线上出现同优先级歧义。

解法是在事务开头**先锁公共父资源——`placements` 表的 `home-banner` 行**，把同一投放位的发布检查强制串行化： [MySQL InnoDB 锁定读](https://dev.mysql.com/doc/refman/8.4/en/innodb-locking-reads.html)

```text
BEGIN
  1. SELECT ... FROM placements WHERE id = 'home-banner' FOR UPDATE
  2. SELECT ... FROM campaigns WHERE id = ? FOR UPDATE（校验角色、状态、revision）
  3. 查询该投放位所有 status = 'published' 的活动，检查同优先级排期重叠
     └─ 若冲突 → 回滚并返回 409 SAME_PRIORITY_WINDOW_CONFLICT
  4. UPDATE campaigns SET status = 'published', revision = revision + 1 ...
  5. INSERT INTO campaign_audit（记录操作人、动作、完整快照与关联 proposalId）
COMMIT
```

不同优先级的活动（如优先级 10 的通用引导与优先级 20 的定向教程）允许时段重叠并存，由规则引擎按优先级裁决；同投放位、同优先级、时段重叠则由发布锁在入库前一律拒绝。

## 4. 用独立测试库做自动化并发冒烟

`smoke.mjs` 在独立的 `ops_workshop_test` 数据库上拉起随机回环端口的工作台实例，跑完自动按本轮创建的活动 ID 清理测试数据并保留通用引导种子：

```bash
npm run smoke
```

若使用自管 MySQL，可通过 `TEST_DB_NAME=ops_workshop_test_ci` 指定已授权的专用测试库。脚本重点覆盖：
- 运营尝试发布返回 `403`、旧修订流转返回 `409 STALE_REVISION`；
- 两条同优先级且排期重叠的待审活动**并发发起** `publish` 时，必定一条 `200` 成功、另一条 `409 SAME_PRIORITY_WINDOW_CONFLICT`；
- 发布成功仅生成一条发布审计；执行 `offline` 下线后，在同一演练时点查询 `u01` 立刻回落到通用引导。

## 验收

- [ ] `npm run smoke` 退出码为 0，并发发布冲突断言稳定通过。
- [ ] 手工模拟双窗口审核同一待审活动，第二笔操作稳定收到 `409 STALE_REVISION`。
- [ ] 发布定向活动后 `GET /api/resolve?user=u01&at=2026-12-03T04:00:00Z` 返回定向教程、`u02` 返回通用引导；下线后 `u01` 恢复通用引导。

参考源码：[db.mjs](/blog/ai-ops-workshop/db.mjs) · [server.mjs](/blog/ai-ops-workshop/server.mjs) · [smoke.mjs](/blog/ai-ops-workshop/smoke.mjs)

[下一篇 · 后端 03：AI 提案证据契约、固定语料评测与内测交付](/blog/posts/ai-ops-workshop-be-03-ai-contract-and-eval/)
