---
title: "08 · 事务与并发：别把数据写坏"
published: 2026-12-12T13:00:00+08:00
description: "秒杀活动开始，库存 100，两个请求同时进来：A 读出 100，B 也读出 100，A 写回 99，B 写回 99。卖了 2 件，库存只减了 1。财务侧更直接：转账服务先 UPDATE accounts SET balance =…"
tags: ["SQL", "实战", "学习路线"]
category: "SQL学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[SQL 与数据库实战](/blog/sql-roadmap/) · 阶段 3（实战）· 预计 48 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/sql)。

## 一、先看一个会出事的场景

秒杀活动开始，库存 100，两个请求同时进来：A 读出 100，B 也读出 100，A 写回 99，B 写回 99。卖了 2 件，库存只减了 1。财务侧更直接：转账服务先 `UPDATE accounts SET balance = balance - 100 WHERE id = 1`，再 `UPDATE accounts SET balance = balance + 100 WHERE id = 2`，第二条因为连接超时失败，两条语句没有事务包住，100 块凭空消失。还有一类更隐蔽：订单服务用「先 SELECT 查有没有，没有再 INSERT」做幂等，用户网络重试，两个请求同时查到没有，于是插了两条，退款退了两遍。

这些问题不是 SQL 语法写错了，而是并发下的读、改、写没有原子性保证。事务和隔离级别就是数据库为这类问题准备的工具箱，但工具箱里每件工具都有适用边界，用错了比不用更糟。

## 二、原理：它到底怎么运作

ACID 四个字母对应四套机制。原子性靠 undo log 或 rollback journal：事务里每次修改都记一份「怎么改回去」，失败时反向执行。一致性是最容易被误解的一个，数据库只能保证它知道的约束（主键、唯一、外键、CHECK、NOT NULL），业务不变量比如「转账前后总额不变」要靠在事务边界里写条件、加约束一起守。隔离性靠锁和 MVCC，持久性靠 redo log 或 WAL 在提交时刷盘。

隔离级别要解决四种异常：脏读（读到别人未提交的写）、不可重复读（同一事务两次读同一行结果不同）、幻读（同一事务两次范围查询多出或少了行）、丢失更新（两个事务都基于旧值写回）。SQL 标准给了四个级别：READ UNCOMMITTED、READ COMMITTED、REPEATABLE READ、SERIALIZABLE。但标准和实现差别很大：MySQL InnoDB 默认 REPEATABLE READ，用 MVCC 快照读加 next-key lock 当前读，基本消除了幻读；PG 默认 READ COMMITTED，SERIALIZABLE 用可串行化快照隔离，冲突时抛 40001 让你重试；SQLite 默认就是 SERIALIZABLE，靠文件锁和 WAL 快照，写是全局串行的。

MVCC 的直觉：每一行有多个版本，读的时候数据库先确定一个可见性快照，只看得见快照之前已提交的版本，所以读不加锁、写不阻塞读。写的时候才加行锁，并在提交时生成新版本。快照读（普通 SELECT）和当前读（`SELECT ... FOR UPDATE`、`UPDATE`、`DELETE`）是两条路径：前者看快照，后者看最新已提交版本并加锁。混用这两条路径，就会出现「同一事务里两次查询结果不一样」的困惑。

死锁是两个事务以相反顺序申请锁，形成环：事务 A 锁了行 1 等行 2，事务 B 锁了行 2 等行 1。数据库有 wait-for graph 检测，发现环就回滚其中一个（通常回滚代价小的），报 deadlock。SQLite 没有行锁，靠 `SQLITE_BUSY` 和 `busy_timeout` 重试，严格说也会卡住，只是形态不同。排查 MySQL 用 `SHOW ENGINE INNODB STATUS` 的 LATEST DETECTED DEADLOCK 段，PG 看日志里的 deadlock detected，两处都会打印两个事务的完整 SQL 和持锁、等锁信息。

