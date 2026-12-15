---
title: "11 · 大数据量：游标分页、覆盖索引与分表"
published: 2026-12-12T14:30:00+08:00
description: "凌晨两点，导出任务把 Node 进程打挂了，日志最后一行是 FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory。代码只…"
tags: ["SQL", "精通", "学习路线"]
category: "SQL学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[SQL 与数据库实战](/blog/sql-roadmap/) · 阶段 4（精通）· 预计 50 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/sql)。

## 一、先看一个会出事的场景

凌晨两点，导出任务把 Node 进程打挂了，日志最后一行是 `FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory`。代码只有一句：`const rows = db.exec("SELECT * FROM orders")`。800 万行、每行 20 列，SQLite 先把整个结果集物化成数组，Node 再把它变成一个巨大的 JS 对象图——两边都在内存里，谁也放不下。

白天的问题更常被用户看见。订单列表翻到第 500 页，要等 2.4 秒，而且翻页的时候新订单还在进来：用户在第 2 页看到一行，翻到第 3 页又看到同一行。这不是分页写错了，是 `LIMIT 20 OFFSET 9980` 这个写法本身有两个缺陷——成本随页码线性增长，且没有稳定的定位锚点。

第三个问题出现在「要不要分表」的会上。订单表 8000 万行，加一个字段的 DDL 跑了 40 分钟，备份从 10 分钟变成 3 小时。有人提议按用户 ID 分 16 张表，另一个人提醒：运营报表是按月、按渠道统计的，跨 16 张表聚合，SQL 要重写一遍，事务也没了。

## 二、原理：先算量级，再选手段

任何方案讨论之前，先把三个数字算出来：当前行数、一年后的行数（按当前月增速复利）、单行平均宽度。行数乘行宽约等于数据量，索引通常再占两到五成，备份、DDL、从库同步的时间都和这个总量成正比。很多「必须分表」的判断，算完发现一年后也就 3000 万行、80GB，一台机器完全放得下——真正的问题是没有合适的索引和归档策略。

第二个要理解的是 B+ 树的高度。千万级行数通常是 3 到 4 层，一次主键点查要 3 到 4 次页读；范围扫描是顺着叶子节点链表读。所以「点查慢」和「范围扫慢」是两种病：前者要减少层数（更小的行、更窄的主键），后者要缩小扫描区间（更好的索引、分区裁剪）。

第三个是覆盖索引。二级索引的叶子节点存的是「索引列 + 主键」，如果查询要的列全在这里，就不必回表——计划里的 `USING COVERING INDEX`（MySQL 叫 `Using index`，PostgreSQL 叫 `Index Only Scan`）。索引项比整行窄得多，同样的 buffer pool 能装下更多索引页，这是覆盖索引往往快一个数量级的真实原因：不是「索引更快」，而是「少读了数据页」。

第四个是分页的两种语义。`OFFSET` 回答的是「第几行」，数据库只能数过去；keyset（游标）回答的是「上一页最后一行之后」，数据库可以直接定位。前者的成本随页码线性增长，后者恒定。代价是 keyset 不能跳页，只能上一页、下一页。

最后是分区与分表的分工。分区是一张逻辑表、多个物理段，优化器能做分区裁剪，跨分区查询仍是一条 SQL；分表是应用层的多张表，路由、聚合、分页、事务、全局 ID 全部要自己实现。分区有它的限制（MySQL 要求分区键出现在每个唯一键里、不支持外键），分表没有这些限制，但把「数据库问题」变成了「分布式问题」。

## 三、代码逐行

**① 索引 `(status, created_at, id)`**：三列各司其职。`status` 是最常用的等值条件，放最前才能做区间定位的起点；`created_at` 是排序键；`id` 是补上的唯一列，保证 `(created_at, id)` 构成全序。顺序不能换：如果把 `created_at` 放最前，`status = 'paid'` 就用不上定位，只能退化成过滤条件。

**② `LIMIT 20 OFFSET 900` 的计划**：`SEARCH orders USING INDEX idx_orders_status_created_id (status=?)`。计划本身看不出问题——它确实走了索引；问题在于它读了 920 个索引项、回表 920 次，然后丢掉 900 行。慢日志里的 `Rows_examined` 才会暴露这个数字。

