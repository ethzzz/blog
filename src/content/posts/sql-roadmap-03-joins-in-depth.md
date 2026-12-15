---
title: "03 · JOIN：把两张表连起来"
published: 2026-12-12T10:30:00+08:00
description: "现象一：用户列表页少了三个人。查询写的是 FROM users u JOIN orders o ON o.user_id = u.id，内连接只保留「下过单的用户」，从没下过单的用户被丢掉了。产品要的是「所有用户 + 他们的订单数…"
tags: ["SQL", "入门", "学习路线"]
category: "SQL学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[SQL 与数据库实战](/blog/sql-roadmap/) · 阶段 1（入门）· 预计 50 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/sql)。

## 一、先看一个会出事的场景

现象一：用户列表页少了三个人。查询写的是 `FROM users u JOIN orders o ON o.user_id = u.id`，内连接只保留「下过单的用户」，从没下过单的用户被丢掉了。产品要的是「所有用户 + 他们的订单数」，这里应该用 LEFT JOIN，而且计数必须用 COUNT(o.id) 而不是 COUNT(*)。

现象二：明明写了左连接，结果却和内连接一模一样。`LEFT JOIN orders o ON o.user_id = u.id WHERE o.amount > 100`——条件写在 WHERE，右表没匹配上的行 amount 是 NULL，`NULL > 100` 得到 UNKNOWN，被过滤掉，左表那些「没有订单」的用户全部消失。这不是优化器自作主张，是语义本来就该这样。

现象三：GMV 翻倍。用户表连订单表再连订单明细表，然后 `SUM(o.amount)`，一笔订单有两个商品就被加两次，金额凭空翻倍。这是「一对多连接后直接聚合」的经典事故，金额越大错得越多。

现象四：漏写 ON。`FROM users, orders` 得到 4 乘 5 等于 20 行；如果 users 十万、orders 百万，中间结果就是千亿行，查询直接把数据库拖垮。

现象五：连接键为 NULL 的行永远连不上。游客订单的 user_id 是 NULL，`u.id = o.user_id` 对 NULL 得 UNKNOWN，它既不在内连接里，也不会出现在「按用户统计」中，对账时才发现少了一批。

## 二、原理：它到底怎么运作

JOIN 的语义是「按条件把两张表的行配对」。逻辑上可以先想成笛卡尔积——左表每行乘右表每行——再用 ON 过滤，最后按连接类型决定保留哪些没配上的行。实际执行不会真做笛卡尔积，优化器会选嵌套循环、哈希连接或排序合并连接，但结果与这个逻辑模型一致。

四种连接用「左表 L、右表 R」描述：INNER JOIN 只保留两边都匹配上的配对；LEFT JOIN 保留 L 的全部行，R 没匹配上的列补 NULL；RIGHT JOIN 反过来，保留 R 的全部行，L 没匹配上的补 NULL；FULL OUTER JOIN 两边都保留，各自没匹配上的补 NULL。SQLite 直到 3.39（2022 年）才支持 RIGHT 和 FULL，更老的版本要用「交换表位置的 LEFT JOIN」和「LEFT JOIN 加 UNION ALL 反方向」来模拟；MySQL 不支持 FULL OUTER JOIN，只能用 UNION 模拟；PostgreSQL 四种都原生支持。

ON 与 WHERE 的区别来自执行阶段。ON 是连接条件，决定两行能不能配对；WHERE 是结果过滤，在连接完成后筛行。对 INNER JOIN 两者可以互换，优化器也会做这个等价变换；对 LEFT JOIN 则完全不同：写在 ON 里的右表条件只影响「能不能配上」，配不上仍然保留左行；写在 WHERE 里的条件会过滤掉补了 NULL 的行，左连接退化成内连接。这就是「左连接里针对右表的条件必须写 ON」的由来。

多对多需要中间表：用户和标签、订单和商品，都是两张实体表加一张关联表。关联表通常用联合主键或联合唯一索引防重复。JOIN 关联表时，一对多会放大行数：一个用户 2 笔订单、每笔 3 个商品，连接后是 6 行，此时对订单金额 SUM 就会重复计数。正确做法是「在哪个粒度聚合，就在哪个粒度求和」——先按订单聚合，再按用户汇总。

笛卡尔积是漏写连接条件的产物，也可能是刻意为之，比如生成日期乘门店的完整组合。判断方法是看 ON 有没有让两表产生有效关联：`ON 1 = 1`、`ON a.x > b.y` 这类非等值条件容易放大结果，上线前先用 COUNT 估算行数。

NULL 与连接：`=` 对 NULL 返回 UNKNOWN，所以 NULL 连接键永远配不上，连 `NULL = NULL` 都不成立。外键列应该 NOT NULL；确实允许空时，这些「孤儿行」要在统计里单独处理，否则它们会静默消失。

