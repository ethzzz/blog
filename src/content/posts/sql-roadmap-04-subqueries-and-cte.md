---
title: "04 · 子查询与 CTE：把复杂查询拆开"
published: 2026-12-12T11:00:00+08:00
description: "运营要一份「从来没下过单的客户」名单，SQL 写得很直白："
tags: ["SQL", "进阶", "学习路线"]
category: "SQL学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[SQL 与数据库实战](/blog/sql-roadmap/) · 阶段 2（进阶）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/sql)。

## 一、先看一个会出事的场景

运营要一份「从来没下过单的客户」名单，SQL 写得很直白：

```sql
SELECT id, name FROM customers
WHERE id NOT IN (SELECT customer_id FROM orders);
```

表里 3 个客户、4 张订单，其中一张是游客下单，`customer_id` 为 NULL。这条语句返回 0 行。名单不是真的为空：`id NOT IN (1, 2, NULL)` 展开是 `id <> 1 AND id <> 2 AND id <> NULL`，任何值与 NULL 比较都得到 UNKNOWN，而 AND 只要有一个 UNKNOWN，整体就不为 TRUE。把同一句改成 `NOT EXISTS`，数据和表结构都不动，立刻返回「沉香」。

第二个现场是性能。下面这句「每个客户的订单数」在测试库 2000 个客户时只要 0.01 秒：

```sql
SELECT c.name,
       (SELECT COUNT(*) FROM orders o WHERE o.customer_id = c.id) AS cnt
FROM customers c;
```

上线后客户 20 万、订单 500 万，接口直接超时。它不是「先算一次子查询再连接」，而是外层每取一行就把内层执行一遍：20 万次乘以每次在内层找匹配行的成本。如果 `orders.customer_id` 上没有索引，每次都是全表扫描，总量级是 20 万 × 500 万。

第三个现场最安静。标量子查询写错、返回了多行时，MySQL 报 `Subquery returns more than 1 row`，PostgreSQL 报 `more than one row returned by a subquery used as an expression`，而 SQLite 不报错，它取第一行继续算。于是报表里每个客户只显示「某一单」的金额，看起来完全正常，错得很隐蔽。

三件事指向同一个知识点：子查询不是「括号里的 SELECT」这么简单，它有不同的求值时机、不同的 NULL 语义，CTE 也不是免费的缓存。这些不清楚，写出来的 SQL 要么静默答错，要么在数据量上来后突然慢两个数量级。

## 二、原理：子查询在哪一步被执行

先按返回形状分三类，形状决定了它能放在哪：

- 标量子查询：一行一列，可以放在 SELECT 列表、WHERE 的比较右侧、函数参数里。
- 表子查询：多行多列，只能出现在 FROM（派生表）、`IN`、`EXISTS` 里。
- 相关子查询：内部引用了外层的列，比如 `o.customer_id = c.id`。它的值依赖外层当前行，不能脱离外层单独求值。

再按「算几次」分两类：

1. 非相关子查询与外层无关，逻辑上只算一次。优化器可能把它算成一张临时表，也可能直接展开进外层。
2. 相关子查询对外层每一行各算一次。语义上就是嵌套循环：外层 N 行、内层单次成本 M，总成本 N×M。有没有索引决定了 M 是「几次页读取」还是「扫完整张表」。

`EXISTS` 和 `IN` 的差别不只是写法。`EXISTS` 只问「有没有匹配行」，内层找到第一条就停，所以内层写 `SELECT 1` 就够了，写 `SELECT *` 不会多取数据，但会让人误以为需要列。`NOT EXISTS` 在优化器里通常变成反连接（anti-join），和外层的过滤一起做。

`IN` 走的是三值逻辑：`x IN (1, NULL)` 在 x 不等于 1 时结果是 UNKNOWN，不会变成 FALSE；`NOT IN` 再取反，仍然是 UNKNOWN。所以只要子查询结果里出现一个 NULL，`NOT IN` 就对所有行都不成立。`IN` 遇到 NULL 只是少匹配，不会让整个条件失效，危害小得多。

CTE（`WITH`）是给子查询起个名字，让主查询只保留最后一步。它有三个必须知道的事实：

