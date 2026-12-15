---
title: "07 · 经典业务查询：分页、去重、留存"
published: 2026-12-12T12:30:00+08:00
description: "运营后台的订单列表，第 1 页秒开，翻到第 500 页要等 6 秒；更糟的是，同一批数据在两次翻页之间既出现了重复行，又漏掉了几行。排查发现 SQL 是 SELECT * FROM orders ORDER BY created_…"
tags: ["SQL", "实战", "学习路线"]
category: "SQL学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[SQL 与数据库实战](/blog/sql-roadmap/) · 阶段 3（实战）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/sql)。

## 一、先看一个会出事的场景

运营后台的订单列表，第 1 页秒开，翻到第 500 页要等 6 秒；更糟的是，同一批数据在两次翻页之间既出现了重复行，又漏掉了几行。排查发现 SQL 是 `SELECT * FROM orders ORDER BY created_at DESC LIMIT 20 OFFSET 9980`：`created_at` 只精确到秒，同一秒里有几十条订单，数据库没有义务在两次查询里用同样的顺序返回它们。与此同时，渠道报表里 `COUNT(*)` 是 1350、`COUNT(DISTINCT user_id)` 是 1200，两个人都说自己算的是下单用户数，谁也说服不了谁。留存看板更离谱：产品要「次日留存」，开发写成了「第二天登录过的人除以第二天活跃的人」，分母一换，数字从 41% 变成 68%，会议开了两小时才发现口径不同。

这三个现象的共同点是：SQL 写出来能跑、结果也像对的，但它对顺序、去重和口径做了三个隐含假设，而这三个假设数据库一个都不保证。这一节把这三件事拆开讲清楚：分页为什么慢、去重到底去了什么、留存的分母是谁。

## 二、原理：它到底怎么运作

先说分页。SQL 的逻辑执行顺序是 FROM → WHERE → GROUP BY → HAVING → SELECT → ORDER BY → LIMIT/OFFSET。`LIMIT` 排在最后，意味着数据库必须先把前面所有步骤的结果生成出来并排好序，然后丢掉前 offset 行。所以 `OFFSET 9980` 不是「跳过 9980 行」，而是「算出 10000 行、扔掉前 9980 行」，成本随页码线性增长。更麻烦的是排序本身：如果 `ORDER BY` 的列有重复值，标准没有规定重复值之间谁先谁后，执行计划一变（走了索引、换了排序算法、并行度不同）顺序就可能变，于是第 1 页的最后一行可能在第二页再出现一次，也可能有一行永远不出现。

游标分页（keyset pagination）换了个思路：不按「第几行」定位，而按「上一页最后一行的排序键」定位。`WHERE (created_at, id) < (上一页最后的 created_at, 上一页最后的 id)` 配合 `ORDER BY created_at DESC, id DESC`，数据库可以直接在 `(created_at, id)` 索引上做一次范围扫描，从断点往后读 20 行就停，成本与页码无关。代价是不能跳到第 500 页，只能一页页往前或往后，而且排序键必须唯一且稳定，所以要把 `id` 加进排序做 tiebreaker。

再说去重。`DISTINCT` 的语义是「对 SELECT 出来的整行做集合去重」：`SELECT DISTINCT user_id, amount` 去的是 (user_id, amount) 完全相同的行，不是「每个 user_id 留一行」。想「每个用户保留最新一条订单」必须显式定义「最新」：用 `ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY created_at DESC, id DESC)` 打序号再取 `rn = 1`，或者用相关子查询、`EXISTS`。`GROUP BY user_id` 也能做到每组一行，但非聚合列取哪一行是任意的（SQLite 和 MySQL 会取扫到的某一行，PG 直接报错），不要依赖这个行为。

还有两种写法各自适合不同场景。`EXISTS` 是半连接语义：子查询只要命中一行就保留外层行，适合「判断有没有」而不需要子查询列的场景，比如查有下单记录的用户。`GROUP BY` 加 `MIN` 或 `MAX` 适合「每组取一个极值」，但它取不到极值所在行的其他列，想要金额最大那笔的订单号，就得回连一次或者改用窗口函数。选写法的判据很简单：你要的是整行还是一个聚合值，要整行用窗口函数，要聚合值用 `GROUP BY`，只判断存在性用 `EXISTS`。

