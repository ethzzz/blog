---
title: "10 · 慢查询治理：从执行计划到改写"
published: 2026-12-12T14:00:00+08:00
description: "周二上午，运营后台的「渠道日报」开始转圈。这条 SQL 上线三个月没改过："
tags: ["SQL", "精通", "学习路线"]
category: "SQL学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[SQL 与数据库实战](/blog/sql-roadmap/) · 阶段 4（精通）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/sql)。

## 一、先看一个会出事的场景

周二上午，运营后台的「渠道日报」开始转圈。这条 SQL 上线三个月没改过：

```sql
SELECT channel, COUNT(*) AS n, SUM(amount) AS gmv
FROM orders
WHERE date(created_at) = '2026-02-10'
GROUP BY channel;
```

慢日志里躺着它的画像：`Query_time: 7.914  Rows_examined: 4812330  Rows_sent: 5`。读了四百八十万行，最后只输出五行。而 `created_at` 上明明有索引。第一个反直觉的地方就在这里：**索引存在，不等于索引被用上**。

第二个现场更隐蔽。订单列表接口的 `EXPLAIN` 显示 `type: ref`、`key: idx_status_created`，看起来无懈可击，但 p99 随着页码线性上升：第 1 页 12ms，第 300 页 2.3 秒。原因不在索引，而在 `LIMIT 20 OFFSET 5980`——`OFFSET` 不是「跳到第 5981 行」，而是「先按顺序取出 6000 行，再扔掉前 5980 行」。

第三个现场是计划里的 `Using temporary; Using filesort`。分组或排序没有可用的顺序时，数据库只能把候选行全部塞进临时表再排；`tmp_table_size` 一超就落到磁盘，于是一条「只返回 5 行」的查询在临时目录里写了几百 MB。

三个现场的共同点：问题都不在语法，而在**实际读了多少行**。慢查询治理的全部工作，就是把这个数字降下来，并且证明降下来之后结果没变。

## 二、原理：优化器怎么选路，计划怎么读

一条 SQL 进入数据库后大致走四步：解析成语法树 → 逻辑等价改写（谓词下推、外连接消除、常量折叠）→ 枚举访问路径并估算成本 → 选成本最低的执行。成本由「预计读多少页、处理多少行」构成，而这些估算来自**统计信息**：表的行数、列的 distinct 值个数、索引基数，有时还有直方图。

这解释了两件事。第一，优化器不笨，它只是按你给的统计信息做算术；大批量导入后没跑 `ANALYZE`，它以为表里只有 1000 行，就会选一个在 500 万行时灾难性的计划。第二，所谓「优化器误判」，九成是「统计信息与真实分布不符」，而不是 SQL 写得怪。

索引能被用上的前提只有一个：**比较的一侧是裸露的列**。B+ 树按列值排好序，只有拿到一个区间才能二分定位。`date(created_at) = '2026-02-10'` 把列包在函数里，数据库必须先对每一行求值才能比较，索引顺序完全帮不上忙。同理的还有：隐式类型转换（`varchar` 列和数字比较，MySQL 会把列转成数字）、前导通配符 `LIKE '%abc'`、以及在索引列上做运算 `amount + 100 > 500`。

读计划只需认三个信号。**访问路径**：`SCAN` / `Seq Scan` 是全表扫，`SEARCH ... USING INDEX` / `Index Range Scan` 是索引区间定位，`USING COVERING INDEX` / `Index Only Scan` 表示查询要的列都在索引里、不用回表。**估算行数**：`rows` 是估算不是实测，多列条件之间还假设相互独立。**临时结构**：`USE TEMP B-TREE FOR ORDER BY` / `Using filesort`、`Using temporary` 说明排序或分组没有可用顺序——但注意，它们是否昂贵取决于行数，给 20 行排序完全不值得优化。

深分页的成本是线性的：读 `offset + limit` 行、丢弃 `offset` 行。所以页码越深越慢，而且翻页期间数据一变，重复和漏行都会出现。治理的顺序永远是：先测量（谁慢、慢在哪个指纹），再读计划，再改写（让条件可索引、少回表、预聚合、延迟关联），最后回归（结果一致、扫描行数下降、p95 下降）。

## 三、代码逐行

示例代码见下方 `code`，它在 SQLite 里造了 5000 行订单，把上面三种病各复现一遍。先看这一对语句的差别，后面所有改写都是同一个思路：

