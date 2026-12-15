---
title: "02 · 聚合函数与 GROUP BY"
published: 2026-12-12T10:00:00+08:00
description: "现象一：报表里的「平均客单价」和财务对不上。SQL 是 SELECT AVG(amount) FROM orders，而 amount 里有 NULL（赠品单、待定价单）。AVG 的分母是非 NULL 行数，财务用总额除以总单数，…"
tags: ["SQL", "入门", "学习路线"]
category: "SQL学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[SQL 与数据库实战](/blog/sql-roadmap/) · 阶段 1（入门）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/sql)。

## 一、先看一个会出事的场景

现象一：报表里的「平均客单价」和财务对不上。SQL 是 `SELECT AVG(amount) FROM orders`，而 amount 里有 NULL（赠品单、待定价单）。AVG 的分母是非 NULL 行数，财务用总额除以总单数，两个数差一截，谁也说服不了谁。

现象二：`COUNT(*)` 和 `COUNT(coupon_id)` 差了三千。运营以为优惠券发出去的数量没问题，其实 `COUNT(col)` 不数 NULL，那三千张「发了但没记录券号」的单被悄悄漏掉。两个函数都叫 COUNT，口径完全不同。

现象三：分组查询在某些库直接报错，换到 SQLite 又能跑，而且结果每次不一样。`SELECT shop, category, SUM(price) FROM items GROUP BY shop` 里 category 没进 GROUP BY，SQLite 允许这种写法（bare column），取值是组里任意一行；MySQL 开了 ONLY_FULL_GROUP_BY、PostgreSQL 默认都会报错。同一句 SQL，在开发机上是「能跑」，上线就是事故。

现象四：过滤条件放错层，汇总数被改小。想「只看总额超过 2000 的店」，写成 `WHERE SUM(price) > 2000` 直接报 misuse of aggregate，因为 WHERE 在分组前执行，那时还没有 SUM。挪到 HAVING 才对，但很多人是删掉条件了事。

现象五：整数除法悄悄吃掉小数。`SUM(price) / COUNT(*)` 两边都是整数，SQLite 直接截断，1064.28 变成 1064，报表少了几毛，日积月累对不上账。

## 二、原理：它到底怎么运作

聚合函数把「多行」压成「一行」。常用的五个是 COUNT、SUM、AVG、MIN、MAX。它们的共同点是忽略 NULL，只有一个例外：COUNT(*) 数的是行，根本不看列。这条规则带来三个后果：AVG 的分母不是总行数；SUM 在全是 NULL 时返回 NULL 而不是 0；COUNT(col) 恒小于等于 COUNT(*)。

COUNT 有三种口径，必须分开记：COUNT(*) 数行，包括所有列都为 NULL 的行；COUNT(col) 数 col 非 NULL 的行；COUNT(DISTINCT col) 数不同的非 NULL 值。另外两个写法要分清：`COUNT(1)` 与 `COUNT(*)` 等价，因为常量 1 永远非空；`COUNT(NULL)` 恒为 0，因为参数本身就是 NULL。多列去重时，SQLite 不支持 `COUNT(DISTINCT a, b)`，MySQL 支持，PostgreSQL 要用行构造 `COUNT(DISTINCT (a, b))`；跨库写法是把两列拼成一个字符串再去重，注意拼接符要选不会出现在数据里的。

GROUP BY 的语义是：按键把行分堆，每堆产出一行。SELECT 列表里只能出现「分组键」和「聚合函数」，因为其他列在一堆里有多个值，数据库无法知道你要哪一个。SQLite 不强制这条规则，它从组里随便挑一行给你（官方叫 bare column）；MySQL 8 默认开启 ONLY_FULL_GROUP_BY 会报错；PostgreSQL 也报错。标准 SQL 里这种写法非法，SQLite 的宽容是方言，不是可以依赖的行为。

NULL 在分组里自成一桶：所有 NULL 归到同一组，因为 GROUP BY 认为 NULL 彼此相等。这和 `=` 的语义相反，却是分组需要的行为——否则每个 NULL 都会变成独立的一组，组数爆炸。

WHERE 与 HAVING 的分工由执行顺序决定。WHERE 在分组前筛行，能用索引、能减少参与聚合的数据量；HAVING 在分组后筛组，参数是聚合结果。HAVING 里也可以写非聚合列（SQLite、MySQL 允许），但语义含糊，应该避免。没有 GROUP BY 时，整张表是一个组，HAVING 仍然生效——条件不满足就返回 0 行，这个空结果容易被误读成「表里没数据」。

