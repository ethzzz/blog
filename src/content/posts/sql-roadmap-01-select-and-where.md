---
title: "01 · SELECT 与 WHERE"
published: 2026-12-12T09:30:00+08:00
description: "现象一：后台「待处理订单」列表比实际少一半。"
tags: ["SQL", "入门", "学习路线"]
category: "SQL学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[SQL 与数据库实战](/blog/sql-roadmap/) · 阶段 1（入门）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/sql)。

## 一、先看一个会出事的场景

现象一：后台「待处理订单」列表比实际少一半。

```sql
SELECT id, status FROM orders WHERE status <> 'paid';
```

运营反馈：明明有一批订单没付款，列表里却没有。查库发现那批订单的 `status` 是 `NULL`——数据迁移时新加的列没回填。`NULL <> 'paid'` 的结果不是 TRUE，而是 UNKNOWN，WHERE 只把 TRUE 的行留下，UNKNOWN 和 FALSE 一样被丢掉。更让人误判的是另一句：`WHERE status = NULL` 永远返回 0 行，有人据此得出「没有异常订单」的结论，其实这条 SQL 本身就不可能成立。

现象二：三月对账少了一笔。

```sql
SELECT COUNT(*) FROM orders
WHERE paid_at BETWEEN '2026-03-01' AND '2026-03-31';
```

3 月 31 日 23:50 支付的订单没被算进去。`paid_at` 是文本时间，字符串比较里 `'2026-03-31 23:50:00'` 大于 `'2026-03-31'`，BETWEEN 的上界把它排除在外。财务那边差一笔，开发这边 SQL 看起来毫无问题。

现象三：翻页时同一条记录出现两次，另一条从头到尾没出现。列表按 `amount DESC` 排序，`LIMIT 10 OFFSET 20` 取第三页。金额相同的行之间数据库没有义务保持顺序，两次查询可以给出不同的排列，于是翻页像洗牌。

现象四：`SELECT *` 的接口在某次加列后字段错位。后端把结果按列位置塞进数组，前端按名字取；加了一列之后所有下标平移，页面上的「金额」显示成了「状态」。

这四个现象对应本课四件事：WHERE 在什么阶段执行、NULL 如何参与判断、范围条件怎么写才不漏、结果顺序由谁保证。

## 二、原理：它到底怎么运作

SQL 是声明式的：你描述「要什么」，优化器决定「怎么取」。但语义上有一条固定的逻辑执行顺序，理解它是排查这类问题的钥匙：

FROM（含 JOIN）→ WHERE → GROUP BY → HAVING → SELECT（计算表达式、起别名）→ DISTINCT → ORDER BY → LIMIT/OFFSET。

这条顺序解释了三件事。第一，WHERE 执行时 SELECT 还没算，所以标准 SQL 不允许 WHERE 引用 SELECT 里起的别名；SQLite 允许是方言扩展，MySQL 8 和 PostgreSQL 都会报 Unknown column。第二，WHERE 看不到聚合结果，过滤分组后的汇总值必须用 HAVING。第三，ORDER BY 在 SELECT 之后，所以它能用别名，也能用聚合函数。

NULL 不是值，是「未知」的标记。任何值与 NULL 做算术得到 NULL，做比较得到 UNKNOWN。三值逻辑里，WHERE 只放行 TRUE，UNKNOWN 与 FALSE 一样被过滤。AND/OR 的规则要记牢：UNKNOWN AND FALSE 是 FALSE，UNKNOWN AND TRUE 是 UNKNOWN，UNKNOWN OR TRUE 是 TRUE，UNKNOWN OR FALSE 是 UNKNOWN，NOT UNKNOWN 还是 UNKNOWN。这解释了为什么 `status <> 'paid'` 漏掉 NULL 行，而 `status <> 'paid' OR status IS NULL` 能补回来。判断空值只能用 `IS NULL` / `IS NOT NULL`，或者用 `COALESCE(col, '默认值')` 先归一。