最后说留存。留存是一个口径问题，不是一个 SQL 技巧问题。最常见的定义：某日新增用户中，在第 N 个自然日仍有任意行为的人数占比。分母是「当日新增」，不是「当日活跃」；分子是「第 N 日有行为」，不是「第 N 日登录」；「日」要按业务时区切，而不是按 UTC 或数据库服务器时区。SQL 的骨架是：先算出每个用户的首日（cohort），再把它和用户的行为日期做连接，用日期差分组计数。日期差在 SQLite 里用 `julianday(d2) - julianday(d1)` 再取整，因为浮点误差可能算出 0.999999，直接 `CAST` 会截断成 0。

## 三、代码逐行

完整脚本在 `code` 里，可以直接丢进 sql.js 跑。逐行说清关键部分：

1. `CREATE INDEX idx_events_created ON events(created_at, id)`：分页和排序都吃这个复合索引。列顺序不能反：`(created_at, id)` 能支持「先按时间、时间相同按 id」，`(id, created_at)` 只能支持按 id 查。少了 `id` 这一列，同一秒内的断点就无法唯一定位。
2. `WHERE created_at < ? OR (created_at = ? AND id < ?)`：这就是行值比较 `(created_at, id) < (?, ?)` 展开后的写法。SQLite 3.15+、MySQL、PG 都支持行值，但显式写成 OR 更容易被所有人看懂，也更容易让优化器识别成索引范围。注意方向：倒序分页用 `<`，正序用 `>`。
3. `ORDER BY created_at DESC, id DESC`：`id DESC` 是 tiebreaker，不是装饰。去掉它，同一秒内的多条记录顺序不确定，翻页会重复或漏行。这也是「查询结果可复现」的最低要求：任何要分页、要对比快照、要导出对账的查询，排序键必须是全序。
4. `ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY created_at DESC, id DESC)`：窗口函数在分组内排序打号，不折叠行。`PARTITION BY` 决定「每组」是谁，`ORDER BY` 决定「最新」怎么定义。这里同样需要 `id` 做 tiebreaker，否则同一秒的两条订单谁排第一是随机的。
5. `WHERE rn = 1`：窗口函数不能直接写在 `WHERE` 里（逻辑上它在 SELECT 阶段才算出来），所以要先包一层 CTE 再过滤。这不是代码风格问题，是执行顺序决定的。
6. `MIN(date(created_at))`：`date()` 把时间戳截到天，`MIN` 取首日。注意 `date()` 默认按 UTC 解释，如果业务在东八区，应该写 `date(created_at, '+8 hours')`，否则每天 0 点到 8 点的行为会被算到前一天。
7. `CAST(ROUND(julianday(a.d) - julianday(c.d0)) AS INTEGER)`：先 `ROUND` 再 `CAST`。`julianday` 返回浮点天数，两个日期相减理论上是整数，但浮点表示可能给出 0.999999999，`CAST` 是截断而不是四舍五入，会把第 1 天算成第 0 天。
8. `COUNT(DISTINCT a.user_id)`：留存分子要去重，因为一个用户一天可能有多条行为。用 `COUNT(*)` 会把「行为数」当成「人数」，这是留存报表最常见的虚高来源。


## 完整示例代码

