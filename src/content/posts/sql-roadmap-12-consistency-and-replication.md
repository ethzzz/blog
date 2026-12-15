---
title: "12 · 一致性：读写分离与分布式事务概览"
published: 2026-12-12T15:00:00+08:00
description: "用户点了「提交订单」，支付成功，跳详情页——页面显示「订单不存在」。刷新一下又有了。日志里主库写入成功，从库查询为空，时间差 300 毫秒。这就是「读己之写」被破坏：用户自己的写，自己读不到。"
tags: ["SQL", "精通", "学习路线"]
category: "SQL学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[SQL 与数据库实战](/blog/sql-roadmap/) · 阶段 4（精通）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/sql)。

## 一、先看一个会出事的场景

用户点了「提交订单」，支付成功，跳详情页——页面显示「订单不存在」。刷新一下又有了。日志里主库写入成功，从库查询为空，时间差 300 毫秒。这就是「读己之写」被破坏：用户自己的写，自己读不到。

第二个现场在支付回调。支付平台因为超时重试，同一个 `trade_no` 的回调来了三次。代码里没有幂等判断，三次都执行了「扣库存、发货」，用户收到三件商品，仓库少三件货。

第三个现场在跨服务。订单服务先调库存服务扣减，再写自己的订单表，第二步超时失败。库存已经扣了，订单没有——钱货两空，而且没有任何告警，直到一周后对账才发现三笔差异。

三件事分别对应三个层次：单库主从之间的一致性、重复请求的幂等、跨服务写操作的原子性。它们看起来是三个问题，本质上是同一件事的三张脸——**只要数据分布在多个写入点，就不存在「一次提交，处处生效」**。

## 二、原理：复制是异步的，原子性是稀缺的

主从复制不是「同步写两份」。主库提交后把变更写进 binlog（MySQL）或 WAL（PostgreSQL），再传到从库回放。中间任何一段都可能慢：大事务让单个日志事件变得巨大；从库回放（MySQL 5.7 起支持基于组提交的并行复制，但热点表仍然串行）；从库上跑着一条长查询，回放要等锁；网络抖动；从库规格比主库低。所以延迟是常态，不是故障，几十毫秒到几秒都正常，主库压力大时能到十几秒。

「读己之写」是一条会话级保证：同一个用户在写之后的读，必须能看到自己的写。三种实现——写后一段时间内强制读主库（简单，但窗口内的读全压主库）；按位点比较（记住自己写的 GTID 或 LSN，从库追上才读）；会话粘性（同一会话固定路由到一个节点）。代价都是「部分读回主库」。

分布式事务要解决的是跨库、跨服务的原子提交，而这件事在工程上没有廉价解。只有三条路：两阶段提交（协调者先问所有参与者能不能提交，全票通过再统一提交）、补偿（先做，错了再撤，Saga 与 TCC）、把跨库变成同库（本地消息表加重试，达到最终一致）。

两阶段提交的问题不在协议，在阻塞：参与者 prepare 之后要持有锁等协调者的决定，协调者挂了或网络分区，锁就一直不放；XA 事务还会占住数据库连接，和连接池、消息中间件的生命周期经常对不上。

TCC 把「提交」拆成 Try（预留）、Confirm（确认）、Cancel（释放）。业务侵入大，还要处理三个经典问题：空回滚（Try 没到，Cancel 先到）、悬挂（Cancel 之后 Try 才到）、幂等（Confirm 和 Cancel 被重试多次）。

Saga 是「正向链加补偿链」，每步都是本地事务。它没有隔离性，中间状态对外可见，通常要靠语义锁（比如订单状态机）挡住；补偿必须幂等、可重试，还要有死信和人工兜底。

本地消息表最朴素：业务写和消息写放进同一个本地事务，数据库保证它们一起成功或一起失败；投递由轮询或变更捕获完成，失败重试；消费端用唯一键做幂等。它换来的是最终一致，代价是秒级延迟和「消息可能重复」。

一句话记住取舍：一致性越强，延迟越高、可用性越低、失败处理越复杂。

## 三、代码逐行

**① `BEGIN IMMEDIATE`**：SQLite 默认是 deferred，事务开始时并不拿写锁，第一条写语句才尝试升级；两个事务都先读后写时，就可能互相等成 `SQLITE_BUSY` 甚至死锁。`IMMEDIATE` 在事务开始就拿到 RESERVED 锁，把冲突提前到最前面，配合 `PRAGMA busy_timeout` 排队等待。MySQL 的对应物是 `BEGIN` 加 `SELECT ... FOR UPDATE`，PostgreSQL 同理。