```sql
-- 病根：列被函数包住，索引没有可定位的区间
SELECT COUNT(*) FROM orders WHERE date(created_at) = '2026-02-10';

-- 改写：半开区间，等价且可索引
SELECT COUNT(*) FROM orders
WHERE created_at >= '2026-02-10 00:00:00'
  AND created_at <  '2026-02-11 00:00:00';
```

关键行逐条说：

**① 递归 CTE 造数据**：`WITH RECURSIVE seq(n)` 生成 1 到 5000，再用 `datetime('2026-01-01 00:00:00', '+' || (n % 100) || ' days', ...)` 把订单摊到 100 天里。为什么只用 5000 行？因为**计划形状与数据量无关**——`SCAN` 在 5000 行和 500 万行时都是 `SCAN`，差别只在耗时。本地用 5000 行验证「计划对不对」，线上用真实量级验证「够不够快」，这是两件不同的事。

**② `CREATE INDEX idx_orders_created ON orders(created_at)`**：这个索引只服务「按时间范围过滤」这一类查询。另一个 `idx_orders_channel_created(channel, created_at)` 服务「按渠道翻页」——两个索引不是重复，是两条不同的访问路径。判断索引该不该建，标准是「有没有查询以它为最优路径」，不是「这个列有没有出现过」。

**③ `ANALYZE`**：把行数、每个渠道约 1000 行、每个时间点约 1 行写进 `sqlite_stat1`。没有这一步，SQLite 只能按默认假设估算，遇到 `channel = ?` 这种条件可能选错路。MySQL 里对应 `ANALYZE TABLE`，PostgreSQL 里是 autovacuum 的 ANALYZE 或手工 `ANALYZE orders`。

**④ `WHERE date(created_at) = '2026-02-10'`**：这是病根。计划是 `SCAN orders`，5000 行全部读一遍、逐行求 `date()`。慢日志里的 `Rows_examined` 会诚实地告诉你这个数字。

**⑤ 改写后的半开区间**：`created_at >= '2026-02-10 00:00:00' AND created_at < '2026-02-11 00:00:00'`。为什么不用 `BETWEEN`：`BETWEEN` 是闭区间，右端点写成 `'2026-02-10 23:59:59'` 会漏掉 23:59:59.5 这种带毫秒的行，写成 `'2026-02-11'` 又会把第二天零点整算进来。半开区间对任何精度都安全，也是跨分片查询唯一不会漏边的写法。改写后计划变成 `SEARCH orders USING INDEX idx_orders_created (created_at>? AND created_at<?)`，结果仍是 50 单、GMV 29600 分。

**⑥ 深分页的直接写法**：`WHERE channel = 'ch-2' ORDER BY created_at DESC LIMIT 20 OFFSET 900`。计划显示 `SEARCH ... (channel=?)`，只用了索引第一列做等值，排序靠反向扫索引（没有临时表），但要回表 920 次。

**⑦ 延迟关联**：内层 `SELECT id FROM orders WHERE channel = 'ch-2' ORDER BY created_at DESC LIMIT 20 OFFSET 900` 只取 id，计划是 `USING COVERING INDEX`——扫 920 个索引项，一次表都不回；外层 `JOIN orders AS o ON o.id = page.id` 走 `INTEGER PRIMARY KEY`，只回表 20 次。回表次数从 920 降到 20，这就是延迟关联的全部收益。

```sql
-- 内层只取 id：覆盖索引，扫描 920 个索引项但不回表
SELECT id FROM orders
WHERE channel = 'ch-2'
ORDER BY created_at DESC
LIMIT 20 OFFSET 900;
```

**⑧ 外层那句 `ORDER BY o.created_at DESC` 带来了 `USE TEMP B-TREE FOR ORDER BY`**：只对 20 行排序，成本可以忽略。看到临时 B 树先别慌，先问「参与排序的是多少行」。

**⑨ 预聚合表**：`daily_channel_stats` 用 `PRIMARY KEY (stat_date, channel) WITHOUT ROWID`，范围扫描按主键顺序读出来天然有序，连排序都省了。它把「每次报表扫 5000 行明细」变成「扫 500 行汇总」，代价是必须被定时任务回填，而且只回答「日粒度、按渠道」这一种问题。

**⑩ 回归验证**：改写前后两条 SQL 必须逐行相等。示例里用 `EXCEPT` 求差集，输出 `diff_rows = 0`；MySQL 8.0.31 之前没有 `EXCEPT`，要用 `NOT EXISTS` 或 `LEFT JOIN ... IS NULL` 改写。