再补一层锁的分类，排查时才看得懂日志。共享锁允许别人也读但不允许写；排他锁读写都独占；意向锁是表级标记，表示表里有人锁了行，用来快速判断能不能给整张表加锁。InnoDB 的间隙锁锁的不是记录而是索引区间，目的是阻止别人往这个区间插入新行，从而防幻读，它只在 REPEATABLE READ 及以上、且走非唯一索引或范围查询时出现。间隙锁和行锁组合起来叫 next-key lock，它也是死锁的常见来源：两个范围更新锁住了交错的区间，就会互相等待。

幂等的本质是「同一个请求执行多次，效果等于一次」。数据库能提供的最强保证是唯一约束：把幂等键（订单号、请求 ID）建成唯一索引，重复插入直接冲突，冲突就当成功处理。这比「先查再插」可靠，因为查和插之间永远有窗口。SQLite 和 PG 用 `ON CONFLICT DO NOTHING`，MySQL 用 `INSERT IGNORE` 或 `ON DUPLICATE KEY UPDATE`。

## 三、代码逐行

完整脚本在 `code` 里。逐行说清关键部分：

1. `BEGIN IMMEDIATE`：SQLite 默认的 `BEGIN` 是 deferred，先不加锁，等第一条写语句才尝试升级成写锁；如果这时别人已经持有读锁，升级会失败并立刻返回 `SQLITE_BUSY`，而不是排队。`IMMEDIATE` 在事务开始就拿写锁，把冲突提前暴露，配合 `busy_timeout` 等待，比「读到一半发现写不了」可控。
2. `UPDATE accounts SET balance = balance - 100 WHERE id = 1 AND balance >= 100`：把「余额够不够」写进 `WHERE`，让检查与扣减在同一条语句里原子完成，本质是一次比较并交换。如果先 `SELECT balance` 在应用层判断，再 `UPDATE`，两步之间就有窗口，两个请求都能通过检查。
3. `db.getRowsModified() === 0`：受影响行数为 0，说明 `WHERE` 没命中，要么账户不存在，要么余额不足。必须在同一事务里判断并回滚，不能先提交再检查。这个返回值就是条件更新这套写法的裁判。
4. `CHECK (balance >= 0)`：数据库层的最后一道防线。应用代码写错、绕过接口直接改库、历史脏数据，都会被它拦住。代价是每次写入多一次校验，以及存量数据不满足约束时加不上，所以加约束前要先清洗数据。
5. `INSERT INTO orders (..., idem_key) VALUES (...) ON CONFLICT(idem_key) DO NOTHING`：唯一索引加冲突忽略。重复请求不会报错，`getRowsModified()` 返回 0 就是「这次是重复的」信号，可以直接返回上一次的结果。
6. `ROLLBACK`：任何一步失败都回到起点。注意事务里不要做网络调用、发消息、等用户输入，事务持有锁的时间越长，别人等得越久，MVCC 的版本链也越长。
7. `PRAGMA busy_timeout = 5000`：SQLite 的等锁时间。默认是 0，一撞锁立刻 `SQLITE_BUSY`；设成 5000 毫秒，写冲突会重试等待，而不是直接失败。这是单机 SQLite 最容易被忽略的一行配置。


## 完整示例代码