**② `UPDATE stock SET qty = qty - 2 WHERE sku = 'T-100' AND qty >= 2`**：判断和扣减必须在同一条语句里完成。先 `SELECT qty` 再 `UPDATE` 是经典的 check-then-act，两个并发请求都能读到 5，然后各扣 2，库存变成 1 却卖出了 4 件。条件写进 `WHERE` 之后，受影响行数就是答案：1 表示扣成功，0 表示库存不足，必须 `ROLLBACK`。

```sql
-- 错误：check-then-act，两个并发请求都读到 5，然后各扣 2
SELECT qty FROM stock WHERE sku = 'T-100';          -- 5
UPDATE stock SET qty = 5 - 2 WHERE sku = 'T-100';

-- 正确：判断与扣减在同一条语句，受影响行数就是结论
UPDATE stock SET qty = qty - 2 WHERE sku = 'T-100' AND qty >= 2;
```

**③ `INSERT INTO outbox ...` 与订单写在同一个事务里**：这是本地消息表的全部秘密。如果消息在事务提交之后才发，就会出现「订单成功、消息没发」；如果在之前发，又会出现「消息发了、订单回滚」。放进同一个事务，原子性由数据库保证，而不是由你的代码保证。

**④ `msg_id TEXT NOT NULL UNIQUE`**：唯一约束是幂等的第一道防线，也是最便宜的一道。`msg_id` 要由业务生成（例如 `ord-1001-created`），不能用自增主键——重试时你无法用自增 id 认出「这是同一条消息」。

**⑤ 抢占式投递**：`UPDATE outbox SET status='sent' WHERE id = (SELECT ... WHERE status='pending' ORDER BY id LIMIT 1) AND status='pending'`。两个 worker 同时执行，只有一个的受影响行数是 1，另一个是 0。这是 CAS（compare-and-swap）：把「取任务」和「标记已取」合成一条语句，不需要额外的分布式锁。示例里连续执行两次，第一次 `changes() = 1`，第二次 `changes() = 0`。

**⑥ `INSERT OR IGNORE INTO processed`**：消费端幂等。第一次插入 `changes() = 1`，重复投递时 `changes() = 0`，业务逻辑据此跳过。MySQL 写 `INSERT IGNORE`（注意它会吞掉包括数据截断在内的错误）或 `INSERT ... ON DUPLICATE KEY UPDATE`，PostgreSQL 写 `ON CONFLICT DO NOTHING`。

```sql
-- 同一个语义，三种方言：靠唯一键把重复投递变成无害操作
INSERT OR IGNORE INTO processed (msg_id, processed_at) VALUES (?, ?);   -- SQLite
INSERT IGNORE    INTO processed (msg_id, processed_at) VALUES (?, ?);   -- MySQL
INSERT INTO processed (msg_id, processed_at) VALUES (?, ?)
ON CONFLICT (msg_id) DO NOTHING;                                        -- PostgreSQL
```

**⑦ 读己之写的路由判断**：`CASE WHEN lag_ms <= 200 AND applied_lsn >= 1042 THEN 'replica' ELSE 'primary' END`。它同时看两个条件：从库落后不超过 200 毫秒，且已经回放到我这次写对应的位点（1042）。两个条件都满足才读从库，否则回主库。只判断延迟是不够的——延迟小不代表我那条变更已经回放。

**⑧ 对账 SQL**：`status = 'pending' AND created_at < 阈值` 找出卡住的消息；`stock.qty` 与 `orders` 汇总对比找出钱货不一致。没有对账的「最终一致」，实际是「不知道一不一致」。


## 完整示例代码