## 完整示例代码

```sql
-- sql-09 慢查询治理：定位 → 读计划 → 改写 → 回归（SQLite 3.35+ / sql.js）
-- 三种病：列被函数包住、深分页回表、明细表反复聚合。
-- 下面注释里的计划文本是 SQLite 的实际输出；MySQL / PostgreSQL 的对应说法见文件末尾。

DROP TABLE IF EXISTS orders;
CREATE TABLE orders (
  id         INTEGER PRIMARY KEY,
  channel    TEXT    NOT NULL,   -- 'ch-0' ... 'ch-4'
  user_id    INTEGER NOT NULL,
  amount     INTEGER NOT NULL,   -- 单位：分
  status     TEXT    NOT NULL,   -- paid | refund
  created_at TEXT    NOT NULL    -- 'YYYY-MM-DD HH:MM:SS'，文本字典序 = 时间序
);

-- 5000 行：5 个渠道 × 100 天，每天 50 单
WITH RECURSIVE seq(n) AS (
  SELECT 1
  UNION ALL
  SELECT n + 1 FROM seq WHERE n < 5000
)
INSERT INTO orders (id, channel, user_id, amount, status, created_at)
SELECT n,
       'ch-' || ((n / 100) % 5),
       n % 300,
       100 + (n * 37) % 900,
       CASE WHEN n % 17 = 0 THEN 'refund' ELSE 'paid' END,
       datetime('2026-01-01 00:00:00',
                '+' || (n % 100) || ' days',
                '+' || ((n * 7) % 86400) || ' seconds')
FROM seq;

-- 两条索引服务两类查询：按时间过滤、按渠道翻页
CREATE INDEX idx_orders_created         ON orders(created_at);
CREATE INDEX idx_orders_channel_created ON orders(channel, created_at);

ANALYZE;   -- 写 sqlite_stat1：约 5000 行、每渠道约 1000 行、每个时间点约 1 行

-- ① 病一：对列做函数，索引失效。计划是 SCAN orders，5000 行全读。
EXPLAIN QUERY PLAN
SELECT COUNT(*) AS n, SUM(amount) AS gmv
FROM orders
WHERE date(created_at) = '2026-02-10';

-- ② 改写：把「对列做函数」变成「对常量做运算」，半开区间可以用索引。
--    结果必须与 ① 完全一致：2 月 10 日共 50 单，GMV 29600 分。
EXPLAIN QUERY PLAN
SELECT COUNT(*) AS n, SUM(amount) AS gmv
FROM orders
WHERE created_at >= '2026-02-10 00:00:00'
  AND created_at <  '2026-02-11 00:00:00';
-- SEARCH orders USING INDEX idx_orders_created (created_at>? AND created_at<?)

-- 改写后的结果：50 单、GMV 29600 分，与 ① 一致
SELECT COUNT(*) AS n, SUM(amount) AS gmv
FROM orders
WHERE created_at >= '2026-02-10 00:00:00'
  AND created_at <  '2026-02-11 00:00:00';
-- 50 | 29600

-- ③ 回归验证：两个结果集的差集必须是 0 行（MySQL 8.0.31 起也支持 EXCEPT）
SELECT COUNT(*) AS diff_rows FROM (
  SELECT COUNT(*) AS n, SUM(amount) AS gmv FROM orders
   WHERE date(created_at) = '2026-02-10'
  EXCEPT
  SELECT COUNT(*) AS n, SUM(amount) AS gmv FROM orders
   WHERE created_at >= '2026-02-10 00:00:00' AND created_at < '2026-02-11 00:00:00'
);
-- diff_rows = 0

-- ④ 病二：深分页。计划走了索引，但要回表 920 次、再丢掉 900 行。
EXPLAIN QUERY PLAN
SELECT id, user_id, amount FROM orders
WHERE channel = 'ch-2'
ORDER BY created_at DESC
LIMIT 20 OFFSET 900;
-- SEARCH orders USING INDEX idx_orders_channel_created (channel=?)

-- ⑤ 改写：延迟关联。内层只取 id（覆盖索引，不回表），外层按主键回表 20 次。
EXPLAIN QUERY PLAN
SELECT o.id, o.user_id, o.amount
FROM (SELECT id FROM orders
      WHERE channel = 'ch-2'
      ORDER BY created_at DESC
      LIMIT 20 OFFSET 900) AS page
JOIN orders AS o ON o.id = page.id
ORDER BY o.created_at DESC;
-- SEARCH orders USING COVERING INDEX idx_orders_channel_created (channel=?)
-- SEARCH o USING INTEGER PRIMARY KEY (rowid=?)
-- USE TEMP B-TREE FOR ORDER BY      ← 只对 20 行排序，可以忽略

-- ⑥ 病三：报表每次都扫明细再聚合，扫 5000 行换 5 行结果。
SELECT COUNT(*) AS rows_scanned FROM orders;   -- 5000

-- ⑦ 改写：预聚合。日 × 渠道一行，报表只扫 500 行，且主键顺序即时间序。
DROP TABLE IF EXISTS daily_channel_stats;
CREATE TABLE daily_channel_stats (
  stat_date TEXT    NOT NULL,
  channel   TEXT    NOT NULL,
  orders    INTEGER NOT NULL,
  gmv       INTEGER NOT NULL,
  PRIMARY KEY (stat_date, channel)
) WITHOUT ROWID;

INSERT INTO daily_channel_stats (stat_date, channel, orders, gmv)
SELECT substr(created_at, 1, 10), channel, COUNT(*), SUM(amount)
FROM orders
GROUP BY 1, 2;

EXPLAIN QUERY PLAN
SELECT stat_date, SUM(gmv) AS gmv
FROM daily_channel_stats
WHERE stat_date >= '2026-02-01' AND stat_date < '2026-03-01'
GROUP BY stat_date
ORDER BY stat_date
LIMIT 3;
-- SEARCH daily_channel_stats USING PRIMARY KEY (stat_date>? AND stat_date<?)

-- ⑧ 统计信息：优化器的估算就来自这张表，它过期了计划就会歪。
SELECT tbl, idx, stat FROM sqlite_stat1 WHERE tbl = 'orders';
-- orders | idx_orders_created | 5000 1
-- orders | idx_orders_channel_created | 5000 1000 1

-- ── MySQL / PostgreSQL 对照 ───────────────────────────────
-- 定位：MySQL 开 slow_query_log（long_query_time 与 log_queries_not_using_indexes），
--       汇总看 performance_schema.events_statements_summary_by_digest 或 sys.statement_analysis；
--       PostgreSQL 装 pg_stat_statements 扩展，按 total_exec_time 排序，
--       正在跑的语句看 pg_stat_activity。
-- 计划：MySQL 用 EXPLAIN / EXPLAIN ANALYZE（8.0.18+），重点看 type、key、rows、filtered、Extra；
--       PostgreSQL 用 EXPLAIN (ANALYZE, BUFFERS)，看 Seq Scan / Index Scan / Index Only Scan、
--       actual rows 与 Buffers。
-- 病一在 MySQL 的等价物：WHERE DATE(created_at) = '2026-02-10'，
--       以及 WHERE phone = 13800000000（varchar 列与数字比较，隐式转换让索引失效）。
-- 病二：MySQL 也靠覆盖索引（Extra 里的 Using index）减少回表，
--       但 OFFSET 成本依旧线性，生产上应改游标分页（见 sql-10）。
-- 统计信息：MySQL ANALYZE TABLE orders；PostgreSQL ANALYZE orders / autovacuum。
```