**③ keyset 的翻页条件**：`(created_at < ? OR (created_at = ? AND id < ?))`。为什么不能只写 `created_at < ?`：上一页最后一行的时间是 `'2026-04-30 07:19:49'`，同一秒里还有 id 更小的行，只按时间会把它们全部跳过——这就是「翻页漏行」。为什么不能写 `created_at <= ?`：会把上一页最后一行自己再返回一次。加上 id 之后，条件折成索引上的连续区间，计划变成 `SEARCH ... (status=? AND created_at<?)`。

```sql
-- 漏行：同一秒里 id 更小的行被整段跳过
SELECT id FROM orders
WHERE status = 'paid' AND created_at < '2026-04-30 07:19:49'
ORDER BY created_at DESC, id DESC LIMIT 20;

-- 正确：时间相等时用 id 续接，条件成为索引上的连续区间
SELECT id FROM orders
WHERE status = 'paid'
  AND (created_at <  '2026-04-30 07:19:49'
       OR (created_at = '2026-04-30 07:19:49' AND id < 2399))
ORDER BY created_at DESC, id DESC LIMIT 20;
```

**④ 覆盖索引对比**：`SELECT id, created_at, status` 的计划是 `USING COVERING INDEX`；把 `status` 换成 `amount`（不在索引里），计划立刻变回 `USING INDEX` 加回表。差别只有一列——覆盖与否是逐条查询算的，不是给表打的一个开关。

**⑤ 分表后的 TopN**：把订单按月拆成 `orders_2026_01`、`orders_2026_02`，每个分片先各自 `ORDER BY ... LIMIT 10`，再用 `UNION ALL` 合并、外层再排一次取前十。为什么每片都要先 LIMIT：全局前十名一定落在「各分片前十名」的并集里，每片最多贡献十行；如果只在外层 LIMIT，数据库得把两片全量合并再排。示例里这个结果与单表查询逐行相等，说明拆分没有改变语义。

**⑥ 分批导出的递归 CTE**：`page(lo)` 从 1 开始，每步 `lo + 500`，条件是 `lo + 500 <= MAX(id)`。每批是一条独立的 `WHERE id >= lo AND id < lo + 500` 查询，用主键推进而不是 OFFSET。5000 行时输出 10 批，每批 500 行，最后一批 `from_id = 4501`、`last_id = 5000`。

```sql
-- 单独一批：应用层记住上一批的 last_id，下一批接着往后读
SELECT id, user_id, amount FROM orders
WHERE id > 500 ORDER BY id LIMIT 500;   -- 第二批：501 到 1000
```

**⑦ `last_id` 为什么重要**：应用层的循环应该记住「上一批读到的主键」，下一批从 `id > last_id` 开始。如果用 `OFFSET` 推进，导出期间插入的新行会让后续批次的窗口整体后移，结果是漏行或重复行——而且越往后越慢。

**⑧ 为什么导出不 `SELECT *`**：SQLite 与 sql.js 没有服务端游标，`exec` 会把整个结果集物化到 WASM 内存里；MySQL 的 JDBC 默认也是把结果集全部拉到客户端（除非开流式 `fetchSize`），PostgreSQL 的 JDBC 要关掉 autocommit 才走游标。所以「分批」不只是为了快，是为了让内存占用有上界：一批 500 行，峰值就只有 500 行。


## 完整示例代码