聚合的物理代价在于分组。数据库通常要建临时结构：能利用分组键上的索引时，按索引顺序扫一遍、边扫边聚合；不能利用时，要把全部行读进来排序或建哈希表，内存不够还会落盘。这也是「按时间分组的大报表很慢」的根源——扫描量和分组数都大。SQLite 里可以用 `EXPLAIN QUERY PLAN` 看有没有 `USE TEMP B-TREE FOR GROUP BY`，有这一行就说明分组不是顺着索引走的。

排序与 TopN：GROUP BY 不保证输出顺序，要顺序必须显式 ORDER BY，而且可以按聚合结果排。TopN 就是 ORDER BY 加 LIMIT；注意并列值，`LIMIT 2` 在第三、第四名同额时会随机砍掉一个，要可复现就补唯一键做决胜。

最后是类型。SQLite 的 `/` 在两个整数之间做整除，向零截断，`SUM(int_col) / COUNT(*)` 正是这种情况；要小数就把任一边变浮点（`* 1.0` 或 CAST）。MySQL 的 `/` 总是返回小数，整除要用 DIV；PostgreSQL 的整数除法同样截断。同一句 SQL 在三个库里结果不同，写报表时要显式转换。

## 三、代码逐行

示例表刻意留了两处 NULL：`price` 待定、`category` 未分类，用来观察聚合怎么处理空值。

`CREATE TABLE items (... category TEXT, qty INTEGER, price INTEGER)`：三列都允许 NULL。允许 NULL 不是「随便」，是为了演示口径差异；真实表里能用 `NOT NULL DEFAULT` 就用，把空值挡在写入侧。

`COUNT(*) AS rows_all`：数行，结果是 7。它是唯一不看列的聚合，也是唯一把「整行都空」算进去的计数。

`COUNT(price)`：结果是 6。`price` 为 NULL 的第 2 行不计。这是「有价格的商品数」，不是「商品数」，两个概念在报表里经常被混用。

`COUNT(DISTINCT category)`：结果是 2。DISTINCT 先去重再数，NULL 被忽略，所以 tea、cake 两类，NULL 不算一类。

`SUM(price) / COUNT(*) AS int_avg`：7450 除以 7，两个整数相除截断成 1064。这个数既不是「有价商品均价」（1241.67），也不是「按总行数平均」（1064.29），它是一个错误的混合口径。

`ROUND(SUM(price) * 1.0 / COUNT(*), 2)`：`* 1.0` 把整数变成浮点，除法才保留小数，ROUND 再保留两位。SQLite 的 ROUND 在 .5 上向远离零的方向进位，和银行家舍入不同。

`GROUP BY shop`：按店铺分组，每组一行。这里 GROUP BY 的列和 SELECT 的列一致，所以没有歧义。

`WHERE price IS NOT NULL GROUP BY shop HAVING SUM(price) > 2000`：三步顺序不能换——WHERE 先去掉价格为 NULL 的行（7 行变 6 行），GROUP BY 再分三组，HAVING 最后丢掉总额不足的 C 店。把 `price IS NOT NULL` 挪到 HAVING 会报错或语义错乱，因为那时行已经压成组了。

`SELECT shop, SUM(price) FROM items WHERE price > 900 GROUP BY shop` 与 `GROUP BY shop HAVING SUM(price) > 2000`：前者先砍掉 500 那行再求和（A 2980、B 1990、C 1980），后者先算完整总额再筛组（A 2980、B 2490）。同一个「2000」写在不同层，结果完全不同。

`SELECT COUNT(*) FROM items HAVING COUNT(*) > 100`：没有 GROUP BY，整表一组，条件不成立返回 0 行。它不报错，只是空结果，容易被当成「表是空的」。

`COALESCE(category, '未分类') AS category ... GROUP BY COALESCE(category, '未分类')`：先归一空值再分组和展示。SELECT 和 GROUP BY 必须用同一个表达式；SQLite 允许只写别名，但换库会挂。

`ORDER BY total DESC LIMIT 2`：A 店 2980、B 店 2490，差距明显，不存在并列。如果两家都是 2490，谁进前二就取决于执行计划，要给 ORDER BY 补上 shop 之类的唯一键，报表才能复现。

`SELECT shop, category, SUM(price) ... GROUP BY shop`：故意漏掉 category。SQLite 不报错，取组内任意一行，输出看起来像「A 店只有 tea」，其实 A 店也有 cake。这种结果比报错更危险。


## 完整示例代码