```sql
-- sql-08 完整示例：事务边界 / 条件更新 / 幂等（sql.js，SQLite 3.35+）
-- SQLite 只有单写者，没有行锁与间隙锁；死锁与隔离级别的差异见文末注释。

PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;   -- 撞锁时等待 5 秒，而不是立刻 SQLITE_BUSY

DROP TABLE IF EXISTS accounts;
CREATE TABLE accounts (
  id      INTEGER PRIMARY KEY,
  name    TEXT    NOT NULL,
  balance INTEGER NOT NULL CHECK (balance >= 0)
);
INSERT INTO accounts (id, name, balance) VALUES (1, 'alice', 600), (2, 'bob', 400);

DROP TABLE IF EXISTS stock;
CREATE TABLE stock (
  sku TEXT    PRIMARY KEY,
  qty INTEGER NOT NULL CHECK (qty >= 0)
);
INSERT INTO stock (sku, qty) VALUES ('T-100', 1);

DROP TABLE IF EXISTS orders;
CREATE TABLE orders (
  id       INTEGER PRIMARY KEY,
  user_id  INTEGER NOT NULL,
  amount   INTEGER NOT NULL,
  idem_key TEXT    NOT NULL UNIQUE   -- 幂等键由客户端生成
);

-- ① 正确的转账：条件更新 + 同一事务内判断受影响行数
BEGIN IMMEDIATE;
UPDATE accounts SET balance = balance - 100
 WHERE id = 1 AND balance >= 100;   -- getRowsModified() = 1，检查与扣减原子完成
UPDATE accounts SET balance = balance + 100 WHERE id = 2;
COMMIT;
-- 结果：alice 500，bob 500，总额仍为 1000

-- ② 余额不足：受影响行数为 0，必须 ROLLBACK 而不是 COMMIT
BEGIN IMMEDIATE;
UPDATE accounts SET balance = balance - 9999
 WHERE id = 1 AND balance >= 9999;  -- getRowsModified() = 0
ROLLBACK;                           -- 若这里 COMMIT，就会留下半截状态

-- ③ 防超卖：库存判断写进 WHERE，用受影响行数判断是否抢到
BEGIN IMMEDIATE;
UPDATE stock SET qty = qty - 1 WHERE sku = 'T-100' AND qty > 0;
COMMIT;                             -- getRowsModified() = 1 抢到，= 0 售罄

-- ④ 幂等：唯一索引 + 冲突忽略，重复请求不报错也不多插
INSERT INTO orders (user_id, amount, idem_key)
VALUES (101, 9900, 'req-20260301-0001')
ON CONFLICT(idem_key) DO NOTHING;   -- 第一次 getRowsModified() = 1

INSERT INTO orders (user_id, amount, idem_key)
VALUES (101, 9900, 'req-20260301-0001')
ON CONFLICT(idem_key) DO NOTHING;   -- 第二次 getRowsModified() = 0，视为成功

-- ⑤ 验证：总额守恒、库存不为负、订单只有一行
SELECT (SELECT SUM(balance) FROM accounts) AS total_balance;  -- 1000
SELECT qty FROM stock WHERE sku = 'T-100';                    -- 0
SELECT COUNT(*) FROM orders;                                  -- 1
SELECT id, name, balance FROM accounts ORDER BY id;           -- 1 alice 500 / 2 bob 500

-- ⑥ 死锁只在有行锁的数据库里能复现（SQLite 没有）：
--   MySQL：会话 A BEGIN; UPDATE ... WHERE id=1;  会话 B BEGIN; UPDATE ... WHERE id=2;
--          然后 A 去更新 id=2、B 去更新 id=1 → ERROR 1213 (40001): Deadlock found
--   PG：  ERROR: deadlock detected (SQLSTATE 40P01)
--   排查：MySQL 看 SHOW ENGINE INNODB STATUS 的 LATEST DETECTED DEADLOCK；PG 看日志。

-- ⑦ 同一段逻辑在三家的隔离行为：
--   MySQL InnoDB 默认 REPEATABLE READ：快照读 + next-key lock，当前读会加间隙锁；
--   PostgreSQL 默认 READ COMMITTED：SERIALIZABLE 下冲突报 40001，业务必须重试；
--   SQLite 默认 SERIALIZABLE：文件锁 + WAL，写全局串行，冲突表现为 SQLITE_BUSY。
```

## 四、三个常见误区

### 误区一：用了事务就不会超卖

现象：把两条 SQL 包进 `BEGIN ... COMMIT`，以为万事大吉。事务只保证「要么全做要么全不做」，不保证「读到的值在写回时还没变」。两个事务都读到 100，各自写 99，事务都成功提交，丢失更新照样发生。正确做法是把不变量写进 `WHERE` 做条件更新、用 `SELECT ... FOR UPDATE` 锁行，或者把隔离级别提到能检测冲突的级别并处理重试。