```sql
-- sql-10 大数据量：游标分页 / 覆盖索引 / 按月分表 / 分批导出（SQLite 3.35+ / sql.js）
-- 数据量缩到 5000 行，但计划形状与千万行一致；耗时差异请按真实量级自行测算。

DROP TABLE IF EXISTS orders;
CREATE TABLE orders (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL,
  status     TEXT    NOT NULL,   -- paid | refund
  amount     INTEGER NOT NULL,   -- 单位：分
  created_at TEXT    NOT NULL
);

WITH RECURSIVE seq(n) AS (
  SELECT 1
  UNION ALL
  SELECT n + 1 FROM seq WHERE n < 5000
)
INSERT INTO orders (id, user_id, status, amount, created_at)
SELECT n,
       n % 300,
       CASE WHEN n % 13 = 0 THEN 'refund' ELSE 'paid' END,
       100 + (n * 37) % 900,
       datetime('2026-01-01 00:00:00',
                '+' || (n % 120) || ' days',
                '+' || ((n * 11) % 86400) || ' seconds')
FROM seq;

-- 一个索引同时服务「等值 + 排序 + 唯一锚点」：列顺序不能换
CREATE INDEX idx_orders_status_created_id ON orders(status, created_at, id);
ANALYZE;

-- ① 深分页：走索引，但要读 920 个索引项、回表 920 次、丢掉 900 行
EXPLAIN QUERY PLAN
SELECT id, user_id, amount FROM orders
WHERE status = 'paid'
ORDER BY created_at DESC, id DESC
LIMIT 20 OFFSET 900;
-- SEARCH orders USING INDEX idx_orders_status_created_id (status=?)

-- ② 第 1 页：最后一行 (created_at, id) 就是下一页的游标
SELECT id, created_at FROM orders
WHERE status = 'paid'
ORDER BY created_at DESC, id DESC
LIMIT 20;
-- 第 20 行是 ('2026-04-30 07:19:49', 2399)，把它当游标

-- ③ 游标分页：定位而不是数过去，成本与页码无关
EXPLAIN QUERY PLAN
SELECT id, user_id, amount FROM orders
WHERE status = 'paid'
  AND (created_at <  '2026-04-30 07:19:49'
       OR (created_at = '2026-04-30 07:19:49' AND id < 2399))
ORDER BY created_at DESC, id DESC
LIMIT 20;
-- SEARCH orders USING INDEX idx_orders_status_created_id (status=? AND created_at<?)
-- 注意 WHERE 里必须补 (created_at = ? AND id < ?)，否则同一秒里的行会被整段跳过

-- ④ 结果验证：游标第 2 页与 OFFSET 第 2 页必须完全一致（差集 0 行）
SELECT COUNT(*) AS diff_rows FROM (
  SELECT id FROM (SELECT id FROM orders WHERE status = 'paid'
                   ORDER BY created_at DESC, id DESC LIMIT 20 OFFSET 20)
  EXCEPT
  SELECT id FROM (SELECT id FROM orders WHERE status = 'paid'
                   AND (created_at < '2026-04-30 07:19:49'
                        OR (created_at = '2026-04-30 07:19:49' AND id < 2399))
                   ORDER BY created_at DESC, id DESC LIMIT 20)
);
-- diff_rows = 0

-- ⑤ 覆盖索引：查询列全在索引里，只读索引页
EXPLAIN QUERY PLAN
SELECT id, created_at, status FROM orders
WHERE status = 'paid'
ORDER BY created_at DESC, id DESC
LIMIT 5;
-- SEARCH orders USING COVERING INDEX idx_orders_status_created_id (status=?)

-- ⑥ 差一列就不覆盖：amount 不在索引里，每行都要回表
EXPLAIN QUERY PLAN
SELECT id, amount FROM orders
WHERE status = 'paid'
ORDER BY created_at DESC, id DESC
LIMIT 5;
-- SEARCH orders USING INDEX idx_orders_status_created_id (status=?)   ← 没有 COVERING

-- ⑦ 分表：按月拆成两张，各自先取前 10，再合并取全局前 10
DROP TABLE IF EXISTS orders_2026_01;
DROP TABLE IF EXISTS orders_2026_02;
CREATE TABLE orders_2026_01 AS
  SELECT * FROM orders WHERE created_at <  '2026-02-01';
CREATE TABLE orders_2026_02 AS
  SELECT * FROM orders WHERE created_at >= '2026-02-01' AND created_at < '2026-03-01';
CREATE INDEX idx_orders_2026_01 ON orders_2026_01(created_at, id);
CREATE INDEX idx_orders_2026_02 ON orders_2026_02(created_at, id);

SELECT * FROM (
  SELECT * FROM (SELECT id, created_at, amount FROM orders_2026_01
                 ORDER BY created_at DESC, id DESC LIMIT 10)
  UNION ALL
  SELECT * FROM (SELECT id, created_at, amount FROM orders_2026_02
                 ORDER BY created_at DESC, id DESC LIMIT 10)
)
ORDER BY created_at DESC, id DESC
LIMIT 10;

-- ⑧ 分表结果与单表结果必须一致（两个方向都为 0 行）
SELECT COUNT(*) AS diff_ab FROM (
  SELECT * FROM (SELECT id, created_at, amount FROM orders
                  WHERE created_at < '2026-03-01'
                  ORDER BY created_at DESC, id DESC LIMIT 10)
  EXCEPT
  SELECT * FROM (
    SELECT * FROM (
      SELECT * FROM (SELECT id, created_at, amount FROM orders_2026_01
                     ORDER BY created_at DESC, id DESC LIMIT 10)
      UNION ALL
      SELECT * FROM (SELECT id, created_at, amount FROM orders_2026_02
                     ORDER BY created_at DESC, id DESC LIMIT 10)
    ) ORDER BY created_at DESC, id DESC LIMIT 10
  )
);
-- diff_ab = 0；把两个 SELECT 对调再跑一次 EXCEPT，同样为 0

-- ⑨ 分批导出：每批 500 行，用主键推进，不用 OFFSET
WITH RECURSIVE page(lo) AS (
  SELECT 1
  UNION ALL
  SELECT lo + 500 FROM page WHERE lo + 500 <= (SELECT MAX(id) FROM orders)
)
SELECT lo AS from_id,
       (SELECT COUNT(*) FROM orders WHERE id >= lo AND id < lo + 500) AS batch_rows,
       (SELECT MAX(id)    FROM orders WHERE id >= lo AND id < lo + 500) AS last_id
FROM page;
-- 10 批：1/501/.../4501，每批 500 行，最后一批 last_id = 5000

-- ── MySQL / PostgreSQL 对照 ───────────────────────────────
-- 游标分页：把 (created_at, id) 作为联合游标；MySQL 8 可以用
--   WHERE (created_at, id) < (?, ?) 的行值比较，但可索引性取决于版本，展开成 OR 更稳。
-- 覆盖索引：MySQL 看 Extra 里的 Using index；PostgreSQL 看 Index Only Scan，
--   它还要依赖 visibility map，表刚写完没 vacuum 时仍会回表。
-- 分区：MySQL 8 支持 RANGE / LIST / HASH / KEY，分区键必须出现在每个唯一键里，
--   不支持外键；PostgreSQL 10+ 是声明式分区（PARTITION BY RANGE/LIST/HASH）。
-- 分批导出：MySQL Connector/J 默认把结果集全部拉到客户端，
--   流式要 setFetchSize(Integer.MIN_VALUE) 或用 useCursorFetch；
--   PostgreSQL JDBC 必须 autocommit = false 才走游标；sql.js 没有游标，只能自己分批。
-- DDL：MySQL 8.0.12+ 的 ADD COLUMN 有 INSTANT 算法，但改列类型仍要 COPY 重建。
```