```sql
-- sql-02 完整示例：COUNT 的三种口径、GROUP BY、WHERE 与 HAVING、NULL 分组
-- 运行环境：SQLite / sql.js。MySQL、PostgreSQL 的差异见标注。

DROP TABLE IF EXISTS items;
CREATE TABLE items (
  id       INTEGER PRIMARY KEY,
  shop     TEXT NOT NULL,
  category TEXT,              -- NULL 表示未分类
  qty      INTEGER,           -- 允许 NULL：赠品可能没填数量
  price    INTEGER            -- 单价，单位分；NULL 表示价格待定
);

INSERT INTO items (id, shop, category, qty, price) VALUES
  (1, 'A', 'tea',  3,    1990),
  (2, 'A', 'tea',  2,    NULL),
  (3, 'A', 'cake', 5,    990),
  (4, 'B', 'tea',  1,    1990),
  (5, 'B', NULL,   4,    500),
  (6, 'C', 'cake', 2,    990),
  (7, 'C', 'cake', NULL, 990);

-- ① 三种 COUNT 不是一回事：数行、数非 NULL、数不同值
SELECT COUNT(*)                  AS rows_all,   -- 7：数行
       COUNT(price)              AS with_price, -- 6：price 为 NULL 的那行不计
       COUNT(category)           AS with_cat,   -- 6
       COUNT(DISTINCT category)  AS kinds       -- 2：NULL 不算一类
FROM items;

-- ② SUM / AVG 忽略 NULL，AVG 的分母是「非 NULL 行数」，不是总行数
SELECT SUM(price)             AS total,     -- 7450
       ROUND(AVG(price), 2)   AS avg_price, -- 1241.67（7450 / 6）
       SUM(price) / COUNT(*)  AS int_avg    -- 1064：两边都是整数，除法直接截断
FROM items;

-- ③ 想按「所有行」求平均，得先把一边变成浮点
SELECT ROUND(SUM(price) * 1.0 / COUNT(*), 2) AS avg_all_rows
FROM items;  -- 1064.29（7450 / 7）

-- ④ GROUP BY：先按键分组，再在每组内做聚合
SELECT shop, COUNT(*) AS n, SUM(price) AS total
FROM items
GROUP BY shop
ORDER BY total DESC;
-- A|3|2980  ->  B|2|2490  ->  C|2|1980

-- ⑤ NULL 自己算一组：未分类的商品不会消失，而是落进一个 category 为 NULL 的组
SELECT category, COUNT(*) AS n
FROM items
GROUP BY category
ORDER BY n DESC, category;
-- cake|3  ->  tea|3  ->  NULL|1

-- ⑥ WHERE 在分组前筛「行」，HAVING 在分组后筛「组」
SELECT shop, COUNT(*) AS n, SUM(price) AS total
FROM items
WHERE price IS NOT NULL        -- 先去掉价格待定的行，再参与分组
GROUP BY shop
HAVING SUM(price) > 2000       -- 再丢掉总额不够的组
ORDER BY total DESC;
-- A|2|2980  ->  B|2|2490

-- ⑦ 同一个条件放在不同层，结果完全不同
SELECT shop, SUM(price) AS kept_rows FROM items WHERE price > 900 GROUP BY shop;  -- A|2980, B|1990, C|1980
SELECT shop, SUM(price) AS kept_groups FROM items GROUP BY shop HAVING SUM(price) > 2000;  -- A|2980, B|2490

-- ⑧ 没有 GROUP BY 的 HAVING：整张表算一个组，不满足就返回 0 行
SELECT COUNT(*) FROM items HAVING COUNT(*) > 100;   -- 0 行，不是「没数据」

-- ⑨ 分组后排序取 TopN：ORDER BY 可以直接引用聚合结果
SELECT shop, SUM(price) AS total
FROM items
GROUP BY shop
ORDER BY total DESC
LIMIT 2;   -- A、B

-- ⑩ NULL 组在展示前换成可读标签，分组表达式要和 SELECT 保持一致
SELECT COALESCE(category, '未分类') AS category, COUNT(*) AS n
FROM items
GROUP BY COALESCE(category, '未分类')
ORDER BY n DESC, category;
-- cake|3  ->  tea|3  ->  未分类|1

-- ⑪ SQLite 允许 SELECT 出现没写进 GROUP BY 的列（bare column），值取自组内任意一行。
--    MySQL 开了 ONLY_FULL_GROUP_BY（8.0 默认）、PostgreSQL 默认都会直接报错。
SELECT shop, category, SUM(price) AS total
FROM items
GROUP BY shop;
-- 第一行形如 A|tea|2980，category 具体是组里哪一行不确定，不能依赖
```

## 四、三个常见误区

### 误区一：用 COUNT(*) 判断「有多少条有效数据」