- 它不是临时表，也不是优化屏障。名字只是语法上的，执行计划里可能根本不存在「先算 CTE」这一步。
- 是否物化由优化器和版本决定。SQLite 3.35 起可以用 `MATERIALIZED` / `NOT MATERIALIZED` 提示；被引用多次时通常会物化成一张临时表，只引用一次时可能被展开成协程。PostgreSQL 12 之前 CTE 一律物化，是实打实的优化屏障；12 之后默认内联，除非显式写 `MATERIALIZED`。MySQL 8 一般把 CTE 物化。
- 递归 CTE 的结构是「锚点 + 递归步」：锚点产生第一批行，递归步引用 CTE 自己、用上一轮的结果产生新行，`UNION ALL` 把新行并进结果，直到某一轮不再产生新行。必须有能收敛的终止条件；MySQL 有 `cte_max_recursion_depth`（默认 1000）兜底，SQLite 没有这个保险，死循环会一直迭代到内存耗尽。

最后一条与索引有关：在 WHERE 里对列做函数或运算，等于要求数据库先对每一行算出函数值再比较，B 树索引上存的是原始值，没法用来定位。`strftime('%Y', created_at) = '2024'` 只能全表扫描，写成 `created_at >= '2024-01-01' AND created_at < '2025-01-01'` 才能用上索引。这不是优化器的缺陷，而是「索引按值排序，不按函数结果排序」的必然结果（SQLite 从 3.9 起支持表达式索引，但那是另一回事，要专门建）。

## 三、代码逐行

代码分六段，每段只验证一件事。

`PRAGMA foreign_keys = ON;`：SQLite 默认不启用外键约束，这一行才让 `REFERENCES` 真正生效。它必须在每个连接上执行，不是建库时设置一次就永久有效；sql.js 里同样要显式执行。

`customer_id INTEGER REFERENCES customers(id)`：故意允许 NULL，模拟游客下单。就是这一列让后面的 `NOT IN` 失效。现实里「允许为空的外键」非常常见，所以这个坑不是玩具。

`WHERE id NOT IN (SELECT customer_id FROM orders)`：错误示范。子查询返回 `1, 1, 2, NULL`，`NOT IN` 对它逐值比较，遇到 NULL 得到 UNKNOWN。要修有两条路：在子查询里加 `WHERE customer_id IS NOT NULL`，或者换 `NOT EXISTS`。前者要求你记得每一处都加，后者从语义上就不做 NULL 比较，更稳。

`WHERE NOT EXISTS (SELECT 1 FROM orders AS o WHERE o.customer_id = c.id)`：相关子查询，内层引用了外层的 `c.id`。`SELECT 1` 表示「我不关心取什么列，只关心有没有行」。把 `NOT EXISTS` 换成 `NOT IN` 就会退回上一个坑；换成 `LEFT JOIN ... WHERE o.id IS NULL` 也能得到同样结果，但要求连接键非空，可读性也更差。

`(SELECT SUM(o.amount) FROM orders AS o WHERE o.customer_id = c.id) AS total`：标量子查询放在 SELECT 列表里。没有订单时 `SUM` 返回一行 NULL，所以标量子查询仍然合法，结果是 NULL 而不是 0；外层用 `COALESCE(..., 0)` 才能显示 0。另外要记住 SQLite 会静默取多行结果的第一行，所以这类子查询要么保证唯一，要么在子查询里写 `ORDER BY ... LIMIT 1`。

`WITH paid AS (...) SELECT ... LEFT JOIN paid AS p ON p.customer_id = c.id`：CTE 把「按客户汇总」这一步命名，主查询只做连接和补零。注意 `paid` 里已经过滤掉 NULL 客户，`LEFT JOIN` 再保证没下过单的客户不丢。CTE 在这里的作用是可读性：把「聚合」和「连接」分成两段，出错时能单独跑 CTE 看中间结果。

`WITH RECURSIVE tree(...) AS (SELECT ... WHERE manager_id IS NULL UNION ALL SELECT ... FROM employees e JOIN tree t ON e.manager_id = t.id)`：锚点是「没有上级的人」，递归步沿着 `manager_id` 往下找。`depth + 1` 自己维护层级，`path` 用字符串拼出从根到当前节点的路径。`UNION ALL` 不去重，所以图里有环就会无限展开；要防环可以在递归步加 `WHERE t.depth < 10`，或者用 `UNION` 去重（代价是每轮多一次排序，而且只能防完全相同的行，防不住环）。

`WHERE strftime('%Y', created_at) = '2024'` 与 `WHERE created_at >= '2024-01-01' AND created_at < '2025-01-01'`：结果一样，执行方式不同。前者对每行调用 `strftime`，索引用不上；后者是范围查找，在有索引时是两次定位加一段顺序扫描。日期用半开区间还能避开闰年、月末边界的错。


## 完整示例代码

