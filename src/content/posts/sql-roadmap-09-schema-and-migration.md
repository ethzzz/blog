---
title: "09 · Schema 设计与迁移"
published: 2026-12-12T13:30:00+08:00
description: "上线新功能，迁移脚本写的是 ALTER TABLE orders ADD COLUMN status TEXT NOT NULL。开发库只有 10 行数据，跑通了；生产库 800 万行，SQLite 直接报 Cannot add …"
tags: ["SQL", "实战", "学习路线"]
category: "SQL学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[SQL 与数据库实战](/blog/sql-roadmap/) · 阶段 3（实战）· 预计 46 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/sql)。

## 一、先看一个会出事的场景

上线新功能，迁移脚本写的是 `ALTER TABLE orders ADD COLUMN status TEXT NOT NULL`。开发库只有 10 行数据，跑通了；生产库 800 万行，SQLite 直接报 `Cannot add a NOT NULL column with default value NULL`，MySQL 严格模式报 `Invalid use of NULL value`。改成先加可空列再回填，回填脚本一条 `UPDATE orders SET status = 'pending'` 跑了 40 分钟，把主从延迟从 0.2 秒推到 90 秒。更惨的是金额列：当初图省事用 `REAL` 存，对账时发现 `0.1 + 0.2` 不等于 `0.3`，几十万条订单差了几毛到几块，没人敢改。

还有一类事故不在 SQL 里，在顺序里：迁移脚本先删旧列再建新列，执行到一半失败，旧数据没了、新列没建好，回滚脚本也没写。Schema 设计和迁移的难点从来不是写出正确的 DDL，而是在不停机、不丢数据、可回滚的前提下把结构换掉。

## 二、原理：它到底怎么运作

先说法式。第一范式要求每列原子，不能把多个值塞进一个字符串；第二范式要求非主属性完全依赖候选键，复合主键里不能只依赖一半；第三范式要求非主属性之间没有传递依赖，`orders` 里不该存 `user_city`，因为城市依赖 `user_id` 而不是订单。范式的目的是消除更新异常：同一个事实只存一处，改一处就够。

反范式是故意的冗余，只在三种情况下值得：读路径成为瓶颈且 JOIN 成本高（报表、列表页）、需要历史快照（订单里的收货地址、下单时的商品价格，商品改价不能影响历史订单）、跨库或跨服务无法 JOIN。冗余的代价是一致性：要么应用双写且两个写操作在同一事务里，要么用触发器，要么定期对账修数。没有一种方式是免费的。

主键选型要看存储引擎。InnoDB 是聚簇索引，数据按主键顺序物理存放，所以主键有序等于顺序插入、页写满再分裂；主键随机等于随机插入、页分裂加碎片加写放大。自增 BIGINT 是 8 字节、有序、索引小，缺点是可枚举、分库分表时多写入者会冲突、会泄露业务量。UUIDv4 是 16 字节随机值，全局唯一但插入随机；UUIDv7 和雪花把时间戳放在高位，兼顾唯一与有序，代价是依赖时钟，雪花还要处理时钟回拨。用业务字段（邮箱、手机号）做主键是最差的选择：它会变、很长，而且所有二级索引都要带上它。

索引不是免费的：每个二级索引是一棵额外的 B+ 树，写入时要同步维护，占空间，还会干扰优化器。InnoDB 的二级索引叶子存的是主键值，所以主键越长，所有二级索引都跟着变长，这也是别用 UUID 当主键的另一个理由。

约束的边界要分清。`NOT NULL`、`DEFAULT`、`CHECK` 是行级、低成本的；`UNIQUE` 是并发安全的最后防线；外键保证引用完整性，但每次写入要检查父表、高并发下有锁开销，分库分表后跨库外键根本不可用，所以很多团队用应用层校验加定期对账替代。还要注意 MySQL 8.0.16 之前 `CHECK` 只解析不执行，PG 和 SQLite 是真执行。

迁移的核心是先扩后收：先加新列或新表（可空、有默认值，老代码不受影响），再双写（新旧代码同时写两份），然后回填历史数据（分批、限速、可断点续跑），接着校验（行数、总额、NULL 数对账），再切读（读新列），停双写，最后删旧列。每一步都能独立回滚，任何一步失败都不会让系统处于两边都不完整的状态。