同一条规则也管着约束：CHECK 只在结果为 FALSE 时拒绝写入，UNKNOWN 算通过。所以 `CHECK (amount > 0)` 挡不住 amount 为 NULL 的行，要写成 `CHECK (amount IS NOT NULL AND amount > 0)`，否则「非负」的约束在空值面前形同虚设。

有个容易忽略的细节：`=` 认为 NULL 不等于 NULL，但 GROUP BY 和 DISTINCT 认为所有 NULL 属于同一组。所以按可能为空的列分组时，NULL 会自成一桶，不会散开；而用 `=` 去匹配它永远匹配不到。这不是矛盾，是两套语义：比较是「值相等」，分组是「归堆」。

几类条件各有边界。LIKE 里 `%` 匹配任意长度（包括 0 个字符），`_` 匹配恰好一个字符，要匹配字面量得用 ESCAPE 声明转义符；前导 `%` 让 B 树索引失效，只能全表扫。IN 是若干等值的并集，`x IN (1, 2, NULL)` 在 x 不等于 1、2 时得到 UNKNOWN；子查询里出现 NULL 时 `NOT IN` 会整体失效，而 `NOT EXISTS` 只有真/假两值，不受影响。BETWEEN 是闭区间，两个端点都含在内，用在时间列上还会遇到「当天剩余时段」的坑。EXISTS 关心子查询有没有行，不关心取回什么列，所以 `SELECT 1` 是惯例。

排序和分页是另一个独立话题。ORDER BY 的比较遵循列的排序规则（collation），文本大小写、重音、NULL 的位置都由它决定：SQLite 和 MySQL 升序把 NULL 排最前，PostgreSQL 排最后；SQLite 3.30+ 支持显式 `NULLS FIRST/LAST`。更关键的是，ORDER BY 只保证你写的那些键有序，键相同的行之间顺序未定义。分页要稳定，排序键必须构成全序——通常补上主键。LIMIT/OFFSET 的代价也会随页码增长：数据库要先产生并丢弃前 OFFSET 行，翻到第一万页时它真的扫了一万页。

最后是投影。SELECT 列表决定返回哪些列、什么顺序。`SELECT *` 把表结构暴露给调用方：加列、删列、改列序都会改变结果形状；JOIN 时同名列还会在按列名转对象的驱动里互相覆盖。显式列清单让接口契约稳定，也让优化器有机会只用索引就返回数据。

## 三、代码逐行

示例先建了一张允许 `status` 和 `paid_at` 为 NULL 的订单表，七行数据刻意制造了并列金额、跨月时间和空状态。

`status TEXT`（建表处）：不写 NOT NULL，是为了复现真实的历史数据。代价是每条查询都要考虑 NULL；如果业务上「必须有状态」，应该写成 `NOT NULL DEFAULT 'pending'`，把问题挡在写入侧。

`amount INTEGER NOT NULL`：金额以分为单位存整数。SQLite 的 REAL 是 IEEE 754 双精度，累加会出小数误差；换成 NUMERIC 也只是尽量精确。金额、库存、积分这类要逐分对上的值，用整数最小单位是通用做法。

`amount / 100.0 AS yuan`：除以浮点字面量，结果才是小数；写成 `amount / 100` 会走整数除法，49.9 变成 49。别名 `yuan` 只在 SELECT 之后存在，所以同层的 WHERE 里引用它会报错（SQLite 放行，属于方言）。

`WHERE status = NULL`：这行是故意写错的示范。它不报错、不警告，只是永远返回 0 行。数据库不会替你把 `= NULL` 改写成 `IS NULL`；PostgreSQL 会提示改用 IS NULL，SQLite 和 MySQL 静默返回空集。

`WHERE status <> 'paid' OR status IS NULL`：把「不等于」和「未知」两段显式并起来。注意不能简化成 `NOT (status = 'paid')`，NOT UNKNOWN 仍是 UNKNOWN。

