---
title: "06 · 索引与执行计划：为什么查询会慢"
published: 2026-12-12T12:00:00+08:00
description: "SELECT id, phone, city FROM users WHERE phone = '13800000042';"
tags: ["SQL", "进阶", "学习路线"]
category: "SQL学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[SQL 与数据库实战](/blog/sql-roadmap/) · 阶段 2（进阶）· 预计 50 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/sql)。

## 一、先看一个会出事的场景

「按手机号查用户」本来 20 毫秒：

```sql
SELECT id, phone, city FROM users WHERE phone = '13800000042';
```

后来为了支持「按手机号后四位搜索」，条件被改成：

```sql
SELECT id, phone, city FROM users WHERE substr(phone, 8) = '0042';
```

表 500 万行，这条查询 4.2 秒。执行计划里是 `SCAN users`——全表扫描。索引 `idx_users_phone` 上存的是完整的手机号，按字符串排序；`substr(phone, 8)` 是每行现算出来的新值，B 树没法按它定位。即使函数结果恰好也有序，数据库也不知道，它只能逐行算、逐行比。

第二个现场是「索引建了但用不上」：

```sql
CREATE INDEX idx_city_created ON users(city, created_at);
SELECT * FROM users WHERE created_at = '2024-03-01';
```

计划还是 `SCAN users`。复合索引先按 `city` 排序、`city` 相同再按 `created_at` 排序，查询只给了 `created_at`，没有 `city` 做前缀，索引的第一层就没法定位。这就是最左前缀：索引 `(a, b, c)` 能服务 `a`、`a,b`、`a,b,c`，不能跳过 `a` 直接用 `b`。

第三个现场最反直觉。一张表上建了 9 个索引，写入 QPS 从 3000 掉到 900。每个 `INSERT` 不只要写表，还要在 9 棵 B 树上各插一个键；每个 `UPDATE` 改了索引列，就要删一个键再插一个键。索引让读变快，代价是写变慢、空间变大、优化器要花更多时间在候选计划里挑。

三个现场对应三个问题：为什么索引用不上、怎么从执行计划看出来、索引的代价到底在哪。

## 二、原理：B+ 树与执行计划

B+ 树是一种多叉平衡树：

- 非叶子节点只存键和子节点指针，不存整行，所以一个 16KB 的页能放几百上千个键，树高通常 3 到 4 层。查一个键最多 3 到 4 次页读取，这就是「索引把 O(n) 变成 O(log n)」的具体含义。
- 所有数据都在叶子节点，叶子之间用链表相连。等值查找走到叶子即可；范围查找先定位到起点，再沿叶子链表顺序扫，不用回到根。
- 插入、删除可能触发页分裂与合并，以此维持平衡。这就是写放大的来源。

再看「索引里到底存了什么」，这决定了要不要回表：

- InnoDB 的主键索引是聚簇索引，叶子存整行数据。二级索引的叶子只存「索引列 + 主键值」，查到主键后还要再走一次聚簇索引取整行，这一步叫回表。
- SQLite 的 rowid 表结构类似：表本身就是一棵以 `rowid` 为键的 B 树，二级索引的叶子存「索引列 + rowid」，取其他列同样要回表。声明成 `WITHOUT ROWID` 的表才以主键为聚簇键。
- 如果查询需要的列全在索引里，就不用回表，这叫覆盖索引。SQLite 的计划里会写 `USING COVERING INDEX`。

由此推出几条实用规则：

1. 最左前缀：复合索引按定义的列顺序逐层排序，查询条件必须从第一列开始连续匹配。范围条件会截断后面的列：`WHERE a = 1 AND b > 2 AND c = 3` 里，`c` 只能用来过滤，不能用来定位。现代优化器还有 skip-scan：统计信息显示第一列取值很少时，SQLite 会按第一列的每个不同值逐个探测（计划里写 `ANY(city)`），MySQL 8.0.13+ 也有 index skip scan。它是「多次小范围查找」，不是「一次定位」，第一列取值多时仍会退回全表扫。
2. 选择性：`COUNT(DISTINCT col) / COUNT(*)` 越高，索引越有用。性别、状态这种只有几个值的列，单列索引过滤后还剩一大半行，优化器往往宁愿全表扫。
3. 排序：`ORDER BY` 的列顺序与索引一致时可以直接读索引，省掉排序；不一致就会出现 `USE TEMP B-TREE FOR ORDER BY`。
4. 统计信息：优化器靠统计信息估算「走索引要读多少行、全表扫要读多少页」。SQLite 用 `ANALYZE` 收集到 `sqlite_stat1`，MySQL 靠 `ANALYZE TABLE`，PostgreSQL 靠 autovacuum 和 `ANALYZE`。统计过期会让优化器选错索引，甚至该走索引却全表扫。