在线 DDL 的能力各家不同。MySQL 8.0 的 `ALGORITHM=INSTANT` 加列或改默认值是秒级元数据操作，`INPLACE` 重建表但允许并发 DML，不过仍要拿 MDL 锁、仍会产生复制延迟；PG 11 之后 `ADD COLUMN` 带默认值是元数据操作，改类型会重写表，加索引要用 `CREATE INDEX CONCURRENTLY` 且不能放在事务里；SQLite 的 `ALTER TABLE` 只能加列、改名、删列（3.35 起），改类型或加约束必须走建新表、拷贝、改名的重建流程。

## 三、代码逐行

完整脚本在 `code` 里，演示 SQLite 的表重建、分批回填、校验、切换与回滚。逐行说清关键部分：

1. `PRAGMA foreign_keys = OFF`：SQLite 的外键是每连接开关，默认关闭，但如果你开了，重建表期间 `RENAME` 会改写子表里的引用，必须先关。这是官方重建流程的第一步，漏了会在有外键的库上出诡异问题。
2. `CREATE TABLE orders_new (...)`：用新表名而不是直接 `ALTER TABLE`。SQLite 不支持改列类型、加 CHECK、改主键，唯一的办法是建一张结构正确的新表再把数据搬过去。
3. `CAST(ROUND(COALESCE(amount, 0) * 100) AS INTEGER)`：金额从浮点转成整数分。`ROUND` 不能省：`19.99 * 100` 在浮点里可能是 `1998.9999999999998`，直接 `CAST` 截断成 1998，每单少一分。存整数分是金额的通用做法，展示时再除以 100。
4. `CASE WHEN status IN ('pending','paid','refunded') THEN status ELSE 'pending' END`：回填时清洗脏数据。新表的 `CHECK` 会拒绝非法值，如果不先映射，整个 `INSERT ... SELECT` 会因为一行脏数据失败；先 `SELECT` 统计有哪些非法值，再决定映射规则，比事后救火便宜。
5. `WHERE id > 0 AND id <= 2`：分批回填。一次更新 800 万行会持有长事务、撑大 undo、拖垮复制；按主键区间每批几千到几万行，每批单独提交，失败可以从中断处继续。批大小要压测，太大锁久、太小事务开销高。
6. 校验查询里的 `COUNT(*)`、`SUM(amount_cents)`、`SUM(amount_cents IS NULL)`：迁移必须可验证。行数对不上、总额对不上、出现 NULL，任何一条不满足都不能切。只靠「脚本没报错」判断迁移成功，是最常见的自欺。
7. `BEGIN; ALTER TABLE orders_v1 RENAME TO orders_old; ALTER TABLE orders_new RENAME TO orders; COMMIT;`：切换放在一个事务里，要么全切要么不切。SQLite 和 PG 的 DDL 是事务性的，MySQL 的 DDL 会隐式提交，所以 MySQL 上的切换要靠双写加灰度读，而不是靠事务。
8. `CREATE INDEX IF NOT EXISTS ix_orders_created ON orders(created_at, id)`：`IF NOT EXISTS` 让脚本可重复执行，迁移脚本幂等是底线。在线建索引在 PG 用 `CONCURRENTLY`、MySQL 用 `ALGORITHM=INPLACE, LOCK=NONE`，SQLite 会短暂锁库，要在低峰期做。


## 完整示例代码