成本与索引。嵌套循环连接对左表每一行，都要在右表找匹配：右表连接列有索引时每次查找是 O(log n)，没有索引就退化成对右表全表扫，整体 O(n 乘 m)。所以连接列，尤其是被驱动表的连接列，必须有索引。SQLite 在没有索引时会给内层表建自动索引（automatic index），代价是每次查询都要现建，数据量大时依然慢；MySQL 8.0.18 以上和 PostgreSQL 能走哈希连接，接近 O(n 加 m)，但要建哈希表、吃内存。执行计划里看到 SCAN 而不是 SEARCH，基本就是缺索引。

## 三、代码逐行

数据刻意造了三种「连不上」：用户 4 没有订单、订单 13 的 user_id 是 NULL、订单 10 有两个商品。

`INNER JOIN orders o ON o.user_id = u.id`：只保留配对成功的行，4 个用户里只有 3 个出现，游客订单也不出现。这是「下过单的用户」而不是「所有用户」。

`LEFT JOIN orders o ON o.user_id = u.id`：用户 4 被保留，订单列补 NULL；游客订单仍然不出现，因为左表是 users，它没有对应的用户行。要看见游客单，得反过来以 orders 为左表，或者用 FULL JOIN。

`COUNT(*) AS wrong_cnt, COUNT(o.id) AS right_cnt`：左连接后用户 4 有一行「订单列全 NULL」的记录，COUNT(*) 数到 1，COUNT(o.id) 数到 0。统计「有多少订单」必须数右表的主键。

`ON o.user_id = u.id AND o.amount >= 2000`：金额条件放在 ON 里。用户 2 的订单被条件排除，但用户 2 本身仍保留，订单列为 NULL。

`WHERE o.amount >= 2000`：同样的条件放 WHERE。补出来的 NULL 行过不了比较，被过滤，用户 2 和 4 消失，左连接退化。这不是优化器的 bug，是语义的必然结果。

`FROM users, orders` 与 `CROSS JOIN`：逗号连接不写 WHERE 就是笛卡尔积，20 行。显式写 CROSS JOIN 语义相同，但意图更清楚，review 时不会被误认为漏了条件。

`JOIN order_items oi ON oi.order_id = o.id` 之后再 `SUM(o.amount)`：订单 10 有 2 个商品，金额被算两次，用户 1 的总额从 4980 变成 6970。修法有两种：去掉明细表、只在订单粒度聚合；或者先按订单去重再连接。`SUM(DISTINCT o.amount)` 看似能救，但两笔金额相同的订单会被合并成一笔，更危险。

`WHERE u.id IS NULL`：左连接后右表主键为 NULL 的行，就是「没有匹配上」的行。这是找孤儿数据的标准写法，比 `NOT IN` 安全，不受 NULL 影响。

`LEFT JOIN ... UNION ALL ... WHERE u.id IS NULL`：全连接的模拟。前半段是左连接（含左独有），后半段是右独有；UNION ALL 不去重，因为两段本来就不重叠，用 UNION 会多一次排序去重，白白变慢。

`CREATE INDEX idx_orders_user ON orders (user_id)` 配 `EXPLAIN QUERY PLAN`：计划从全表扫变成 `SEARCH orders USING INDEX`，复杂度从 O(n 乘 m) 降到 O(n log m)。连接列没索引时，这是最先要补的一刀。


## 完整示例代码