### 误区二：隔离级别越高越好

现象：不管什么业务都上 SERIALIZABLE，结果冲突率飙升、大量 40001 或死锁、吞吐掉一半。隔离级别是正确性与并发度之间的旋钮，不是越高越安全。很多写路径用 READ COMMITTED 加条件更新加唯一约束就够了；只有「跨多行、跨多表读后再写」且无法用条件更新表达时，才需要更高级别或显式锁。选级别的依据是你能容忍哪种异常，而不是哪个听起来最强。

### 误区三：加了唯一约束就等于幂等

现象：给订单号加了唯一索引，但代码里没捕获冲突，重试时直接返回 500；或者幂等键选错（用自增 id 当幂等键，每次重试都是新 id），约束根本没起作用。唯一约束只是防重复的机制，幂等还需要三件事：选对幂等键（客户端生成的请求 ID 或业务单号）、把冲突当成成功返回、保证「写订单」和「写幂等记录」在同一个事务里。

## 五、边界与代价

SQLite 的事务是单写者的：同一时刻只有一个连接能写，WAL 模式下读不阻塞写、写不阻塞读，但两个写仍然排队。它适合单机应用、桌面端、测试环境；高并发写入的服务应该换 MySQL 或 PG，或者用队列把写串行化。`busy_timeout` 调大能减少 `SQLITE_BUSY`，但把等待时间转嫁给了请求延迟。

长事务的代价是隐形的：MVCC 数据库要保留旧版本供快照读，事务越长旧版本越多（PG 的表膨胀、MySQL 的 history list），回滚也越慢；锁持有时间越长，死锁概率越高。所以事务要短，且事务里只放数据库操作。

`SELECT ... FOR UPDATE` 是悲观锁，能保证「读到就能改」，代价是锁住行、可能死锁、并发度下降。乐观方案（版本号或条件更新）冲突时失败重试，适合冲突少的场景；冲突密集时重试成本会超过锁的成本。

反例：更新一条配置记录 `UPDATE config SET value = ? WHERE key = ?`，单条语句本身就是原子的，再包一层事务、再加重试框架，纯属增加复杂度。另一个反例：为了「绝对不超卖」把整个下单链路放进一个跨服务的大事务，锁住库存行直到支付回调，结果连接池被占满、其他订单全部排队；正确做法是短事务扣减加超时回补。

## 六、动手任务

在 `code` 的基础上实现 `transfer(fromId, toId, amount)`，要求 15 分钟内完成并验证：

1. 余额不足时返回 `false`，且两个账户余额都不变（用前后 `SELECT` 对比验证）。
2. 中途抛异常（比如手动在第二条 `UPDATE` 前抛错）时，第一条扣款必须回滚。
3. 连续调用两次相同 `idem_key` 的创建订单，订单表只多一行，第二次 `getRowsModified()` 为 0。

预期输出：转账 100 后两个账户总额仍是 1000；余额不足的转账返回 false 且总额不变；重复幂等键只插入 1 行。验证技巧：在 `COMMIT` 前故意改成 `ROLLBACK`，看数据是否回到初始值，确认事务边界画对了。

## 七、一句话总结

- 事务保证原子与持久，不保证并发下的读改写安全，不变量要写进 `WHERE` 或锁里。
- 隔离级别是正确性与并发度的取舍，按能容忍哪种异常来选，不是越高越好。
- MVCC 让读不加锁，但快照读与当前读是两条路径，混用时要清楚自己看到的是哪个版本。
- 死锁靠固定加锁顺序、短事务和重试解决，排查看数据库的死锁日志。
- 幂等等于选对幂等键加唯一约束加把冲突当成功，三者缺一不可。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/sql)
- 🧭 章节导航：[← 上一篇：07 · 经典业务查询：分页、去重、留存](/blog/posts/sql-roadmap-07-business-queries/) ｜ [路线目录](/blog/sql-roadmap/) ｜ [下一篇：09 · Schema 设计与迁移 →](/blog/posts/sql-roadmap-09-schema-and-migration/)