```sql
-- sql-04：子查询、EXISTS、CTE 与递归 CTE（SQLite 3.8.3+ / sql.js）
PRAGMA foreign_keys = ON;

CREATE TABLE customers (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  city TEXT
);

CREATE TABLE orders (
  id          INTEGER PRIMARY KEY,
  customer_id INTEGER REFERENCES customers(id),   -- 允许 NULL：游客下单
  amount      REAL NOT NULL,
  created_at  TEXT NOT NULL                       -- 统一存 'YYYY-MM-DD'
);

CREATE TABLE employees (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  manager_id INTEGER REFERENCES employees(id)
);

INSERT INTO customers (id, name, city) VALUES
  (1, '阿岚', '上海'),
  (2, '柏舟', '北京'),
  (3, '沉香', '广州');

INSERT INTO orders (id, customer_id, amount, created_at) VALUES
  (10, 1,    120.0, '2024-03-01'),
  (11, 1,     80.0, '2024-05-06'),
  (12, 2,    200.0, '2024-06-11'),
  (13, NULL,  50.0, '2024-06-12');   -- 游客单：customer_id 为 NULL

INSERT INTO employees (id, name, manager_id) VALUES
  (1, '总经理',     NULL),
  (2, '技术总监',   1),
  (3, '前端组长',   2),
  (4, '前端工程师', 3),
  (5, '后端工程师', 2);

-- 1) NOT IN 的陷阱：子查询里有一个 NULL，整个条件对所有行都不成立
SELECT '1) NOT IN' AS step, COUNT(*) AS rows_returned
FROM customers
WHERE id NOT IN (SELECT customer_id FROM orders);
-- 结果：rows_returned = 0（直觉上应该是 1）

-- 2) NOT EXISTS：逐行判断有没有匹配，NULL 不参与比较
SELECT '2) NOT EXISTS' AS step, c.id, c.name
FROM customers AS c
WHERE NOT EXISTS (
  SELECT 1 FROM orders AS o WHERE o.customer_id = c.id
);
-- 结果：3 | 沉香

-- 3) 标量子查询：无订单时 SUM 返回 NULL，用 COALESCE 补 0
SELECT '3) scalar' AS step, c.name,
       (SELECT SUM(o.amount) FROM orders AS o
         WHERE o.customer_id = c.id) AS total_raw,
       COALESCE((SELECT SUM(o.amount) FROM orders AS o
                  WHERE o.customer_id = c.id), 0) AS total
FROM customers AS c
ORDER BY c.id;
-- 阿岚 200.0 200.0 / 柏舟 200.0 200.0 / 沉香 NULL 0.0

-- 4) CTE：先聚合再连接，没下过单的客户保留
WITH paid AS (
  SELECT customer_id, SUM(amount) AS total
  FROM orders
  WHERE customer_id IS NOT NULL
  GROUP BY customer_id
)
SELECT '4) cte' AS step, c.name, COALESCE(p.total, 0) AS total
FROM customers AS c
LEFT JOIN paid AS p ON p.customer_id = c.id
ORDER BY total DESC, c.id;
-- 阿岚 200.0 / 柏舟 200.0 / 沉香 0.0

-- 5) 递归 CTE：锚点（没有上级）+ 递归步（沿 manager_id 往下）
WITH RECURSIVE tree(id, name, depth, path) AS (
  SELECT id, name, 0, name
  FROM employees
  WHERE manager_id IS NULL
  UNION ALL
  SELECT e.id, e.name, t.depth + 1, t.path || ' > ' || e.name
  FROM employees AS e
  JOIN tree AS t ON e.manager_id = t.id
)
SELECT '5) recursive' AS step, depth, path
FROM tree
ORDER BY depth, id;
-- 0 总经理
-- 1 总经理 > 技术总监
-- 2 总经理 > 技术总监 > 前端组长
-- 2 总经理 > 技术总监 > 后端工程师
-- 3 总经理 > 技术总监 > 前端组长 > 前端工程师

-- 6) 索引友好写法：对列做函数会让索引用不上
SELECT '6a) function' AS step, COUNT(*) AS n
FROM orders
WHERE strftime('%Y', created_at) = '2024';   -- 每行调用函数，无法定位索引
SELECT '6b) range' AS step, COUNT(*) AS n
FROM orders
WHERE created_at >= '2024-01-01'
  AND created_at <  '2025-01-01';             -- 半开区间，可用索引
-- 两行结果都是 4
```

## 四、三个常见误区

### 误区一：`NOT IN` 可以随手替代 `NOT EXISTS`

