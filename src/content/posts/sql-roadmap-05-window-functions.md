---
title: "05 · 窗口函数：分组后还想保留明细"
published: 2026-12-12T11:30:00+08:00
description: "运营要「每个城市销售额前 2 的门店」，很多人第一反应是："
tags: ["SQL", "进阶", "学习路线"]
category: "SQL学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[SQL 与数据库实战](/blog/sql-roadmap/) · 阶段 2（进阶）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/sql)。

## 一、先看一个会出事的场景

运营要「每个城市销售额前 2 的门店」，很多人第一反应是：

```sql
SELECT city, store, amount
FROM sales
WHERE ROW_NUMBER() OVER (PARTITION BY city ORDER BY amount DESC) <= 2;
```

SQLite 直接报 `misuse of window function ROW_NUMBER()`，MySQL 也会拒绝在 WHERE 里使用窗口函数。原因不是语法写错，而是窗口函数在 WHERE 之后才求值，过滤的时候名次还不存在。

第二个现场是「用 GROUP BY 求每组最大，再 JOIN 回原表」：

```sql
SELECT s.* FROM sales s
JOIN (SELECT city, MAX(amount) AS m FROM sales GROUP BY city) t
  ON t.city = s.city AND s.amount = t.m;
```

数据里北京有两家店都是 300，这条 SQL 会返回两行——这恰好是想要的；但如果业务只要「一家代表店」，多出来的那行就是重复。更麻烦的是它拿不到第二名：要 TopN 就得写 N 次自连接或相关子查询。GROUP BY 的语义是「每组折叠成一行」，一旦折叠，明细就没了。

第三个现场是累计值。用自连接算「截至当天的累计销售额」：

```sql
SELECT a.store, a.day, SUM(b.amount)
FROM sales a JOIN sales b
  ON b.store = a.store AND b.day <= a.day
GROUP BY a.store, a.day;
```

门店一天 1000 条流水，连接就产生大约 50 万行组合，而且每条明细的累计值还要再分组才拿得到。窗口函数只排一次序、扫一遍，就能给每一行附上累计值。

三个场景的共同点是：需要「保留每一行，同时知道它在组内的位置或累计值」。这正是窗口函数要解决的问题，而 GROUP BY 从设计上就做不到。

## 二、原理：窗口函数不折叠行

一句话：聚合函数把多行压成一行，窗口函数给每一行附加一个「在它所属窗口内算出来的值」，行数不变。

执行顺序上，窗口函数在 FROM、WHERE、GROUP BY、HAVING 之后，SELECT 阶段求值，所以它不能出现在 WHERE、GROUP BY、HAVING 里；要筛名次，必须先把窗口函数的结果放进子查询或 CTE，再在外层 WHERE 过滤。ORDER BY 可以引用 SELECT 里定义的窗口别名，因为排序在 SELECT 之后。

一个窗口由三部分定义：

- `PARTITION BY`：把行分组，但组内每一行都保留。不写就是整张表一个分区。
- `ORDER BY`：决定分区内的顺序。对 `ROW_NUMBER`、`RANK`、`LAG`、累计求和这些顺序敏感的函数是必须的；对 `SUM` 不加 ORDER BY 则是整个分区求和。
- 窗口帧（frame）：决定当前行参与计算的范围，写法是 `ROWS BETWEEN ... AND ...` 或 `RANGE BETWEEN ... AND ...`。

帧是最容易错的部分。不写帧时，有 ORDER BY 的默认帧是 `RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW`。`RANGE` 按「值」比较，ORDER BY 值相同的行被视为同一批，会一起进入当前行的帧；`ROWS` 按「物理行」数，严格一行一行推进。所以按日期累计时，如果同一天有多条记录，默认帧会让这一天的每一行都显示「加完当天全部记录」的结果，而不是逐条累加。

排名三兄弟的差别只在并列：

- `ROW_NUMBER()`：1、2、3、4，永远唯一。并列时谁在前由 ORDER BY 决定，ORDER BY 不唯一时结果不稳定。
- `RANK()`：1、1、3、4，并列占名次，所以会跳号。
- `DENSE_RANK()`：1、1、2、3，并列不跳号。

还有几个常用函数：`LAG(col, n)` / `LEAD(col, n)` 取前/后第 n 行，没有对应行时返回 NULL；`FIRST_VALUE` / `LAST_VALUE` 取帧内第一/最后一行；`NTILE(n)` 把分区切成 n 桶。`LAST_VALUE` 有个经典坑：默认帧只到当前行，所以它返回的往往是当前行而不是分区最后一行，要取真正的最后一行必须写 `ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING`。