`WHERE status NOT IN (SELECT status FROM orders WHERE id = 4)`：子查询取出的那一行状态是 NULL，于是 `NOT IN` 对每一行都算不出 TRUE，结果 0 行。改成 `NOT EXISTS` 就正常——它只问「有没有这样的行」。

`WHERE paid_at BETWEEN ... AND '2026-03-31'` 与后面的 `>= ... AND < '2026-04-01'`：前者把 3 月 31 日 23:50 排除，后者包含。时间范围统一用半开区间，能避开「月末最后一天算不算」和「带不带毫秒」两类争论。

`ORDER BY paid_at IS NULL, paid_at, id`：先按「是不是空」排一列（空为 1，非空为 0），空值就被统一推到后面，再按值、按主键排。这个写法在 SQLite、MySQL、PostgreSQL 上行为一致，比记各家 NULL 默认位置可靠。

`ORDER BY amount DESC LIMIT 2 OFFSET 2` 与 `ORDER BY amount DESC, id DESC`：前者在金额并列时结果不确定，后者用主键打破平局，成为全序。分页接口必须用后者。

`WHERE amount < 2990 OR (amount = 2990 AND id < 2)`：键集分页的游标条件，对应「上一页最后一行是 (2990, 2)」。它不需要 OFFSET，翻到第几页都只扫一页的数据。


## 完整示例代码