现象：优惠券发放数、实名认证数虚高。为什么错：COUNT(*) 数行，包含所有 NULL 行；要数「有值的」必须 COUNT(col)。正确做法：明确口径——行数用 COUNT(*)，有效值用 COUNT(col)，去重值用 COUNT(DISTINCT col)，并在报表字段名里写清楚是哪种。

### 误区二：过滤条件写在 HAVING 里

现象：查询变慢，或者报 misuse of aggregate。为什么错：HAVING 在分组后执行，先聚合再丢弃，白白算了一遍；而且 HAVING 里写非聚合的行条件在部分库不合法。正确做法：行级条件放 WHERE，组级条件放 HAVING；两者都要时先用 WHERE 把数据量压下来。

### 误区三：以为 AVG 的分母是总行数

现象：平均分、客单价、转化率算出来和业务对不上。为什么错：AVG(col) 等价于 SUM(col) / COUNT(col)，分母是非 NULL 行数；空值被忽略，同时也不在分母里。正确做法：先定业务口径——「所有订单的平均金额」要 `AVG(COALESCE(amount, 0))`，「有金额订单的平均」才直接用 AVG，两个数都要在文档里写清楚。

## 五、边界与代价

GROUP BY 的组数很多时（比如按用户 ID 分组、上百万用户），内存里的哈希表会很大，MySQL 会落盘、PostgreSQL 会切到外部排序，查询从秒级掉到分钟级。反例：给运营做「每个用户的累计消费」，直接在明细表上 GROUP BY user_id，数据量大时应该预聚合到日表，或者按时间分片。

COUNT(DISTINCT) 在大数据量上代价高：它要去重，通常需要排序或哈希，无法只靠索引前缀完成。MySQL 会建临时表，PostgreSQL 要排序。能接受近似值时用 HyperLogLog 一类方案，不能接受就要控制扫描范围。

聚合查询经常和「明细」一起要：既想看每个店的总额，又想看每笔订单。GROUP BY 之后明细就没了，要么查两次，要么用窗口函数；不要用 GROUP_CONCAT 把明细拼成字符串再在应用层拆——那既慢又脆，还受长度限制。

HAVING 里的聚合不能走索引：即使 `price` 上有索引也没用，因为要先聚合。想加速「总额超过阈值」的查询，可以把汇总结果物化成表定时更新。

窗口函数是「既要分组又要明细」的正解，但在换过去之前先看数据量：明细几十万行时，窗口函数自己也要排序，未必比查两次快，先测再改。

还有 NULL 的边界：SUM 全为 NULL 时返回 NULL，前端拿到 null 会崩，用 `COALESCE(SUM(x), 0)` 兜底；COUNT 永远返回数字，不会 NULL。分组键为 NULL 的组也需要单独处理，否则报表里会出现一个没有名字的行。

## 六、动手任务

建 `sales(id, shop, category, qty, price)`，`category` 与 `price` 允许 NULL，插 8 行，至少两行 price 为 NULL、一行 category 为 NULL。完成四件事：

1. 一条 SQL 同时输出 COUNT(*)、COUNT(price)、COUNT(DISTINCT category)，并解释三个数的差；
2. 按 shop 分组求总额和「按行数平均」，再把平均改成正确的浮点除法，确认两个数字的差异；
3. 用 WHERE 过滤掉 price 为 NULL 的行后求每组总额，再改成不过滤、用 HAVING 筛组，写出两组结果并说明为什么不同；
4. 找出总额最高的两个店，要求并列时按 shop 名排序，结果可复现。

验证方式：每步先手算预期值，再跑 SQL 对照；最后把 `price` 全部置为 NULL 再跑一次，观察 SUM 和 AVG 返回什么，把实际返回值记下来。

## 七、一句话总结

- COUNT(*) 数行，COUNT(col) 数非空，COUNT(DISTINCT col) 数非空且不重复。
- 聚合忽略 NULL，AVG 的分母是非 NULL 行数，SUM 全空时返回 NULL 而不是 0。
- WHERE 在分组前筛行，HAVING 在分组后筛组，行级条件放错层会算错。
- GROUP BY 后 SELECT 只能出现分组键和聚合，SQLite 的 bare column 是方言不是标准。
- 分组结果不保证有序，TopN 必须显式 ORDER BY 并补唯一键打破并列。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/sql)
- 🧭 章节导航：[← 上一篇：01 · SELECT 与 WHERE](/blog/posts/sql-roadmap-01-select-and-where/) ｜ [路线目录](/blog/sql-roadmap/) ｜ [下一篇：03 · JOIN：把两张表连起来 →](/blog/posts/sql-roadmap-03-joins-in-depth/)