```sql
-- sql-11 一致性：本地消息表 / 幂等消费 / 读己之写路由 / 对账（SQLite 3.35+ / sql.js）
-- SQLite 是单机单写者，没有主从；主从延迟用 replication 表模拟，
-- 读路由的判定逻辑与真实中间件一致。

PRAGMA foreign_keys = ON;

DROP TABLE IF EXISTS stock;
DROP TABLE IF EXISTS stock_init;
DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS outbox;
DROP TABLE IF EXISTS processed;
DROP TABLE IF EXISTS replication;

CREATE TABLE stock (
  sku TEXT    PRIMARY KEY,
  qty INTEGER NOT NULL CHECK (qty >= 0)   -- 可售库存，不能让 CHECK 有机会触发
);

CREATE TABLE stock_init (                 -- 真实系统里是库存流水，这里简化成初始值
  sku TEXT    PRIMARY KEY,
  qty INTEGER NOT NULL
);

CREATE TABLE orders (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL,
  sku        TEXT    NOT NULL,
  qty        INTEGER NOT NULL,
  amount     INTEGER NOT NULL,
  status     TEXT    NOT NULL DEFAULT 'created',
  created_at TEXT    NOT NULL
);

CREATE TABLE outbox (                     -- 本地消息表：与业务表同库、同事务
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  msg_id     TEXT    NOT NULL UNIQUE,     -- 业务生成，重试时能认出是同一条
  topic      TEXT    NOT NULL,
  payload    TEXT    NOT NULL,
  status     TEXT    NOT NULL DEFAULT 'pending',   -- pending | sent | failed
  retry      INTEGER NOT NULL DEFAULT 0,
  created_at TEXT    NOT NULL,
  sent_at    TEXT
);

CREATE TABLE processed (                  -- 消费端幂等表
  msg_id       TEXT PRIMARY KEY,
  processed_at TEXT NOT NULL
);

CREATE TABLE replication (                -- 模拟从库位点：applied_lsn 已回放到哪
  node        TEXT    PRIMARY KEY,
  applied_lsn INTEGER NOT NULL,
  lag_ms      INTEGER NOT NULL
);

INSERT INTO stock      (sku, qty)   VALUES ('T-100', 5), ('T-200', 1);
INSERT INTO stock_init (sku, qty)   VALUES ('T-100', 5), ('T-200', 1);
INSERT INTO replication(node, applied_lsn, lag_ms) VALUES ('r1', 1042, 80);

-- ① 一个本地事务里做三件事：扣库存、写订单、写消息
BEGIN IMMEDIATE;   -- 一开始就拿写锁，避免「读后升级」造成的 BUSY / 死锁
UPDATE stock SET qty = qty - 2 WHERE sku = 'T-100' AND qty >= 2;
INSERT INTO orders (id, user_id, sku, qty, amount, created_at)
VALUES (1001, 7, 'T-100', 2, 3980, '2026-03-01 10:00:00');
INSERT INTO outbox (msg_id, topic, payload, created_at)
VALUES ('ord-1001-created', 'order.created', '{"order_id":1001}', '2026-03-01 10:00:00');
COMMIT;
-- stock: T-100 = 3；orders 1 行；outbox 1 行 pending

-- ② 反例：库存不足时必须整体回滚，不能只回滚一半
BEGIN IMMEDIATE;
UPDATE stock SET qty = qty - 99 WHERE sku = 'T-100' AND qty >= 99;   -- 受影响 0 行
INSERT INTO orders (id, user_id, sku, qty, amount, created_at)
VALUES (1002, 8, 'T-100', 99, 1, '2026-03-01 10:01:00');
ROLLBACK;
-- 检查：stock 仍是 3、orders 仍 1 行、outbox 仍 1 行
SELECT (SELECT qty FROM stock WHERE sku = 'T-100') AS stock_qty,
       (SELECT COUNT(*) FROM orders)               AS order_rows,
       (SELECT COUNT(*) FROM outbox)               AS outbox_rows;
-- 3 | 1 | 1

-- ③ 投递：CAS 抢占，两个 worker 同时跑也只有一个成功
UPDATE outbox
   SET status = 'sent', sent_at = '2026-03-01 10:00:05'
 WHERE id = (SELECT id FROM outbox WHERE status = 'pending' ORDER BY id LIMIT 1)
   AND status = 'pending';
SELECT changes() AS first_delivery;   -- 1

UPDATE outbox
   SET status = 'sent', sent_at = '2026-03-01 10:00:06'
 WHERE id = (SELECT id FROM outbox WHERE status = 'pending' ORDER BY id LIMIT 1)
   AND status = 'pending';
SELECT changes() AS second_delivery;  -- 0（没有可抢的消息，不是重复投递）

-- ④ 消费幂等：同一 msg_id 第二次插入被唯一键挡住
INSERT OR IGNORE INTO processed (msg_id, processed_at)
VALUES ('ord-1001-created', '2026-03-01 10:00:06');
SELECT changes() AS first_consume;    -- 1

INSERT OR IGNORE INTO processed (msg_id, processed_at)
VALUES ('ord-1001-created', '2026-03-01 10:00:07');
SELECT changes() AS second_consume;   -- 0，业务逻辑据此跳过

SELECT COUNT(*) AS processed_rows FROM processed;   -- 1

-- ⑤ 读己之写：位点够了才读从库，否则回主库
--    本次写入落在 lsn = 1042；读之前先比较「从库已回放到哪 + 落后多久」
SELECT CASE
         WHEN lag_ms <= 200 AND applied_lsn >= 1042 THEN 'replica'
         ELSE 'primary'
       END AS read_from
FROM replication WHERE node = 'r1';
-- replica

UPDATE replication SET lag_ms = 1500 WHERE node = 'r1';   -- 主库突然有个大事务
SELECT CASE
         WHEN lag_ms <= 200 AND applied_lsn >= 1042 THEN 'replica'
         ELSE 'primary'
       END AS read_from
FROM replication WHERE node = 'r1';
-- primary（延迟超阈值，回主库读）

-- ⑥ 对账一：卡在 pending 超过五分钟的消息（投递线程挂了、队列堵了）
INSERT INTO outbox (msg_id, topic, payload, created_at)
VALUES ('ord-1003-created', 'order.created', '{"order_id":1003}', '2026-03-01 09:40:00');

SELECT msg_id, status, created_at
FROM outbox
WHERE status = 'pending'
  AND created_at < '2026-03-01 09:55:00';   -- 假定「现在」是 10:00:00
-- ord-1003-created | pending | 2026-03-01 09:40:00

-- ⑦ 对账二：可售 + 已占用必须等于初始库存，否则就是钱货不一致
SELECT s.sku,
       s.qty                              AS sellable,
       COALESCE(SUM(o.qty), 0)            AS reserved,
       i.qty                              AS initial,
       s.qty + COALESCE(SUM(o.qty), 0) = i.qty AS balanced
FROM stock s
JOIN stock_init i ON i.sku = s.sku
LEFT JOIN orders o ON o.sku = s.sku AND o.status = 'created'
GROUP BY s.sku, s.qty, i.qty
ORDER BY s.sku;
-- T-100 | 3 | 2 | 5 | 1（balanced = 1，一致）
-- T-200 | 1 | 0 | 1 | 1（没有订单，也一致）

-- ── MySQL / PostgreSQL 对照 ───────────────────────────────
-- 事务：MySQL InnoDB 用 BEGIN + SELECT ... FOR UPDATE 拿行锁，隔离级别默认 REPEATABLE READ；
--       PostgreSQL 默认 READ COMMITTED，冲突时用 SELECT ... FOR UPDATE 或 ON CONFLICT。
-- 条件更新：MySQL 判断受影响行数用 executeUpdate 的返回值（或 ROW_COUNT()），
--       PostgreSQL 用 UPDATE ... RETURNING id 判断是否命中。
-- CAS 抢占：MySQL 8 的 SKIP LOCKED 更省事：
--       SELECT id FROM outbox WHERE status='pending' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED
-- 幂等插入：MySQL 用 INSERT IGNORE / ON DUPLICATE KEY UPDATE；
--       PostgreSQL 用 INSERT ... ON CONFLICT (msg_id) DO NOTHING。
-- 主从：MySQL 看 SHOW REPLICA STATUS 的 Seconds_Behind_Source 与
--       WAIT_FOR_EXECUTED_GTID_SET；PostgreSQL 看 pg_last_wal_replay_lsn() 与
--       pg_last_wal_receive_lsn()。两者都只是「延迟指标」，不代表你要的那条变更已回放。
```