```sql
-- sql-01 完整示例：逻辑执行顺序、NULL 三值逻辑、LIKE / BETWEEN 边界、稳定分页
-- 运行环境：SQLite / sql.js。涉及 MySQL、PostgreSQL 的差异已在下文标注。
-- 每条语句后面注释的是预期结果，「行序」就是结果顺序。

DROP TABLE IF EXISTS orders;
CREATE TABLE orders (
  id      INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  status  TEXT,               -- 允许 NULL：历史订单可能没回填状态
  amount  INTEGER NOT NULL,   -- 单位是分。金额用整数，别用浮点
  paid_at TEXT                -- 'YYYY-MM-DD HH:MM:SS'，未支付是 NULL
);

INSERT INTO orders (id, user_id, status, amount, paid_at) VALUES
  (1, 101, 'paid',    1990, '2026-03-01 09:10:00'),
  (2, 101, 'paid',    2990, '2026-03-31 23:50:00'),
  (3, 102, 'refund',   990, '2026-03-15 12:00:00'),
  (4, 102, NULL,      1590, NULL),
  (5, 103, 'paid',    4990, '2026-04-01 00:05:00'),
  (6, 104, 'pending',  890, NULL),
  (7, 105, 'paid',    1990, '2026-04-02 08:00:00');

-- ① WHERE 在执行顺序上早于 SELECT，标准 SQL 不允许 WHERE 引用 SELECT 的别名。
--    SQLite 允许这种写法（方言扩展）。MySQL 8 和 PostgreSQL 会报 Unknown column。
SELECT id, amount, amount / 100.0 AS yuan
FROM orders
WHERE status = 'paid'
ORDER BY amount DESC, id ASC;
-- 结果：5|4990|49.9  ->  2|2990|29.9  ->  1|1990|19.9  ->  7|1990|19.9

-- ② NULL 参与任何比较都得到 UNKNOWN，WHERE 只放行 TRUE，所以下面是 0 行。
SELECT COUNT(*) FROM orders WHERE status = NULL;       -- 0
SELECT COUNT(*) FROM orders WHERE status = 'paid';     -- 4
SELECT COUNT(*) FROM orders WHERE status <> 'paid';    -- 2（refund、pending；NULL 那行不算）
SELECT COUNT(*) FROM orders WHERE status IS NULL;      -- 1
-- 要把「没填状态」也算进「非 paid」，必须显式补一条
SELECT COUNT(*) FROM orders WHERE status <> 'paid' OR status IS NULL;   -- 3

-- ③ NOT IN 的子查询里只要有一个 NULL，整个条件恒为 UNKNOWN，一行都查不到
SELECT COUNT(*) FROM orders WHERE status NOT IN (SELECT status FROM orders WHERE id = 4);  -- 0
-- EXISTS 只有真 / 假两种结果，不受 NULL 影响
SELECT COUNT(*) FROM orders o
WHERE NOT EXISTS (
  SELECT 1 FROM orders x WHERE x.user_id = o.user_id AND x.status = 'refund'
);
-- 5（用户 102 的两笔 3、4 被排除，剩下 1、2、5、6、7）

-- ④ BETWEEN 是闭区间，但文本时间 '2026-03-31 23:50:00' 大于 '2026-03-31'，会被漏掉
SELECT COUNT(*) FROM orders WHERE paid_at BETWEEN '2026-03-01' AND '2026-03-31';  -- 2
-- 半开区间 [起, 次日) 才是时间范围唯一稳妥的写法
SELECT COUNT(*) FROM orders WHERE paid_at >= '2026-03-01' AND paid_at < '2026-04-01';  -- 3

-- ⑤ LIKE：% 匹配任意长度（含 0 个字符），_ 匹配恰好一个字符
SELECT id FROM orders WHERE status LIKE 'pa%';   -- 1、2、5、7
SELECT id FROM orders WHERE status LIKE 'p_';    -- 0 行（paid 有 4 个字符）
-- SQLite 的 LIKE 对 ASCII 默认不区分大小写。PostgreSQL 区分大小写（忽略用 ILIKE）
-- MySQL 看列的排序规则，utf8mb4_general_ci 才不区分。

-- ⑥ 升序时 NULL 的位置：SQLite 与 MySQL 排最前，PostgreSQL 排最后
--    跨库写法是先按 IS NULL 排一列，再按值排
SELECT id, paid_at FROM orders ORDER BY paid_at IS NULL, paid_at, id;
-- 1、3、2、5、7 然后才是 4、6

-- ⑦ 分页：排序键不唯一时，OFFSET 翻页会重复或漏行
SELECT id, amount FROM orders ORDER BY amount DESC LIMIT 2 OFFSET 2;  -- 1、7，但并列行的先后不保证
-- 补上唯一列做决胜键，排序才是全序，翻页才稳定
SELECT id, amount FROM orders ORDER BY amount DESC, id DESC LIMIT 2 OFFSET 2;  -- 7、1
-- 键集分页：记住上一页最后一行 (2990, 2)，下一页从它后面接着取
SELECT id, amount FROM orders
WHERE amount < 2990 OR (amount = 2990 AND id < 2)
ORDER BY amount DESC, id DESC LIMIT 2;   -- 7、1

-- ⑧ 显式列清单：只取要用的列，接口字段不会随建表语句变动而漂移
SELECT id, amount, paid_at
FROM orders
WHERE amount >= 1990
ORDER BY amount DESC, id ASC;
-- 5、2、1、7
```

## 四、三个常见误区

### 误区一：用 `=` 或 `<>` 处理可能为空的列

现象：`WHERE status = NULL` 查不到数据，`WHERE status <> 'paid'` 漏掉未回填的行。为什么错：NULL 表示未知，与任何值比较都得到 UNKNOWN，WHERE 只保留 TRUE。正确做法：判空用 `IS NULL` / `IS NOT NULL`；要「不等于且包含空」，写 `col <> 'x' OR col IS NULL`，或者在建表时用 `NOT NULL DEFAULT` 消灭空值。

### 误区二：时间范围用 BETWEEN

现象：3 月 31 日晚上的订单没算进三月。为什么错：BETWEEN 是闭区间，上界 `'2026-03-31'` 小于 `'2026-03-31 23:50:00'`，而时间列实际带时分秒。正确做法：`>= 起 AND < 次日零点`；如果列确实是 DATE 类型、只到天，用 BETWEEN 也可以，但要确认类型和精度。

### 误区三：以为 ORDER BY 之后顺序就固定了