## 四、三个常见误区

### 误区一：慢就加索引

现象：`EXPLAIN` 里 `key` 有值，查询还是慢；或者加完索引，写入变慢了、查询没变快。

为什么错：索引「存在」和「被用于定位」是两件事。列被函数包住、发生隐式类型转换、复合索引跳过了最左列、`LIKE '%x'`——这四种情况下索引都在，但只能被全扫。另一种情况是选择性太低：`status` 只有两个值，走索引要扫一半的表，优化器宁愿全表扫。

正确做法：先看计划的访问路径是不是区间定位（`SEARCH` / `range`），不是就先改条件形状；再看选择性（distinct 值个数除以总行数），低于百分之一才值得单独建索引；最后才谈加索引，并且写清它服务哪条 SQL。

### 误区二：把 `EXPLAIN` 的 `rows` 当成真实行数

现象：计划说扫 100 行，慢日志里 `Rows_examined` 是 200 万。

为什么错：`rows` 是优化器基于统计信息的**估算**，多列条件之间还默认相互独立（`city='上海' AND age=30` 会被当成两个独立概率相乘），实际数据往往强相关，估算能差几个数量级。统计信息过期时更离谱。

正确做法：用 `EXPLAIN ANALYZE`（MySQL 8.0.18 起支持，PostgreSQL 一直有）看 `actual rows`；或者直接用慢日志的 `Rows_examined` 做前后对比；大批量导入后补一次 `ANALYZE`。

