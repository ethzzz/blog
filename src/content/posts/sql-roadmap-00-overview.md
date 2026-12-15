---
title: "SQL 与数据库实战总览：从核心机制到工程实战"
published: 2026-12-12T09:00:00+08:00
description: "从执行顺序、JOIN、窗口函数到索引与事务：让查询既对又快，还能解释为什么。"
tags: ["SQL", "数据库", "MySQL", "学习路线"]
category: "SQL学习路线"
draft: false
---

> [!NOTE]
> 从执行顺序、JOIN、窗口函数到索引与事务：让查询既对又快，还能解释为什么。

> [!TIP]
> 本路线共 **12 个实战章节**（预计总计约 **559 分钟**），并与 [NoteLab C 端分栏阅读器](https://haolo.cloud/learn/languages/sql) 双向同步：你可以在博客连贯阅读，也可以在 NoteLab 中打卡学习状态、记笔记并完成每节 4 道随堂自测。

---

## 一、四阶段能力目标

| 阶段 | 章节数 | 过关验收目标 |
|---|---|---|
| 阶段 1 · 入门 | 3 节 | 能独立写出不漏 NULL 行、分页可复现、聚合口径说得清的查询，并把两张表按业务粒度连起来而不重复计数。 |
| 阶段 2 · 进阶 | 3 节 | 能把嵌套查询拆成可读的 CTE 与递归查询，用窗口函数在保留明细的前提下做组内排名、累计与占比，并读懂索引与执行计划判断一条查询为什么慢。 |
| 阶段 3 · 实战 | 3 节 | 能写出经得起数据量和并发考验的业务查询，用事务与约束守住数据正确性，并把一次 Schema 变更拆成可验证、可回滚的迁移步骤。 |
| 阶段 4 · 精通 | 3 节 | 能独立定位并治理线上慢查询，在千万级数据下选对分页、索引与拆分方案，并说清读写分离和分布式事务的一致性边界与代价。 |

---

## 二、完整章节索引

| 序号 | 章节主题 | 所属阶段 | 预计耗时 |
| :---: | --- | --- | :---: |
| 01 | [SELECT 与 WHERE](/blog/posts/sql-roadmap-01-select-and-where/) | 入门 | 约 45 分钟 |
| 02 | [聚合函数与 GROUP BY](/blog/posts/sql-roadmap-02-aggregation-and-group-by/) | 入门 | 约 45 分钟 |
| 03 | [JOIN：把两张表连起来](/blog/posts/sql-roadmap-03-joins-in-depth/) | 入门 | 约 50 分钟 |
| 04 | [子查询与 CTE：把复杂查询拆开](/blog/posts/sql-roadmap-04-subqueries-and-cte/) | 进阶 | 约 45 分钟 |
| 05 | [窗口函数：分组后还想保留明细](/blog/posts/sql-roadmap-05-window-functions/) | 进阶 | 约 45 分钟 |
| 06 | [索引与执行计划：为什么查询会慢](/blog/posts/sql-roadmap-06-indexes-and-explain/) | 进阶 | 约 50 分钟 |
| 07 | [经典业务查询：分页、去重、留存](/blog/posts/sql-roadmap-07-business-queries/) | 实战 | 约 45 分钟 |
| 08 | [事务与并发：别把数据写坏](/blog/posts/sql-roadmap-08-transactions-and-concurrency/) | 实战 | 约 48 分钟 |
| 09 | [Schema 设计与迁移](/blog/posts/sql-roadmap-09-schema-and-migration/) | 实战 | 约 46 分钟 |
| 10 | [慢查询治理：从执行计划到改写](/blog/posts/sql-roadmap-10-slow-query-tuning/) | 精通 | 约 45 分钟 |
| 11 | [大数据量：游标分页、覆盖索引与分表](/blog/posts/sql-roadmap-11-large-scale-pagination/) | 精通 | 约 50 分钟 |
| 12 | [一致性：读写分离与分布式事务概览](/blog/posts/sql-roadmap-12-consistency-and-replication/) | 精通 | 约 45 分钟 |

---

## 三、推荐学习节奏

1. **先看事故再学概念**：每章开头都给出真实会报错或踩坑的场景，先理解「为什么需要这个机制」，再读原理。
2. **完整示例亲手跑一遍**：把每章「完整示例代码」复制到本地运行，再按「动手任务」刻意制造一次错误并亲手修好。
3. **随堂测验检验盲区**：读完后前往 [NoteLab 交互学习页](https://haolo.cloud/learn/languages/sql) 完成本节 4 道自测题并标记「已完成」，系统会自动同步学习进度。

👉 从第一章开始：[01 · SELECT 与 WHERE](/blog/posts/sql-roadmap-01-select-and-where/)