```sql
-- sql-07 完整示例：分页 / 去重 / 留存（sql.js，SQLite 3.35+）
-- 用法：db.run(SQL) 建表灌数据，再逐条 db.exec(...) 看结果

DROP TABLE IF EXISTS events;
CREATE TABLE events (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL,
  kind       TEXT    NOT NULL,   -- signup | login | order
  amount     INTEGER NOT NULL DEFAULT 0,
  created_at TEXT    NOT NULL    -- 'YYYY-MM-DD HH:MM:SS'，UTC
);
CREATE INDEX idx_events_created ON events(created_at, id);
CREATE INDEX idx_events_user    ON events(user_id, created_at);

INSERT INTO events (id, user_id, kind, amount, created_at) VALUES
  ( 1, 101, 'signup',   0, '2026-03-01 09:00:00'),
  ( 2, 102, 'signup',   0, '2026-03-01 09:00:00'),
  ( 3, 103, 'signup',   0, '2026-03-01 09:00:00'),
  ( 4, 101, 'order',  120, '2026-03-01 10:00:00'),
  ( 5, 102, 'order',   80, '2026-03-01 10:00:00'),
  ( 6, 101, 'login',    0, '2026-03-02 08:00:00'),
  ( 7, 103, 'login',    0, '2026-03-02 09:00:00'),
  ( 8, 101, 'order',  200, '2026-03-03 11:00:00'),
  ( 9, 101, 'order',  200, '2026-03-03 11:00:00'), -- 与 id=8 同秒，用于观察并列
  (10, 102, 'login',    0, '2026-03-03 12:00:00'),
  (11, 103, 'order',   50, '2026-03-04 13:00:00');

-- ① 并列值：只按 created_at 排序不足以定义全序
SELECT created_at, COUNT(*) AS n
FROM events GROUP BY created_at HAVING COUNT(*) > 1;

-- ② 稳定分页：排序键补上唯一列 id
-- 第一页（取 3 条）
SELECT id, user_id, created_at FROM events
ORDER BY created_at DESC, id DESC
LIMIT 3;
-- -> (11, 2026-03-04 13:00), (10, 2026-03-03 12:00), (9, 2026-03-03 11:00)

-- 第二页：以上一页最后一行的 (created_at, id) 为断点
-- 上一页最后一行是 ('2026-03-03 11:00:00', 9)
SELECT id, user_id, created_at FROM events
WHERE created_at < '2026-03-03 11:00:00'
   OR (created_at = '2026-03-03 11:00:00' AND id < 9)
ORDER BY created_at DESC, id DESC
LIMIT 3;
-- -> (8, 2026-03-03 11:00), (7, 2026-03-02 09:00), (6, 2026-03-02 08:00)
-- 注意 id=8 与 id=9 同秒，靠 id 才能不重不漏

-- ③ 去重取「每个用户金额最大的一笔」，金额并列取 id 大的
WITH ranked AS (
  SELECT id, user_id, amount, created_at,
         ROW_NUMBER() OVER (
           PARTITION BY user_id
           ORDER BY amount DESC, id DESC
         ) AS rn
  FROM events
  WHERE kind = 'order'
)
SELECT user_id, id, amount FROM ranked WHERE rn = 1 ORDER BY user_id;
-- -> (101, 9, 200) (102, 5, 80) (103, 11, 50)

-- ④ 日活：按自然日去重用户
SELECT date(created_at) AS d, COUNT(DISTINCT user_id) AS dau
FROM events GROUP BY d ORDER BY d;
-- -> 2026-03-01:3  2026-03-02:2  2026-03-03:2  2026-03-04:1

-- ⑤ 留存明细：分母是「当日新增」，分子是「第 N 日有任意行为」
WITH cohort AS (
  SELECT user_id, MIN(date(created_at)) AS d0
  FROM events WHERE kind = 'signup' GROUP BY user_id
),
activity AS (
  SELECT DISTINCT user_id, date(created_at) AS d FROM events
)
SELECT c.d0 AS cohort,
       CAST(ROUND(julianday(a.d) - julianday(c.d0)) AS INTEGER) AS day_n,
       COUNT(DISTINCT a.user_id) AS users
FROM cohort c
JOIN activity a ON a.user_id = c.user_id AND a.d >= c.d0
GROUP BY cohort, day_n
ORDER BY cohort, day_n;
-- -> 2026-03-01: day0=3 day1=2 day2=2 day3=1

-- ⑥ 次日留存率：只为 2026-03-01 这批 cohort 计算
WITH cohort AS (
  SELECT user_id, MIN(date(created_at)) AS d0
  FROM events WHERE kind = 'signup' GROUP BY user_id
),
activity AS (
  SELECT DISTINCT user_id, date(created_at) AS d FROM events
)
SELECT ROUND(
         100.0 * COUNT(DISTINCT CASE WHEN a.d = date(c.d0, '+1 day')
                                     THEN a.user_id END)
         / COUNT(DISTINCT c.user_id), 2) AS d1_retention_pct
FROM cohort c
LEFT JOIN activity a ON a.user_id = c.user_id
WHERE c.d0 = '2026-03-01';
-- -> 66.67
```

## 四、三个常见误区

### 误区一：`LIMIT 20 OFFSET 9980` 只读 20 行

现象：以为页码大只是「跳过」，慢是因为网络。实际上数据库要生成并排序 offset 加 limit 行，offset 越大越慢，排序还可能落临时文件。正确做法：能接受「只能上一页、下一页」就用游标分页；必须跳页且数据量不大（比如后台管理总共几千行）才用 OFFSET，并且尽量用覆盖索引减少回表。