性能上，窗口函数通常要对每个不同的 `(PARTITION BY, ORDER BY)` 组合排一次序。排序是 O(n log n)，比自连接的 O(n²) 好得多，但不是免费：没有匹配索引时会产生临时 B 树，内存放不下就落盘。分区键和排序列上有索引，能省掉这次排序。

窗口函数里的聚合会忽略 NULL：`SUM`、`AVG`、`COUNT(col)` 跳过 NULL，而 `COUNT(*)`、`ROW_NUMBER` 按行计数。所以累计和遇到 NULL 不会中断，只是那一行不加值；`AVG` 的分母也不含 NULL。`PARTITION BY` 的列如果有 NULL，所有 NULL 行会被分到同一个分区，和 `GROUP BY` 的行为一致，但常常被当成「没有分组」。

`ROW_NUMBER` 还常被用来做去重：按业务键分区、按时间倒序编号，再取 `rn = 1`。这是标准写法，但分区键里有 NULL 时，NULL 会被当成一个组，可能把不相关的行编到一起。

还有一点容易被忽略：窗口函数的结果不能在同一层的 WHERE 里用，但可以被外层查询、CTE 和 `ORDER BY` 引用。要在同一条 SQL 里既排名又过滤，就把「算窗口」和「用窗口」分成两层——这是所有窗口写法的固定套路，不是为了好看。

## 三、代码逐行

`ROW_NUMBER() OVER (PARTITION BY city ORDER BY amount DESC, store)`：按城市分区、按金额降序排名。第二个排序键 `store` 是为了让并列时结果稳定——只写 `amount DESC` 时，两条 300 的店谁排第一由物理顺序决定，每次执行可能不同。`ROW_NUMBER` 不处理并列，它一定给出 1、2、3。

`SELECT ... FROM (SELECT ..., ROW_NUMBER() OVER (...) AS rn FROM sales) WHERE rn <= 2`：窗口函数不能进 WHERE，所以套一层子查询，先算出 `rn` 再过滤。这层的成本是「对整个 sales 算窗口」，即使最终只要几行；数据量大时可以用 `WHERE city = ?` 先把分区缩小，或者建 `(city, amount)` 索引。

`RANK() OVER (ORDER BY amount DESC)` 与 `DENSE_RANK() OVER (ORDER BY amount DESC)`：同样的数据，北京两条 300 并列，`RANK` 给 1、1、3，`DENSE_RANK` 给 1、1、2。选哪个取决于业务：「第 3 名」是指「有两个人排在你前面」（RANK），还是「你是第三档」（DENSE_RANK）。

`SUM(amount) OVER (PARTITION BY store ORDER BY day)`：不写帧，默认 `RANGE ... CURRENT ROW`。徐汇店 6 月 2 日有两条记录时，两条的累计值都等于「把 6 月 2 日全部加完」，这是 `RANGE` 的并列语义。

`SUM(amount) OVER (PARTITION BY store ORDER BY day, id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)`：显式用 `ROWS`，并在 ORDER BY 里加唯一键 `id`，让「当前行」明确到具体一条，累计值才会逐条递增。只要涉及累计、移动平均、环比，建议永远显式写帧并保证 ORDER BY 唯一，不要依赖默认值。

`AVG(amount) OVER (... ROWS BETWEEN 2 PRECEDING AND CURRENT ROW)`：最近 3 行的移动平均。`2 PRECEDING` 表示当前行往前数 2 行，加上当前行共 3 行；分区头部不足 3 行时按实际行数平均，不会补 NULL。

`SUM(total) OVER (PARTITION BY city)`：不带 ORDER BY 的聚合窗口，等价于「这个城市的总和」，用来算占比。注意它和外层 `GROUP BY city, store` 不冲突：`GROUP BY` 先把明细折叠成每店一行，窗口再在这批行上按城市求和。

`LAG(amount) OVER (PARTITION BY store ORDER BY day, id)`：取同一门店上一条记录的金额，用来算日环比。第一行没有前一行，返回 NULL，所以 `amount - LAG(...)` 在第一行也是 NULL；要显示 0 得用 `COALESCE(..., amount)`。


## 完整示例代码