还有一个常被忽略的成本：走二级索引时，每一行都要回表取一次整行，回表是随机 I/O；同样过滤 1000 行，覆盖索引是顺序读 1000 个索引项，`SELECT *` 是 1000 次随机页读取。这也解释了为什么「加了索引反而更慢」有时是真的：过滤条件命中大量行时，优化器算出的成本可能比顺序全表扫还高。

执行计划要看什么：

- SQLite 只有 `EXPLAIN QUERY PLAN`，输出 `SCAN`（全表扫）、`SEARCH ... USING INDEX`（走索引定位）、`USING COVERING INDEX`（覆盖索引）、`USE TEMP B-TREE FOR ORDER BY`（额外排序）、`USE TEMP B-TREE FOR GROUP BY`。它不给行数估算。
- MySQL 的 `EXPLAIN` 看 `type`（`ALL` 最差，`index`、`range`、`ref`、`eq_ref`、`const` 依次更好）、`key`（实际用的索引）、`rows`（预估扫描行数）、`Extra`（`Using filesort`、`Using temporary`、`Using index` 表示覆盖索引）。
- PostgreSQL 用 `EXPLAIN (ANALYZE, BUFFERS)`，看是 `Seq Scan` 还是 `Index Scan` / `Bitmap Heap Scan`，以及 `actual rows` 与 `rows` 估算差多少。估算差一个数量级，通常说明统计信息过期或列之间存在相关性。

## 三、代码逐行

`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 2000) INSERT INTO users ... SELECT ... FROM seq`：用递归 CTE 造 2000 行测试数据，避免手写 2000 条 INSERT。`printf('%08d', n)` 保证手机号定长，`n % 20` 造 20 个城市，`n % 200` 造 200 个日期。

`CREATE INDEX idx_users_phone ON users(phone)`：单列索引，服务等值查询和前缀匹配。

`CREATE INDEX idx_users_city_created ON users(city, created_at)`：复合索引，列顺序是「先等值、后范围」的典型写法。城市等值过滤后，`created_at` 在索引里已经有序，范围扫描和 `ORDER BY created_at` 都能吃到。

`ANALYZE`：收集统计信息写进 `sqlite_stat1`，优化器据此估算选择度。代码把它放在前半段计划之后，就是为了对比同一个查询在有无统计信息时的差别：没有统计信息时 SQLite 用内置默认值猜，有统计信息后可能换成 skip-scan。

`EXPLAIN QUERY PLAN SELECT ... WHERE phone = '13800000042'`：输出形如 `SEARCH users USING INDEX idx_users_phone (phone=?)`。`SEARCH` 表示用索引定位，`(phone=?)` 是用于定位的约束。不同 SQLite 版本的措辞可能是 `SEARCH TABLE users ...`，看关键字即可。

`EXPLAIN QUERY PLAN SELECT ... WHERE substr(phone, 4) = '00000042'`：输出 `SCAN users`。函数作用在列上，索引失效。要救有两种办法：改成 `phone LIKE '13800000042%'` 这样的前缀匹配，或者建表达式索引 `CREATE INDEX idx_phone_tail ON users(substr(phone, 4))`（SQLite 3.9+ 支持，MySQL 8 用函数索引，PostgreSQL 用表达式索引）。

`EXPLAIN QUERY PLAN SELECT * FROM users WHERE created_at = '2024-03-01'`：输出 `SCAN users`，因为违反了 `(city, created_at)` 的最左前缀。执行 `ANALYZE` 之后，同一个查询会变成 `SEARCH ... (ANY(city) AND created_at=?)`：按 20 个城市各查一次，仍然不是按 `created_at` 一次定位；如果第一列有几万个不同值，探测次数太多，优化器会退回全表扫。

`EXPLAIN QUERY PLAN SELECT city, created_at FROM users WHERE city = 'city-3'`：输出 `SEARCH users USING COVERING INDEX idx_users_city_created (city=?)`。查询的两列都在索引里，加上 rowid 也在叶子节点，不需要回表，所以带 `COVERING`。把列清单换成 `SELECT *`，`COVERING` 消失，因为 `phone`、`status` 不在索引里，必须回表。

`EXPLAIN QUERY PLAN SELECT id FROM users WHERE city = 'city-3' ORDER BY phone`：输出里会有 `USE TEMP B-TREE FOR ORDER BY`。`phone` 不在 `(city, created_at)` 索引里，按 `phone` 排序只能额外排一次；改成 `ORDER BY created_at` 就能顺着索引读，临时 B 树消失。

`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'users'`：列出这张表上的索引。索引不是白来的，每一个都要在写入时维护。


## 完整示例代码