### 误区二：`DISTINCT` 能「每个用户留一条」

现象：写 `SELECT DISTINCT user_id, amount FROM orders` 想拿每个用户一条订单，结果同一个 user_id 出现多次，因为 amount 不同。`DISTINCT` 去的是整行重复，不是分组。正确做法：明确「留哪一条」的规则，用 `ROW_NUMBER()` 或 `GROUP BY` 加聚合函数（`MAX(created_at)`、`SUM(amount)`），并把规则写进注释和指标文档。

### 误区三：留存等于第二天还登录的人除以第二天活跃的人

现象：分子分母都取了「第二天活跃」，算出来其实是「次日回访率」而不是「次日留存率」，数字天然偏高。正确做法：分母固定为 cohort（某日新增），分子为该 cohort 中第 N 日有任意行为的人；同时把「新增」的定义（注册、首单还是首次打开）、「行为」的范围（登录算不算）、时区三件事写进指标文档，SQL 和文档一起评审。

## 五、边界与代价

游标分页不是万能的：它不能跳页，产品经理要「跳到第 100 页」就做不了；排序键如果会变（按点赞数排序，点赞数实时变化），断点会漂移，导致漏行，这种场景要么用「快照 ID 列表」先固化顺序，要么交给搜索引擎。复合索引也有代价：每个索引都会让写入变慢、占空间，`(created_at, id)` 只值得给真正要分页的大表加。

`DISTINCT` 和窗口函数都要付出排序或临时空间的代价。SQLite 在内存不够时会把临时 B 树落到磁盘，MySQL 会建临时表，PG 可能走外部归并排序；对大结果集去重，先用 `WHERE` 收窄再 `GROUP BY`，往往比 `SELECT DISTINCT` 整行去重便宜。

留存查询的代价在于「全量行为表反复扫」。日活百万的表上，每次看板刷新都做自连接会拖垮库，正确做法是预聚合一张日粒度的 `daily_active(user_id, d)` 或 `daily_retention(cohort, day_n, users)`，代价是数据延迟和回溯重算的成本。

反例：一个后台列表总共 500 行、只按创建时间倒序展示，硬上 keyset 分页加游标签名，代码多了一百行，还不能跳页，这里 `LIMIT/OFFSET` 就是正确选择。另一个反例：给 `kind` 这种只有三个值的列建单列索引，选择性太低，优化器大概率不用，白付写放大。

## 六、动手任务

在 `code` 的基础上加两条查询，10 到 20 分钟：

1. 用窗口函数取「每个用户金额最大的一笔订单」，金额相同时取 `id` 大的那笔。预期输出三行：用户 101 取 id=9、金额 200，用户 102 取 id=5、金额 80，用户 103 取 id=11、金额 50。
2. 算 2026-03-01 这批新增用户的次日留存率，输出百分比保留两位小数。预期：3 个新增用户里 2 个在 3 月 2 日有行为，结果 `66.67`。

验证方法：先跑一遍记下结果，然后把 `ORDER BY` 里的 `id DESC` 删掉再跑。如果结果变了，说明你的数据里存在并列值，正好证明了 tiebreaker 的必要性。最后把第二条查询里的 `COUNT(DISTINCT a.user_id)` 换成 `COUNT(*)`，观察数字变大，理解「人数」和「行为数」的差别。

## 七、一句话总结

- 分页的复杂度来自 `OFFSET` 之前要生成并排序的行数，游标分页用「断点加索引范围扫描」把它变成常数。
- 任何要翻页、要对比、要导出的查询，排序键必须是全序，`ORDER BY created_at` 后面永远补一个唯一列。
- `DISTINCT` 去的是整行重复，「每组留一条」必须用窗口函数或聚合显式定义规则。
- 留存是口径问题：分母是 cohort，分子是第 N 日有行为的人，日期差要先 `ROUND` 再取整。
- 慢查询的解法不只有加索引，还有换分页方式、预聚合和收窄结果集。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/sql)
- 🧭 章节导航：[← 上一篇：06 · 索引与执行计划：为什么查询会慢](/blog/posts/sql-roadmap-06-indexes-and-explain/) ｜ [路线目录](/blog/sql-roadmap/) ｜ [下一篇：08 · 事务与并发：别把数据写坏 →](/blog/posts/sql-roadmap-08-transactions-and-concurrency/)