```sql
-- sql-05：窗口函数（需要 SQLite 3.25+；sql.js 1.x 内置的 SQLite 已满足）
CREATE TABLE sales (
  id     INTEGER PRIMARY KEY,
  city   TEXT NOT NULL,
  store  TEXT NOT NULL,
  day    TEXT NOT NULL,
  amount INTEGER NOT NULL
);

INSERT INTO sales (id, city, store, day, amount) VALUES
  (1, '上海', '徐汇店', '2024-06-01', 100),
  (2, '上海', '徐汇店', '2024-06-02', 150),
  (3, '上海', '静安店', '2024-06-01', 200),
  (4, '上海', '静安店', '2024-06-02',  50),
  (5, '北京', '朝阳店', '2024-06-01', 300),
  (6, '北京', '海淀店', '2024-06-01', 300),
  (7, '北京', '海淀店', '2024-06-02', 100),
  (8, '上海', '徐汇店', '2024-06-02',  50);  -- 与 id=2 同店同日，用来观察默认帧

-- 1) 每组 TopN：窗口函数不能进 WHERE，先算子查询再筛
SELECT '1) topN' AS step, city, store, day, amount, rn FROM (
  SELECT city, store, day, amount,
         ROW_NUMBER() OVER (PARTITION BY city ORDER BY amount DESC, store) AS rn
  FROM sales
)
WHERE rn <= 2
ORDER BY city, rn;
-- 上海 静安店 06-01 200 rn=1 / 上海 徐汇店 06-02 150 rn=2
-- 北京 朝阳店 06-01 300 rn=1 / 北京 海淀店 06-01 300 rn=2

-- 2) 三个排名函数在并列时的差别（rn 补了唯一键 store 才稳定）
SELECT '2) ranks' AS step, store, amount,
       RANK()       OVER (ORDER BY amount DESC) AS rk,
       DENSE_RANK() OVER (ORDER BY amount DESC) AS drk,
       ROW_NUMBER() OVER (ORDER BY amount DESC, store) AS rn
FROM sales
WHERE city = '北京'
ORDER BY amount DESC, store;
-- 朝阳店 300 rk=1 drk=1 rn=1
-- 海淀店 300 rk=1 drk=1 rn=2
-- 海淀店 100 rk=3 drk=2 rn=3

-- 3) 默认帧是 RANGE：同日两行会一起进帧；ROWS 才是逐行累加
SELECT '3) frame' AS step, store, day, amount,
       SUM(amount) OVER (PARTITION BY store ORDER BY day) AS range_sum,
       SUM(amount) OVER (PARTITION BY store ORDER BY day, id
                         ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS rows_sum
FROM sales
WHERE store = '徐汇店'
ORDER BY day, id;
-- 06-01 100 range=100 rows=100
-- 06-02 150 range=300 rows=250
-- 06-02  50 range=300 rows=300

-- 4) 移动平均：最近 3 行（不足 3 行时按实际行数平均）
SELECT '4) ma3' AS step, day, amount,
       ROUND(AVG(amount) OVER (PARTITION BY store ORDER BY day, id
             ROWS BETWEEN 2 PRECEDING AND CURRENT ROW), 2) AS ma3
FROM sales
WHERE store = '徐汇店'
ORDER BY day, id;
-- 06-01 100.0 / 06-02 125.0 / 06-02 100.0

-- 5) 同组占比：GROUP BY 折叠后，再用不带 ORDER BY 的窗口求城市总额
WITH per_store AS (
  SELECT city, store, SUM(amount) AS total
  FROM sales
  GROUP BY city, store
)
SELECT '5) share' AS step, city, store, total,
       ROUND(100.0 * total / SUM(total) OVER (PARTITION BY city), 1) AS pct
FROM per_store
ORDER BY city, total DESC;
-- 上海 徐汇店 300 54.5 / 上海 静安店 250 45.5
-- 北京 海淀店 400 57.1 / 北京 朝阳店 300 42.9

-- 6) LAG：取同一门店上一条记录，算日环比
SELECT '6) lag' AS step, day, amount,
       amount - LAG(amount) OVER (PARTITION BY store ORDER BY day, id) AS diff
FROM sales
WHERE store = '徐汇店'
ORDER BY day, id;
-- 06-01 NULL / 06-02 50 / 06-02 -100

-- 7) 用 RANK 保留并列：北京有并列第一，返回 2 行
SELECT '7) rank keep ties' AS step, city, store, amount FROM (
  SELECT city, store, amount,
         RANK() OVER (PARTITION BY city ORDER BY amount DESC) AS rk
  FROM sales
)
WHERE rk = 1
ORDER BY city, store;
-- 上海 静安店 200 / 北京 朝阳店 300 / 北京 海淀店 300
```

## 四、三个常见误区

### 误区一：在 WHERE 里直接筛窗口函数

现象：`WHERE ROW_NUMBER() OVER (...) <= 2` 报 `misuse of window function`。为什么错：WHERE 在窗口之前执行，那时名次还不存在。正确做法：子查询或 CTE 里算出 `rn`，外层再 `WHERE rn <= 2`；如果还要排序，外层再写 `ORDER BY rn`。

### 误区二：以为默认帧是「从第一行到当前行」的逐行累计

现象：按日期累计，同一天有多条记录时，每条都显示当天加完的总数，看起来像「多加了一次」。为什么错：默认帧是 `RANGE`，ORDER BY 值相同的行是同一批，会一起进帧。正确做法：需要逐行累计就写 `ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW`，并在 ORDER BY 里加唯一键。