现象：翻页重复、导出两次结果不一样、测试偶尔挂。为什么错：ORDER BY 只对写出的键排序，键相同的行顺序由执行计划决定，加索引、换版本、并行扫描都会变。正确做法：排序键里补上唯一列（通常是主键），翻页用「排序键 + 主键」的键集游标；导出、对账这类要求可复现的场景，必须保证全序。

## 五、边界与代价

索引不是万能的：在列上套函数（`WHERE date(paid_at) = '2026-03-01'`）、用前导 `%` 的 LIKE、用 `OR` 连接不同列，都可能让索引失效退化成全表扫。反例：一张十万行的订单表，`WHERE status = 'paid'` 如果 paid 占 95%，走索引反而更慢——优化器会选全表扫，这是对的，不要硬加 hint。

`LIKE '%关键字%'` 在数据量大时是灾难，它无法用 B 树索引；需要模糊搜索就上全文索引（SQLite 的 FTS5、MySQL 的 FULLTEXT、PostgreSQL 的 pg_trgm 或 GIN），而不是给普通索引加 `%`。

如果确实要按函数结果过滤（比如按天统计），可以建表达式索引：SQLite 和 PostgreSQL 都支持 `CREATE INDEX ... ON orders(date(paid_at))`，MySQL 8.0.13+ 用函数索引。没有这层支持时，把计算列单独存出来，别让每条查询都在列上套函数。

OFFSET 分页的成本随页码线性增长，深分页要么改键集分页，要么接受慢。键集分页的代价是不能跳页、不能显示总页数，产品上要配合「加载更多」。

`SELECT *` 在宽表上会多读几十列，IO 和网络都浪费；更隐蔽的是它让覆盖索引失效——本来只读索引就能返回的查询，因为要取全部列不得不回表。

还有一类边界是语义上的：WHERE 里的条件越多，优化器可选的执行路径越少，过度防御式的 `AND 1=1`、动态拼出来的十几个条件，可能让执行计划变差。条件该由业务保证的，就别都塞进 SQL。

## 六、动手任务

建一张 `events(id, user_id, kind, created_at)`，`kind` 允许 NULL，插入至少 8 行，其中两行 `kind` 为 NULL、两行 `created_at` 在同一天的不同时刻。然后完成四件事，把结果写进注释：

1. 查出「kind 不是 login」的全部行，要求包含 NULL 行，写出两种写法并对比行数；
2. 统计 2026-03-31 当天的行数，先用 BETWEEN 写一遍，再用半开区间写一遍，解释差在哪；
3. 按 `created_at DESC` 分页，每页 3 行，取第二页；再把排序改成 `created_at DESC, id DESC`，确认结果稳定；
4. 给 `kind` 建索引，用 `EXPLAIN QUERY PLAN` 看 `WHERE kind LIKE '%log%'` 和 `WHERE kind = 'login'` 的计划差异。

验证方式：每问都先写出预期行数，再跑 SQL 对照；不一致就回到第二节的执行顺序里找原因。做完之后把 `kind` 改成 `NOT NULL DEFAULT 'unknown'`，重跑第一问，观察 SQL 能不能简化。

## 七、一句话总结

- WHERE 在 SELECT 之前执行，只放行 TRUE，UNKNOWN 和 FALSE 一样被丢掉。
- NULL 只能用 `IS NULL` 判断，`= NULL` 永远不成立，`NOT IN` 遇到 NULL 整体失效。
- 时间范围用半开区间 `>= 起 AND < 次日`，BETWEEN 的闭区间会漏掉末尾时段。
- 分页要稳定，排序键必须补上唯一列；深分页用键集游标代替 OFFSET。
- 写显式列清单而不是 `SELECT *`，既稳住接口契约，也给覆盖索引留机会。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/sql)
- 🧭 章节导航：[← 返回总览：SQL 与数据库实战总览](/blog/posts/sql-roadmap-00-overview/) ｜ [路线目录](/blog/sql-roadmap/) ｜ [下一篇：02 · 聚合函数与 GROUP BY →](/blog/posts/sql-roadmap-02-aggregation-and-group-by/)