```sql
-- sql-06：索引与执行计划（SQLite / sql.js）
CREATE TABLE users (
  id         INTEGER PRIMARY KEY,      -- rowid 别名，表本身就是以它为键的 B 树
  phone      TEXT NOT NULL,
  city       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  status     INTEGER NOT NULL DEFAULT 1
);

-- 1) 用递归 CTE 造 2000 行：20 个城市 × 200 个日期
WITH RECURSIVE seq(n) AS (
  SELECT 1
  UNION ALL
  SELECT n + 1 FROM seq WHERE n < 2000
)
INSERT INTO users (id, phone, city, created_at, status)
SELECT n,
       '138' || printf('%08d', n),                          -- 13800000001 ...
       'city-' || (n % 20),
       date('2024-01-01', '+' || (n % 200) || ' days'),
       n % 7
FROM seq;

CREATE INDEX idx_users_phone        ON users(phone);
CREATE INDEX idx_users_city_created ON users(city, created_at);
-- 先不收集统计信息：留到第 8 步对比 ANALYZE 前后的计划

-- 2) 等值查询：SEARCH ... USING INDEX
EXPLAIN QUERY PLAN
SELECT * FROM users WHERE phone = '13800000042';
-- 计划形如：SEARCH users USING INDEX idx_users_phone (phone=?)

-- 3) 对列做函数：索引失效，退化成全表扫描
EXPLAIN QUERY PLAN
SELECT * FROM users WHERE substr(phone, 4) = '00000042';
-- SCAN users

-- 4) 前导通配符 LIKE：同样只能全表扫
EXPLAIN QUERY PLAN
SELECT * FROM users WHERE phone LIKE '%00042';
-- SCAN users（只有 '138%' 这种前缀确定的 LIKE 才能走索引）

-- 5) 复合索引的最左前缀
EXPLAIN QUERY PLAN
SELECT * FROM users WHERE created_at = '2024-03-01';
-- SCAN users（跳过第一列 city）
EXPLAIN QUERY PLAN
SELECT * FROM users WHERE city = 'city-3' AND created_at = '2024-03-01';
-- SEARCH users USING INDEX idx_users_city_created (city=? AND created_at=?)

-- 6) 覆盖索引：查询列全在索引里，不回表
EXPLAIN QUERY PLAN
SELECT city, created_at FROM users WHERE city = 'city-3';
-- SEARCH users USING COVERING INDEX idx_users_city_created (city=?)
EXPLAIN QUERY PLAN
SELECT * FROM users WHERE city = 'city-3';
-- SEARCH users USING INDEX idx_users_city_created (city=?)   没有 COVERING

-- 7) 排序：与索引顺序一致时不需要临时 B 树
EXPLAIN QUERY PLAN
SELECT id FROM users WHERE city = 'city-3' ORDER BY created_at;
-- SEARCH users USING COVERING INDEX idx_users_city_created (city=?)
EXPLAIN QUERY PLAN
SELECT id FROM users WHERE city = 'city-3' ORDER BY phone;
-- SEARCH ... 之后还有：USE TEMP B-TREE FOR ORDER BY

-- 8) 统计信息入场：同一个查询，计划变了
ANALYZE;
EXPLAIN QUERY PLAN
SELECT * FROM users WHERE created_at = '2024-03-01';
-- SEARCH users USING INDEX idx_users_city_created (ANY(city) AND created_at=?)
-- 这是 skip-scan：按 city 的每个不同值各探测一次；第一列取值多时会退回 SCAN。

-- 9) 索引清单：每一个索引都要在写入时维护
SELECT name, sql FROM sqlite_master
WHERE type = 'index' AND tbl_name = 'users';
-- idx_users_phone / idx_users_city_created

-- 10) 选择性：status 只有 7 个取值，每个取值约占 1/7 的行
SELECT COUNT(DISTINCT status) AS distinct_status, COUNT(*) AS total FROM users;
-- 7 | 2000
```

## 四、三个常见误区

### 误区一：在索引列上做函数、运算、类型转换，索引还能用

现象：`WHERE substr(phone, 8) = '0042'`、`WHERE amount * 2 > 100`、`WHERE date(created_at) = '2024-03-01'`，计划全是 `SCAN`。为什么错：索引按列的原始值排序，函数结果是另一个值，B 树里没有它。正确做法：把运算移到常量侧（`amount > 50`）、改成范围比较（`created_at >= ... AND < ...`），或者为表达式专门建索引。

### 误区二：复合索引的每一列都能单独用

现象：建了 `(city, created_at)`，只按 `created_at` 查还是全表扫，于是以为索引坏了。为什么错：复合索引先按第一列排序，第一列不定，第二列在整张索引里不是全局有序的。正确做法：查询条件从索引第一列开始写；确实要单独按 `created_at` 查，就再建一个单列索引，或者调整复合索引的列顺序（前提是另一个查询不会因此失效）。