### 误区三：用 `ROW_NUMBER` 做「每组前 N」却要求结果稳定

现象：同样的 SQL 跑两次，第 2 名换了一家店。为什么错：`ROW_NUMBER` 在并列时人为打破平局，ORDER BY 不唯一时取哪一行由执行计划决定。正确做法：要么在 ORDER BY 里补一个唯一键（如 `store`、`id`）让结果确定，要么明确业务要保留并列，改用 `RANK` / `DENSE_RANK` 并接受返回行数可能超过 N。

## 五、边界与代价

- 窗口函数要排序。分区多、数据量大时，临时 B 树可能落盘；`EXPLAIN QUERY PLAN` 里出现 `USE TEMP B-TREE FOR ORDER BY` 就说明这次排序没吃到索引。给 `(PARTITION BY 列, ORDER BY 列)` 建复合索引通常能消掉它。
- 窗口函数不能替代 `GROUP BY`。要「每组一行」用 `GROUP BY` 更省；要「每行带组内信息」才用窗口。两者常配合：先 `GROUP BY` 聚合，再用窗口算占比、排名。
- 兼容性：SQLite 3.25+、MySQL 8.0+、MariaDB 10.2+、PostgreSQL 8.4+ 才支持窗口函数。SQLite 3.25 之前的版本（包括一些老的 sql.js 构建）会直接报语法错误，用之前先确认版本。
- 反例：对一张千万行的流水表直接 `ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY created_at DESC)` 取每人最新一条，会先给全表排序。更好的做法是用 `WHERE user_id IN (...)` 缩小范围，或者用 `(user_id, created_at)` 索引配合 `GROUP BY` + `MAX` 再回查，甚至把「最新一条」冗余成一张表。
- 另一个反例：在子查询里算整个窗口，外层用 `WHERE rn = 1 LIMIT 10`。`LIMIT` 不会让窗口少算，窗口是对整个分区算完才轮到外层过滤。
- 帧还有 `GROUPS` 模式（按 peer 组计数，SQLite 3.28+ 与 PostgreSQL 11+ 支持），处理「按名次而不是按行数」的窗口时更直观。
- 窗口函数的代价集中在排序：分区很多、每个分区又很小时，排序的固定开销占比高，不如按分区键分批查询。
- `DISTINCT` 与窗口函数同层时，先确认求值顺序：窗口在 `DISTINCT` 之前求值，名次不会因为去重而重排；要去重就先在子查询里 `SELECT DISTINCT`，再在外层算窗口。
- 窗口函数不改变行数，也不能替代「每组只留一行」；那种需求用 `GROUP BY` 更直接。
- 分区键和排序列上的索引能省掉排序，但只有索引顺序与 `PARTITION BY`、`ORDER BY` 完全一致时才成立。

## 六、动手任务

用上面的 `sales` 表（8 条数据，包含北京两条 300 的并列）：

1. 用 `ROW_NUMBER` 取每个城市金额前 2 的门店，预期 4 行：上海静安 200、上海徐汇 150、北京朝阳 300、北京海淀 300。
2. 把 `ROW_NUMBER` 换成 `RANK`，条件仍写 `rk <= 2`，观察北京是否多出一行、为什么。
3. 用现成的 id=8（徐汇店 06-02、金额 50）观察默认帧：分别用默认帧与 `ROWS ... CURRENT ROW` 算累计，确认默认帧下两条 6 月 2 日的记录累计值都是 300，而 ROWS 是 250、300。
4. 用 `LAG` 算徐汇店每日金额差，预期第一行 NULL、第二行 50、第三行 -100。

验证方式：每步都对比行数和具体值；不一致时先看 `EXPLAIN QUERY PLAN` 里有没有 `USE TEMP B-TREE`，再检查 ORDER BY 是否唯一、帧是否写全。

## 七、一句话总结

- 窗口函数保留明细、附加组内计算值；聚合函数把多行压成一行。
- 窗口函数在 WHERE 之后求值，筛名次必须套子查询或 CTE。
- 默认帧是 `RANGE ... CURRENT ROW`，ORDER BY 值相同的行会一起进帧。
- `ROW_NUMBER` 唯一、`RANK` 跳号、`DENSE_RANK` 不跳号；并列语义决定选哪个。
- 累计、移动平均、环比一律显式写 `ROWS` 帧并保证 ORDER BY 唯一。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/sql)
- 🧭 章节导航：[← 上一篇：04 · 子查询与 CTE：把复杂查询拆开](/blog/posts/sql-roadmap-04-subqueries-and-cte/) ｜ [路线目录](/blog/sql-roadmap/) ｜ [下一篇：06 · 索引与执行计划：为什么查询会慢 →](/blog/posts/sql-roadmap-06-indexes-and-explain/)