## 四、三个常见误区

### 误区一：把 OFFSET 调小、加缓存、加 Redis 当解法

现象：首页 12ms，第 300 页还是 2.3 秒；上了缓存后热点页很快，冷页依旧慢，而且缓存里的页会过期。

为什么错：这些手段都没有改变「读 offset + limit 行再丢 offset 行」的成本结构；缓存只覆盖被访问过的页，深分页的访问分布本来就是长尾。

正确做法：换成 keyset（用上一页最后一行的 `(created_at, id)` 作为锚点），或者在产品上限制可翻页深度（只允许前 N 页，同时提供搜索和筛选），两者可以一起做。

### 误区二：把分表当银弹

现象：分了 16 张表，跨表统计更慢了；分片事务写不出来；新增一个字段要执行 16 次 DDL。

为什么错：分表解决的是「单表数据量或写入量超过单机」，代价是把单库问题升级成分布式问题：跨分片 JOIN、聚合、分页、全局唯一 ID、分布式事务、扩容重分布全都要另写一套。而单表的舒适区并不是固定的 2000 万行——行宽 200 字节和行宽 2KB 的表，同样行数完全是两个量级。

正确做法：按「索引、归档冷热分离、读写分离、分区、分表」的顺序逐级尝试；真要分表，先确定路由键（绝大多数查询都带的那一列），再设计跨分片查询的兜底路径。