现象：子查询里出现 NULL，`NOT IN` 返回空集，看起来像「数据没问题」。为什么错：三值逻辑下 UNKNOWN 不是 FALSE，过滤条件只保留 TRUE 的行。正确做法：默认写 `NOT EXISTS`；非要用 `NOT IN`，就在子查询里显式 `WHERE col IS NOT NULL`，并确认该列在 schema 上有 NOT NULL 约束。

### 误区二：CTE 一定只算一次，可以当缓存

现象：把一段聚合写成 CTE，在主查询里引用两次，以为只算一遍。为什么错：CTE 默认不是物化表，SQLite 和 PostgreSQL 12+ 都可能把它内联，引用两次就可能算两次；反过来，PostgreSQL 12 之前一律物化，本该下推的过滤条件被挡在物化边界外，计划反而更差。正确做法：把 CTE 当「命名」而不是「缓存」；真要只算一次，明确写 `MATERIALIZED`（PG 12+ / SQLite 3.35+）并接受物化成本。

### 误区三：子查询一定比 JOIN 慢

现象：看到子查询就重写成 JOIN，结果计划没变好，可读性还下降了。为什么错：决定成本的是访问路径，不是语法。不相关的 `IN` 子查询可能被改写成半连接；有索引的 `EXISTS` 和 `INNER JOIN` 是一个量级；只有在缺索引、且相关子查询对外层每行都全表扫描时，才会退化成 N×M。正确做法：先看执行计划，再决定改写；改写的目标是让每层都能用上索引，而不是消灭子查询。

## 五、边界与代价

- 递归 CTE 适合层级不深、能收敛的结构（组织树、分类树、BOM）。层级深或图有环时，要么加深度上限，要么在应用层算好物化路径。把百万行、十几层的树每次请求都递归展开，成本比在缓存里存一份树高得多。
- 多层 CTE 会拉低可读性收益的边际：三层以内通常更清楚，五层以上往往说明这段 SQL 该拆成临时表或应用层步骤。
- 相关子查询放在 SELECT 列表里，会对每行执行一次。导出宽表时放大系数是「行数 × 子查询成本」，用 JOIN 加聚合通常更稳。
- SQLite 对多行标量子查询不报错，这是它和 MySQL/PG 最危险的差异之一。跨库迁移时，原本「能跑」的 SQL 可能在新库直接报错，或者反过来在 SQLite 里静默出错。
- 反例：为了「结构清晰」，把一条本来可以下推过滤条件的查询包成 CTE，再在 CTE 外面过滤。在会物化的优化器上，这等于先算全量再筛，代价可能高一个数量级。

## 六、动手任务

用上面的 `customers` / `orders` / `employees` 三张表和同样的数据，完成四步：

1. 先跑 `SELECT COUNT(*) FROM customers WHERE id NOT IN (SELECT customer_id FROM orders);`，确认结果是 0；再改成 `NOT EXISTS`，确认返回沉香这一行。
2. 写一条标量子查询，查「每个客户最近一单的金额」：子查询里用 `ORDER BY created_at DESC LIMIT 1`。预期三行：阿岚 80.0、柏舟 200.0、沉香 NULL。把 `LIMIT 1` 删掉再跑一次，观察 SQLite 是否报错。
3. 在 `orders(customer_id)` 上建索引 `CREATE INDEX idx_orders_customer ON orders(customer_id);`，然后用 `EXPLAIN QUERY PLAN` 对比建索引前后第 2 步的执行计划。
4. 给递归 CTE 加 `WHERE t.depth < 2`，确认输出只剩 depth 0、1、2，并解释为什么这个条件过滤的是递归步而不是最终结果。

验证方式：每一步的预期行数和值都写在上面，跑出来不一致就回到对应小节找原因。

## 七、一句话总结

- `NOT IN` 的子查询里只要有一个 NULL，整个条件对所有行都不成立；默认用 `NOT EXISTS`。
- 非相关子查询逻辑上算一次，相关子查询对外层每行算一次，成本差别在索引。
- CTE 是命名的子查询，不是临时表也不是缓存；是否物化由优化器和版本决定。
- 递归 CTE 必须有能收敛的终止条件，`UNION ALL` 不去重，防不住环。
- WHERE 里对列做函数会让索引失效，改成范围比较或等值比较。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/sql)
- 🧭 章节导航：[← 上一篇：03 · JOIN：把两张表连起来](/blog/posts/sql-roadmap-03-joins-in-depth/) ｜ [路线目录](/blog/sql-roadmap/) ｜ [下一篇：05 · 窗口函数：分组后还想保留明细 →](/blog/posts/sql-roadmap-05-window-functions/)