## 四、三个常见误区

### 误区一：读写分离后所有读都走从库

现象：刚下的单查不到，刚改的昵称还是旧的，支付回调里查订单状态读到「未支付」。

为什么错：复制是异步的，从库永远可能落后；「写后立刻读」是最不安全的一类读，而它恰好是用户最容易感知的。

正确做法：写后若干秒（或按位点）读主库；库存、余额、支付状态这类关键校验读主库；列表、报表、历史查询读从库。把「哪些读必须读主」写成一张清单，而不是让中间件无脑分流。

### 误区二：上了 2PC 或 XA 就等于强一致

现象：以为分布式事务搞定了，结果高峰期大量超时、连接池被打满、从库延迟飙升。

为什么错：2PC 在 prepare 阶段持锁等协调者，协调者故障或网络分区时参与者长时间阻塞；XA 事务跨连接池、跨消息中间件时行为不一致，很多框架干脆不支持。

正确做法：能避免就避免——同一个库、同一个服务、用状态机把长事务拆短；确实需要强一致且并发不高（资金、库存的核心扣减）时才用 2PC，并把超时、重试、人工介入都设计好。

### 误区三：Saga 没有幂等和补偿兜底

现象：补偿执行了两次，钱退了两遍；或者补偿失败后没人重试，订单永远卡在「退款中」。