### 误区三：优化只测一次就宣布完成

现象：本地 0.01 秒，上线还是 6 秒；或者速度回来了，数字却对不上。

为什么错：本地数据量小、缓存全热、没有并发；改写的语义可能有细微差别（边界日期、NULL、去重口径）；只测一次也看不出 p95 和长尾。

正确做法：三件事一起做——结果 diff（旧 SQL 与新 SQL 全量比对，差异必须为 0）、用接近生产的数据量测 p95 而不只看平均值、把这条 SQL 的指纹加进慢查询看板观察一周。

## 五、边界与代价

预聚合不是免费的：它牺牲实时性（T+1 或分钟级）、需要回填历史、口径一变就要重算整张表。实时看板、临时探索型查询都不适合预聚合。

延迟关联只在「排序键有索引、且过滤后仍要翻很多页」时有收益。如果每次都是前几页，多一次 JOIN 反而更慢；如果过滤条件几乎不筛掉数据（返回一半行），省下的回表也有限。

把一条大查询拆成几条小查询也是常见改写，但它把一次往返变成多次：网络开销、连接占用、以及「两条查询之间数据已经变了」的快照问题都要自己处理。拆之前先问：数据库能不能在一次查询里做完？多数时候答案是能，只是索引没设计对。

索引的代价是写放大：每次 INSERT、UPDATE、DELETE 都要维护相关索引的 B+ 树，还要占磁盘和 buffer pool。索引越多，优化器可选路径越多，选错计划的概率也越高。

统计信息本身也有成本：大表全量 `ANALYZE` 是 IO 密集操作，放在业务高峰会拖慢查询。MySQL 8 的直方图需要手工维护，过期了照样误导优化器。

一个明确的反例：一张每天凌晨跑一次的离线报表，慢 30 秒完全可以接受。为了它加三个索引，让白天的下单写入多维护三棵 B+ 树，是负收益。正确做法是把它挪到只读副本、改成异步导出，或者干脆归档旧数据。

## 六、动手任务

打开 `code` 里的示例，在 sql.js 或任意 SQLite 客户端里依次做四件事，把结果贴出来：

1. 对 `WHERE date(created_at) = '2026-02-10'` 跑 `EXPLAIN QUERY PLAN`，确认输出是 `SCAN orders`。
2. 改写成半开区间，确认计划变成 `SEARCH orders USING INDEX idx_orders_created (created_at>? AND created_at<?)`，且 `COUNT(*)` 与 `SUM(amount)` 与改写前完全相同（示例中是 50 与 29600）。
3. 用一条 SQL 证明两个结果集没有差异：

```sql
SELECT COUNT(*) FROM (
  SELECT channel, COUNT(*) AS n, SUM(amount) AS gmv FROM orders
   WHERE date(created_at) = '2026-02-10' GROUP BY channel
  EXCEPT
  SELECT channel, COUNT(*) AS n, SUM(amount) AS gmv FROM orders
   WHERE created_at >= '2026-02-10 00:00:00' AND created_at < '2026-02-11 00:00:00'
   GROUP BY channel
);
-- 0
```

4. 为 `WHERE status = 'paid' ORDER BY amount DESC LIMIT 5` 设计一个索引，让计划从 `SCAN + USE TEMP B-TREE FOR ORDER BY` 变成 `SEARCH ... USING INDEX`，写出索引定义与前后两份计划。

验收标准：第 3 步输出 0；第 4 步的计划里不再出现 `TEMP B-TREE`（索引形如 `(status, amount)`）。

## 七、一句话总结

- 慢查询先看「读了多少行」，再看「花了多少时间」。
- 索引能不能用，取决于比较的一侧是不是裸露的列。
- 排序或分组没有可用顺序时，临时表和 filesort 就会出现，代价与行数成正比。
- `OFFSET` 的成本是线性的，深分页要换定位方式而不是调大缓存。
- 优化的最后一步永远是回归：结果一致、扫描行数下降、p95 下降。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/sql)
- 🧭 章节导航：[← 上一篇：09 · Schema 设计与迁移](/blog/posts/sql-roadmap-09-schema-and-migration/) ｜ [路线目录](/blog/sql-roadmap/) ｜ [下一篇：11 · 大数据量：游标分页、覆盖索引与分表 →](/blog/posts/sql-roadmap-11-large-scale-pagination/)