```sql
-- sql-12 完整示例：SQLite 表重建式迁移
-- 顺序：建新表 → 分批回填 → 校验 → 事务内切换 →（可回滚）
-- 脚本可重复执行：开头先 DROP，结尾用 IF NOT EXISTS。

PRAGMA foreign_keys = OFF;   -- 重建流程第 1 步，有外键的库必须关

DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS orders_new;
DROP TABLE IF EXISTS orders_old;
DROP TABLE IF EXISTS orders_v1;

-- 旧结构：金额用浮点、状态无约束、时间可空
CREATE TABLE orders_v1 (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL,
  amount     REAL,
  status     TEXT,
  created_at TEXT
);
INSERT INTO orders_v1 (id, user_id, amount, status, created_at) VALUES
  (1, 101,  19.99, 'paid',    '2026-03-01 10:00:00'),
  (2, 102,   0.10, 'paid',    '2026-03-01 11:00:00'),
  (3, 103,   0.20, 'unknown', '2026-03-02 09:00:00'),
  (4, 104, 100.00, NULL,      NULL),
  (5, 105,   5.55, 'refunded','2026-03-03 12:00:00');

-- ① 目标结构：金额存整数分，状态受 CHECK 约束，时间 NOT NULL
CREATE TABLE orders_new (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  status       TEXT    NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending','paid','refunded')),
  created_at   TEXT    NOT NULL
);

-- ② 回填第 1 批（id 1-2）：类型转换 + 脏数据清洗
INSERT INTO orders_new (id, user_id, amount_cents, status, created_at)
SELECT id,
       user_id,
       CAST(ROUND(COALESCE(amount, 0) * 100) AS INTEGER),
       CASE WHEN status IN ('pending','paid','refunded') THEN status
            ELSE 'pending' END,
       COALESCE(created_at, '1970-01-01 00:00:00')
FROM orders_v1 WHERE id > 0 AND id <= 2;

-- ② 回填第 2 批（id 3-4）
INSERT INTO orders_new (id, user_id, amount_cents, status, created_at)
SELECT id, user_id,
       CAST(ROUND(COALESCE(amount, 0) * 100) AS INTEGER),
       CASE WHEN status IN ('pending','paid','refunded') THEN status ELSE 'pending' END,
       COALESCE(created_at, '1970-01-01 00:00:00')
FROM orders_v1 WHERE id > 2 AND id <= 4;

-- ② 回填第 3 批（id 5 起）
INSERT INTO orders_new (id, user_id, amount_cents, status, created_at)
SELECT id, user_id,
       CAST(ROUND(COALESCE(amount, 0) * 100) AS INTEGER),
       CASE WHEN status IN ('pending','paid','refunded') THEN status ELSE 'pending' END,
       COALESCE(created_at, '1970-01-01 00:00:00')
FROM orders_v1 WHERE id > 4;

-- ③ 校验：行数、金额（分）、时间空值数
SELECT (SELECT COUNT(*) FROM orders_v1)  AS old_rows,     -- 5
       (SELECT COUNT(*) FROM orders_new) AS new_rows,     -- 5
       (SELECT CAST(ROUND(SUM(COALESCE(amount,0)) * 100) AS INTEGER)
          FROM orders_v1)                AS old_cents,    -- 12584
       (SELECT SUM(amount_cents) FROM orders_new) AS new_cents,  -- 12584
       (SELECT COUNT(*) FROM orders_new WHERE created_at IS NULL) AS null_created;  -- 0

-- ④ 切换：DDL 放同一事务，要么全切要么不切
BEGIN;
ALTER TABLE orders_v1 RENAME TO orders_old;
ALTER TABLE orders_new RENAME TO orders;
COMMIT;

-- ⑤ 回滚（取消注释即可执行，数据都还在）
-- BEGIN;
-- ALTER TABLE orders RENAME TO orders_new;
-- ALTER TABLE orders_old RENAME TO orders_v1;
-- COMMIT;

-- ⑥ 迁移后补索引：IF NOT EXISTS 保证脚本幂等
CREATE INDEX IF NOT EXISTS ix_orders_created ON orders(created_at, id);

-- ⑦ 金额浮点的坑：这条返回 0，说明 0.1 + 0.2 在浮点里不等于 0.3
SELECT (0.1 + 0.2 = 0.3) AS float_equal;   -- 0

-- ⑧ 迁移后的读取
SELECT id, user_id, amount_cents, status, created_at FROM orders ORDER BY id;
-- 1:1999 paid / 2:10 paid / 3:20 pending / 4:10000 pending / 5:555 refunded
```

## 四、三个常见误区

### 误区一：给已有表加 NOT NULL 列就是一条 ALTER

现象：开发库跑通，生产库报错，或者 MySQL 非严格模式下悄悄填了空串或 0，埋下脏数据。已有行没有值，`NOT NULL` 必然失败，除非给 `DEFAULT`。正确做法：先加可空列或带默认值的列，回填，校验无 NULL，再加 `NOT NULL` 约束（SQLite 要重建表，MySQL 8 可以 `MODIFY ... NOT NULL`，但仍有锁）。