```sql
-- sql-03 完整示例：内连接 / 左连接 / 右连接 / 全连接、ON 与 WHERE、多对多与笛卡尔积
-- 运行环境：SQLite / sql.js。RIGHT JOIN、FULL OUTER JOIN 需要 SQLite 3.39+，
-- 老版本用本节末尾的 UNION ALL 改写版；MySQL 8 与 PostgreSQL 原生支持。

DROP TABLE IF EXISTS order_items;
DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS users;

CREATE TABLE users (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL
);
CREATE TABLE orders (
  id      INTEGER PRIMARY KEY,
  user_id INTEGER,             -- 允许 NULL：游客下单时没有用户
  amount  INTEGER NOT NULL
);
CREATE TABLE order_items (
  id         INTEGER PRIMARY KEY,
  order_id   INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  qty        INTEGER NOT NULL
);

INSERT INTO users (id, name) VALUES (1, '阿离'), (2, '阿白'), (3, '阿青'), (4, '阿灰');
INSERT INTO orders (id, user_id, amount) VALUES
  (10, 1,    1990),
  (11, 1,    2990),
  (12, 2,     990),
  (13, NULL,  500),   -- 游客单，user_id 为 NULL
  (14, 3,    4990);
INSERT INTO order_items (id, order_id, product_id, qty) VALUES
  (1001, 10, 100, 2),
  (1002, 10, 101, 1),
  (1003, 11, 100, 3),
  (1004, 12, 102, 1),
  (1005, 14, 101, 5);

-- ① 内连接：只保留两边都匹配上的行。用户 4 没有订单、订单 13 没有用户，都被丢掉
SELECT u.id AS uid, u.name, o.id AS oid, o.amount
FROM users u
INNER JOIN orders o ON o.user_id = u.id
ORDER BY u.id, o.id;
-- 1|阿离|10|1990  ->  1|阿离|11|2990  ->  2|阿白|12|990  ->  3|阿青|14|4990

-- ② 左连接保留左表所有行，右表没匹配上用 NULL 补齐
SELECT u.id AS uid, o.id AS oid
FROM users u
LEFT JOIN orders o ON o.user_id = u.id
ORDER BY u.id, o.id;
-- 1|10 -> 1|11 -> 2|12 -> 3|14 -> 4|NULL

-- ③ 左连接上聚合：COUNT(*) 会把「补出来的 NULL 行」也数成 1，COUNT(o.id) 才是 0
SELECT u.id AS uid,
       COUNT(*)       AS wrong_cnt,
       COUNT(o.id)    AS right_cnt
FROM users u
LEFT JOIN orders o ON o.user_id = u.id
GROUP BY u.id
ORDER BY u.id;
-- 1|2|2  ->  2|1|1  ->  3|1|1  ->  4|1|0

-- ④ ON 与 WHERE 的位置决定左连接会不会退化
--    条件写在 ON：先连、再判条件，左表 4 个用户全部保留
SELECT u.id AS uid, o.id AS oid
FROM users u
LEFT JOIN orders o ON o.user_id = u.id AND o.amount >= 2000
ORDER BY u.id, o.id;
-- 1|11  ->  2|NULL  ->  3|14  ->  4|NULL

--    同一个条件挪到 WHERE：对 NULL 的比较不成立，右表为 NULL 的行被滤掉，
--    左连接退化成内连接，用户 2、4 直接消失
SELECT u.id AS uid, o.id AS oid
FROM users u
LEFT JOIN orders o ON o.user_id = u.id
WHERE o.amount >= 2000
ORDER BY u.id, o.id;
-- 1|11  ->  3|14

-- ⑤ 漏写 ON 就是笛卡尔积：4 个用户 × 5 笔订单 = 20 行
SELECT COUNT(*) AS crossed FROM users, orders;   -- 20
SELECT COUNT(*) AS crossed FROM users CROSS JOIN orders;  -- 20，同一件事的显式写法

-- ⑥ 多对多放大：一笔订单有多个商品，JOIN 后订单金额会被「按商品行」重复累加
SELECT u.id AS uid, SUM(o.amount) AS inflated
FROM users u
JOIN orders o   ON o.user_id = u.id
JOIN order_items oi ON oi.order_id = o.id
GROUP BY u.id;
-- 1|6970（正确值是 1990+2990=4980，1990 被算了两次）-> 2|990 -> 3|4990

--    正确做法：先在订单粒度聚合，再按用户汇总（金额不要跨明细行求和）
SELECT u.id AS uid, SUM(o.amount) AS total
FROM users u
JOIN orders o ON o.user_id = u.id
GROUP BY u.id
ORDER BY u.id;
-- 1|4980  ->  2|990  ->  3|4990

-- ⑦ NULL 永远不会等于任何值，也就永远连不上：用 IS NULL 找孤立订单
SELECT o.id AS oid, o.user_id, u.name
FROM orders o
LEFT JOIN users u ON u.id = o.user_id
WHERE u.id IS NULL;
-- 13|NULL|NULL

-- ⑧ 全连接 = 左连接 + 右连接里没匹配上的部分（SQLite 3.39+ 可直接 FULL OUTER JOIN）
SELECT u.id AS uid, o.id AS oid
FROM users u
LEFT JOIN orders o ON o.user_id = u.id
UNION ALL
SELECT u.id AS uid, o.id AS oid
FROM orders o
LEFT JOIN users u ON u.id = o.user_id
WHERE u.id IS NULL
ORDER BY uid, oid;
-- 1|10 -> 1|11 -> 2|12 -> 3|14 -> 4|NULL -> NULL|13  （共 6 行）

-- ⑨ 连接列上有索引，内层表才能走索引查找而不是全表扫
CREATE INDEX idx_orders_user ON orders (user_id);
EXPLAIN QUERY PLAN
SELECT u.name, o.amount
FROM users u
JOIN orders o ON o.user_id = u.id
WHERE u.id = 1;
-- 输出形如：SEARCH u USING INTEGER PRIMARY KEY (rowid=?)；SEARCH o USING INDEX idx_orders_user (user_id=?)
```