### 误区三：索引越多查询越快

现象：给每个可能过滤的列都建索引，读没快多少，写入和磁盘先扛不住。为什么错：每个索引都是一棵独立的 B+ 树，写入要同步维护；索引占空间，缓存命中率下降；候选索引变多，优化器也可能选错。正确做法：按真实查询建索引，优先用复合索引覆盖多个查询，定期用执行计划验证，删掉从没被用到的索引。

## 五、边界与代价

- 小表不值得建索引。几百行的表全表扫一页页读过去可能比「走索引再回表」更快，优化器也知道这一点，建了可能根本不用。
- 低选择性列（状态、性别、布尔值）单列索引收益很低。真需要时用复合索引把它放在后面，或者用部分索引（PostgreSQL）过滤掉大多数行。
- 写入密集的表要克制索引数量。每个索引都带来写放大和页分裂；批量导入时可以先删索引、导入完再建。
- 索引失效的常见触发：前导通配符 `LIKE '%xx'`、`OR` 连接不同列、`NOT` / `!=`、隐式类型转换（MySQL 里字符串列与数字比较会逐行转换，索引失效；SQLite 有类型亲和性，规则不同但同样要小心）、对列使用函数。
- 反例：给 `status` 建单列索引，再给 `city`、`created_at`、`phone` 各建一个单列索引，一条同时过滤四列的查询只能用其中一个，其余靠回表过滤。正确的做法是一条 `(status, city, created_at)` 复合索引，让等值列在前。
- SQLite 的 `EXPLAIN QUERY PLAN` 不给行数估算，判断「哪个索引更好」不如 MySQL/PG 直观；数据量大时可以先 `ANALYZE` 再比较，或者直接测两种写法的实际耗时。
- 索引列的顺序还决定范围查询能收窄多少：`(city, created_at)` 上 `city = ? AND created_at BETWEEN ? AND ?` 能在索引里直接圈定区间；写成 `(created_at, city)` 时时间范围先截断，`city` 只能回表过滤。
- 删除和更新同样要维护索引：`UPDATE` 改了索引列，等于一次删除加一次插入，还可能在页里留下碎片。写入密集的表要定期整理索引。

## 六、动手任务

在 `users` 表（2000 行，20 个城市，200 个日期）上完成：

1. 分别对 `WHERE phone = '13800000042'`、`WHERE substr(phone, 4) = '00000042'`、`WHERE phone LIKE '%00042'` 跑 `EXPLAIN QUERY PLAN`，记录每条计划的第一个词（`SEARCH` 还是 `SCAN`）。
2. 建 `idx_users_city_created` 后，对比 `WHERE created_at = '2024-03-01'` 与 `WHERE city = 'city-3' AND created_at = '2024-03-01'` 的计划，解释差异。
3. 把 `SELECT city, created_at` 改成 `SELECT *`，观察 `COVERING` 是否消失，并说明原因。
4. 用 `SELECT COUNT(DISTINCT status) AS distinct_status, COUNT(*) AS total FROM users;` 算出 `status` 的选择性（7 / 2000），再判断「给 status 建单列索引」值不值；如果还是建了，用 `EXPLAIN QUERY PLAN` 看它是否被采用，并解释为什么「被采用」也不等于「值得建」。

预期：第 1 步三条依次是 `SEARCH`、`SCAN`、`SCAN`；第 2 步后者一定是 `SEARCH`，前者在没跑 `ANALYZE` 时是 `SCAN`，跑过之后可能变成 `ANY(city)` 的 skip-scan；第 3 步 `COVERING` 消失；第 4 步是 7 和 2000。验证方式：每改一次索引都重新跑计划，不要凭感觉。

## 七、一句话总结

- 索引是 B+ 树，等值查找 O(log n)，范围查询沿叶子链表顺序扫，树高通常 3 到 4 层。
- 二级索引叶子存主键或 rowid，查非索引列要回表；查询列全在索引里才是覆盖索引。
- 复合索引遵守最左前缀，范围条件会截断它后面的列。
- 计划里 `SCAN` 是全表扫，`SEARCH ... USING INDEX` 是走索引，`USE TEMP B-TREE` 是额外排序。
- 索引有写放大和空间成本，按真实查询建，别按列建。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/sql)
- 🧭 章节导航：[← 上一篇：05 · 窗口函数：分组后还想保留明细](/blog/posts/sql-roadmap-05-window-functions/) ｜ [路线目录](/blog/sql-roadmap/) ｜ [下一篇：07 · 经典业务查询：分页、去重、留存 →](/blog/posts/sql-roadmap-07-business-queries/)