为什么错：Saga 只保证「会尝试补偿」，不保证补偿成功；网络重试会让补偿重复执行。正向操作不可逆（已发货、已开票）时，Saga 根本没有可用的补偿。

正确做法：每个正向与补偿操作都要有幂等键；补偿要可重试、有次数上限、进死信队列并告警；不可逆的步骤尽量放在流程最后，或者用人工审核兜底。

补充一个更隐蔽的变体：把「最终一致」当成「不用管」。消息丢了、消费失败了、补偿卡住了，只要没有对账和告警，系统就处在静默不一致状态——这比直接报错更危险。

## 五、边界与代价

强一致（2PC 与 XA）的成本是可见的：多一到两个网络往返、锁持有时间变长、吞吐下降，协调者还是单点。它适合资金、库存这类「错了要赔钱」且并发不高的核心链路，不适合把整条下单链路都包进去。

TCC 要为每个参与方写 Try、Confirm、Cancel 三个接口，还要处理空回滚、悬挂、幂等，开发成本通常是普通接口的三倍。它适合有明确资源预留语义的业务：优惠券锁定、额度冻结、库存预占。

Saga 适合长流程、每一步都可补偿的场景（旅游预订、订单履约）；缺隔离性，中间状态会被别的请求看到，要靠状态机或语义锁挡住。不可逆操作（发货、开票）要么放到最后，要么人工介入。

本地消息表要求业务表和消息表在同一个库——跨库就不原子了。消息有秒级延迟，消息表会膨胀，需要定期清理已发送的记录，消费端必须幂等。如果消息投递依赖轮询，轮询频率与延迟、数据库压力直接相关，要单独调。

读己之写会用主库承接一部分读流量：写后窗口越长、主库压力越大。位点比较需要复制协议暴露位点（GTID、LSN），而且要把位点随会话传递，中间件和缓存层都要配合。

反例：后台报表页要求「强一致」，于是所有查询都走主库。报表的慢查询把主库的 buffer pool 和连接数吃满，下单接口跟着超时。这类场景的正确做法是离线副本加容忍 T+1，而不是把「一致性」当成政治正确。

## 六、动手任务

1. 按 `code` 跑一遍下单事务，确认 `stock` 从 5 变 3、`outbox` 多出一条 `pending`、`orders` 多出一行；三步必须在同一个 `BEGIN IMMEDIATE ... COMMIT` 里。
2. 故意制造失败：把库存更新改成 `qty >= 99`（受影响行数为 0），或者让订单插入违反主键，然后 `ROLLBACK`，验证 `stock` 仍是 3、`orders` 没有新增、`outbox` 没有新消息。
3. 连续投递同一条消息两次，确认第二次 `changes()` 为 0、`processed` 只有一行——这就是幂等。
4. 写两条对账 SQL：一条找出 `status = 'pending'` 且 `created_at` 早于「当前时间减五分钟」的消息；一条对比 `stock.qty` 与 `orders` 里该 SKU 的汇总数量，输出不一致的行。说明这两条 SQL 应该多久跑一次、阈值怎么定。

验收：第 2 步失败后三张表都没有残留；第 3 步第二次 `changes() = 0`；第 4 步能各举出一条会命中的构造数据。

## 七、一句话总结

- 复制是异步的，延迟是常态，写后读要能按位点回主库。
- 跨库没有免费的原子性，只有两阶段提交和补偿两条路。
- 本地消息表把跨库问题变成同库问题，代价是延迟和重复投递。
- 幂等不是可选项：所有可能重试的路径都必须有唯一键。
- 没有对账和告警的最终一致，等于没有一致。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/sql)
- 🧭 章节导航：[← 上一篇：11 · 大数据量：游标分页、覆盖索引与分表](/blog/posts/sql-roadmap-11-large-scale-pagination/) ｜ [路线目录](/blog/sql-roadmap/) ｜ [返回路线主页：SQL 与数据库实战 →](/blog/sql-roadmap/)