## 四、三个常见误区

### 误区一：把左连接的条件写在 WHERE

现象：明明写了 LEFT JOIN，结果和内连接一样。为什么错：WHERE 在连接之后执行，右表补的 NULL 过不了任何比较，整行被过滤。正确做法：针对右表的过滤条件写 ON；确实要过滤最终结果时，用 `WHERE o.id IS NOT NULL` 这类判空条件，并且清楚自己在做「反连接」。

### 误区二：JOIN 之后直接 SUM 金额

现象：GMV 翻倍、客单价虚高，数据量越大越明显。为什么错：一对多连接放大了行数，聚合按放大后的行计算。正确做法：先确认聚合粒度，在明细粒度求和前先去重——用子查询或 CTE 先按订单聚合，再做用户级汇总。

### 误区三：以为 RIGHT JOIN 和「交换表顺序的 LEFT JOIN」永远等价

现象：改写之后行数不对。为什么错：交换表顺序后，ON 里引用的列和 WHERE 里过滤的对象都跟着变了，尤其 WHERE 里原本过滤左表的条件，改写后会变成过滤右表。正确做法：改写时 ON 条件只交换两张表的位置、语义保持不动，然后逐个检查 WHERE 引用了哪张表的列。

## 五、边界与代价

JOIN 的表越多，优化器的搜索空间越大，越容易选错计划。三表以上、每张表都有多个索引时，不要盲信优化器，用 EXPLAIN 看实际的连接顺序和行数估算；统计信息过期时（大量增删后没 ANALYZE），估算可能差几个数量级，直接导致选错算法。

大表连大表，即使有索引也可能很慢：驱动表选错时，内层要查几百万次。反例：想「查某个用户的订单」，却写成先扫全表用户再连接，正确做法是从订单侧出发，先用 user_id 过滤，再回查用户。

连接列类型不一致会导致隐式转换、索引失效：`u.id` 是 INT、`o.user_id` 是 VARCHAR 时，MySQL 会把字符串转成数字再比，索引可能用不上；PostgreSQL 直接报类型不匹配。建表时外键类型必须和主键一致，这是设计阶段就该定死的。

外连接不能替代补默认值：LEFT JOIN 出来的 NULL 需要 COALESCE 处理，否则应用层还得判空；但 COALESCE 写在 WHERE 里会让索引失效，写在 SELECT 里只影响展示，两者代价不同。

多对多关联表的一致性靠约束保证：联合唯一索引防重复、外键防孤儿。SQLite 默认不检查外键，要执行 `PRAGMA foreign_keys = ON` 才生效，这一点和 MySQL、PostgreSQL 不同；没有约束时，JOIN 出来的重复行只能靠应用层去重。

## 六、动手任务

建 `users(id, name)`、`orders(id, user_id, amount)`、`order_items(id, order_id, product_id, qty)` 三张表，插 4 个用户、5 笔订单（其中一笔 user_id 为 NULL）、6 条明细（至少一笔订单有两个商品）。完成五件事：

1. 用 INNER JOIN 和 LEFT JOIN 各查一次「用户 + 订单」，写出两次的行数差，并指出差在谁身上；
2. 统计每个用户的订单数和订单总额，要求没有订单的用户显示 0 而不是 NULL；
3. 先把金额条件写 ON、再写 WHERE，对比结果行数，说明左连接为什么退化；
4. 三表连接后 SUM 金额，复现翻倍，再用「先按订单聚合」的写法修正，两个数都写进注释；
5. 用 `EXPLAIN QUERY PLAN` 对比 `orders(user_id)` 建索引前后的计划。

验证方式：每一步先写出预期行数和金额，再执行对照；最后把游客订单的 user_id 改成 1，观察它出现在哪些查询里、又为什么不出现。

## 七、一句话总结

- 内连接只留匹配行，左连接保留左表全部行，右连接反过来，全连接两边都留、缺的补 NULL。
- 左连接里针对右表的过滤条件必须写 ON，写进 WHERE 会让它退化成内连接。
- NULL 连接键永远配不上，孤儿数据用 `LEFT JOIN ... WHERE 右表主键 IS NULL` 找。
- 一对多连接会放大行数，聚合前先确认粒度，否则金额会被重复累加。
- 连接列必须有索引，否则嵌套循环退化成笛卡尔积量级的全表扫。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/sql)
- 🧭 章节导航：[← 上一篇：02 · 聚合函数与 GROUP BY](/blog/posts/sql-roadmap-02-aggregation-and-group-by/) ｜ [路线目录](/blog/sql-roadmap/) ｜ [下一篇：04 · 子查询与 CTE：把复杂查询拆开 →](/blog/posts/sql-roadmap-04-subqueries-and-cte/)