### 误区二：UUID 做主键比自增更分布式、更安全

现象：用 UUIDv4 做 InnoDB 主键，写入 QPS 掉一半，表体积翻倍，二级索引也膨胀。随机主键破坏聚簇索引的顺序插入，导致页分裂和碎片；16 字节主键还会被复制进每个二级索引。正确做法：需要全局唯一就用 UUIDv7 或雪花这类时间有序的 ID，或者自增加分片步长；需要防枚举就在对外暴露的字段上单独加一个随机 token，而不是换主键。

### 误区三：迁移就是跑一条 DDL，失败了大不了重跑

现象：脚本不幂等（重复执行报列已存在）、不可回滚（旧列已删）、锁表时间长（业务写入被阻塞）。迁移是一个有状态的过程，不是一条语句。正确做法：脚本写成幂等（`IF NOT EXISTS` 或先查元数据）、按先扩后收分步、每步留回滚脚本、先在影子库或小库演练、观察复制延迟和锁等待，必要时用在线 DDL 工具。

## 五、边界与代价

反范式的代价是一致性维护成本：双写可能一边成功一边失败，触发器难调试，对账要写额外任务。只有读路径确实被 JOIN 拖慢、或者业务上需要历史快照时才值得；「以后可能要查」不是理由。

外键的代价是写入时的父表检查和锁，以及分库分表后的不可用。核心引用（订单到用户）可以用外键，日志、事件这类高写入低关联的表就别加；逻辑删除（`deleted_at`）和外键的组合尤其要小心，父行不能物理删除。

迁移的代价是双倍存储、双写代码、时间窗口。一次完整的先扩后收可能跨几个发布周期，代码里要同时兼容新旧两种结构，测试成本翻倍。反例：内部工具表只有 1000 行、可以停机 5 分钟，直接 `ALTER TABLE` 加列最省事，硬套四步迁移是过度设计。另一个反例：给 `is_deleted` 这种只有 0 和 1 的列建单列索引，选择性极低，优化器基本不会用，白付写放大和空间。

在线 DDL 也不是零成本：`INSTANT` 之外的算法会重建表、占用 IO、产生复制延迟；`CREATE INDEX CONCURRENTLY` 失败会留下 invalid 索引需要手动清理；MDL 等待会让后续查询排队。任何 DDL 都要在低峰期、有监控、有回滚预案的前提下执行。

## 六、动手任务

在 `code` 的基础上完成一次完整迁移，20 分钟内：

1. 把 `orders_v1` 迁移到新结构：金额转成整数分、状态非法值映射为 `pending`、`created_at` 补上 `NOT NULL` 并用 `1970-01-01` 兜底。
2. 写校验查询，输出旧表行数、新表行数、旧表金额总和、新表金额总和，四个数必须对得上（注意单位换算）。
3. 写回滚脚本，把 `orders` 换回 `orders_v1` 并验证行数一致。
4. 把回填改成分批（每批 2 行），打印每批处理后的行数，确认可以中断续跑。

预期输出：校验结果满足旧表行数等于新表行数、旧表金额乘 100 等于新表金额；回滚后 `orders` 的行数与原表一致；分批日志显示 2、4、5 递增。

## 七、一句话总结

- 范式消除更新异常，反范式用一致性换读性能，冗余只在读瓶颈或需要历史快照时才值得。
- 主键选型的本质是插入顺序、体积、唯一性来源三者的取舍，随机 UUID 会惩罚聚簇索引。
- 约束分层：`NOT NULL`、`DEFAULT`、`CHECK` 便宜，`UNIQUE` 是并发安全的底线，外键要看分库与写入量。
- 迁移用先扩后收：先加、双写、回填、校验、切读、再删，每一步都可回滚。
- 在线 DDL 有锁和复制延迟的代价，脚本要幂等、要演练、要有回滚预案。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/sql)
- 🧭 章节导航：[← 上一篇：08 · 事务与并发：别把数据写坏](/blog/posts/sql-roadmap-08-transactions-and-concurrency/) ｜ [路线目录](/blog/sql-roadmap/) ｜ [下一篇：10 · 慢查询治理：从执行计划到改写 →](/blog/posts/sql-roadmap-10-slow-query-tuning/)