### 误区三：以为 `LIMIT 20` 只读 20 行

现象：加了 `LIMIT` 还是慢，`Rows_examined` 是几百万。

为什么错：有 `ORDER BY` 且没有可用顺序时，数据库必须先产生全部候选行、排序、再取前 20；`LIMIT` 限制的是输出，不是扫描。索引缺失或排序列不在索引里，`LIMIT` 一点忙都帮不上。

正确做法：让排序走索引——索引列顺序是「WHERE 的等值列 + ORDER BY 的列」，方向一致（都升序或都降序）时可以反向扫描；实在不行就用覆盖索引把回表去掉，再不行才考虑预计算。

## 五、边界与代价

keyset 分页不能跳页，这是产品可见的限制；如果业务必须有页码，就得接受 OFFSET 的成本，或者维护「预生成页码锚点」这类额外结构。keyset 还要求排序键唯一（或补一个唯一列），否则边界行会重复或丢失。

覆盖索引会让索引变宽：`(status, created_at, id, amount)` 这样的索引写起来更贵、占更多空间，更新 `amount` 时还要维护索引。把不常查的列塞进索引，是拿写性能换读性能，账要算清楚。

分区在 MySQL 里限制不少：分区键必须包含在每个唯一键里（所以主键通常要改成 `(id, created_at)`），不支持外键，分区表上的 DDL 依然可能重建。PostgreSQL 10 以后的声明式分区更灵活，但没有裁剪条件的查询会扫所有分区。

分表的代价最重：跨分片事务只能靠最终一致；扩容要双写迁移或一致性哈希；备份、监控、DDL 都要乘以分片数；一个跨月报表可能要 UNION 二十四张表。归档也不轻松：业务必须接受历史数据只读或延迟可见，迁移要分批、可回滚，归档表同样要建索引，否则「归档了还是慢」。

反例：一张 50 万行的配置表，为了「以后数据可能变多」提前拆成四张——收益是零，复杂度立刻全部到账。判断标准永远是「现在的量级加一年的增长」，不是「以后可能会大」。

## 六、动手任务

1. 跑 `LIMIT 20 OFFSET 900` 并记录计划；再用 keyset 取同一页，验证两次返回的 id 集合完全相同、顺序连续，且第 2 页与第 1 页没有交集。
2. 把 `SELECT id, created_at, status ...` 与 `SELECT id, amount ...` 的计划贴出来，指出哪一个出现 `COVERING`，并解释差的这一列为什么导致回表。
3. 按 `created_at` 把 orders 拆成 1 月、2 月两张表，写跨月 TopN（每片先 LIMIT 10 再合并），用 `EXCEPT` 双向验证与单表结果一致。
4. 用递归 CTE 写分批导出，每批 500 行，预期 10 批；把每批的 `from_id`、行数、`last_id` 列出来，并说明为什么不能用 `OFFSET 500, 1000, ...` 推进。

验收：第 1 步两页 id 无交集；第 3 步两个方向的 `EXCEPT` 都是 0 行；第 4 步最后一批 `from_id = 4501`、`last_id = 5000`。

## 七、一句话总结

- 先算一年后的行数与数据量，再决定要不要动架构。
- 深分页换成 keyset，OFFSET 的成本是线性的且没有稳定锚点。
- 覆盖索引的价值是「不回表」，不是「索引本身快」。
- `LIMIT` 限制输出，不限制扫描；排序没走索引时它救不了你。
- 分表是最后手段，它把数据库问题变成分布式问题。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/sql)
- 🧭 章节导航：[← 上一篇：10 · 慢查询治理：从执行计划到改写](/blog/posts/sql-roadmap-10-slow-query-tuning/) ｜ [路线目录](/blog/sql-roadmap/) ｜ [下一篇：12 · 一致性：读写分离与分布式事务概览 →](/blog/posts/sql-roadmap-12-consistency-and-replication/)
