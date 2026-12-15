---
title: "04 · 迭代器与泛型 for：pairs 和 ipairs 的区别"
published: 2026-12-13T11:00:00+08:00
description: "线上有个「导出配置快照」的功能，每周把配置表序列化成一行字符串存下来，方便对比变更。代码很短："
tags: ["Lua", "进阶", "学习路线"]
category: "Lua学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[Lua 脚本与嵌入式实战](/blog/lua-roadmap/) · 阶段 2（进阶）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/lua)。

## 一、先看一个会出事的场景

线上有个「导出配置快照」的功能，每周把配置表序列化成一行字符串存下来，方便对比变更。代码很短：

```lua
local snapshot = {}
for k, v in pairs(config) do
  snapshot[#snapshot + 1] = k .. "=" .. tostring(v)
end
return table.concat(snapshot, "&")
```

本地跑出来是 `timeout=30&retries=3&region=cn`，和上一版对比只有 `retries` 变了，一切正常。上线两周后，运维发现某天的快照「整行都不一样」，于是回滚了一份根本没问题的配置。真正的原因是：`pairs` 从来没有承诺顺序。同一份配置，进程重启后字符串键的哈希种子变了，遍历顺序跟着变，拼出来的字符串自然全变。代码一行没错，错在把「遍历到了」当成「按顺序遍历」。

第二个场景更安静。订单明细从外部接口拿回来是一个数组，中间某一条因为字段缺失变成了 `nil`：

```lua
local rows = { { id = "o1" }, { id = "o2" }, nil, { id = "o4" } }
for i, row in ipairs(rows) do
  save(row)          -- 只执行两次，o4 从来没被保存
end
```

没有报错，没有日志，只是少了一条数据。`ipairs` 遇到第一个 `nil` 就停，它不「跳过」，而是直接认为数组到此结束。等到对账发现金额差了一条，已经过去三天。

第三个场景是我自己踩的。给缓存表做预热，一边用 `pairs` 遍历一边往同一个表里写新键：

```lua
for k, v in pairs(cache) do
  cache["warm:" .. k] = v      -- 新增键：未定义行为
end
```

在 Lua 5.3 上这段代码把内存吃光了也没结束——新插入的键被后续的 `next` 看见，又生出新的键，循环不断膨胀。它不是「偶尔多遍历几条」，而是完全没有边界。

这三个场景指向同一件事：`for ... in` 不是「遍历容器」的语法糖，它是一套只有三个变量的协议。协议不清楚，写出来的循环就只能靠运气。

## 二、原理：它到底怎么运作

Lua 的泛型 for 在手册里给出了明确的展开形式，`for v1, v2 in explist do body end` 等价于：

```lua
do
  local f, s, var = explist        -- 迭代函数、状态、控制变量
  while true do
    local v1, v2 = f(s, var)       -- 每轮都用同一组参数调用
    if v1 == nil then break end    -- 第一个返回值是 nil 就结束
    var = v1                       -- 上一轮的首值成为下一轮的控制变量
    body
  end
end
```

四个要点，缺一不可。第一，`explist` 只求值一次，之后每轮都调 `f(s, var)`。第二，结束条件是**第一个返回值**为 `nil`，不是「没有返回值」，也不是第二个值为 nil。第三，控制变量会被自动赋成上一轮的第一个返回值，所以迭代器不需要自己记「我走到哪了」。第四，`f`、`s`、`var` 都只是普通的局部变量，你完全可以自己拼一个。

`pairs(t)` 返回的正是 `next, t, nil`。`next(t, k)` 按 table 的内部布局找「k 之后的下一个键值对」：先走数组部分，再走哈希部分，哈希部分按哈希桶的物理顺序。数组部分看起来是从 1 往上，但哈希部分的顺序由哈希值和桶的位置决定，跟插入顺序、键的字母序都没有关系。更麻烦的是，5.3 和 5.4 的字符串哈希带启动随机种子，同一个表在两个进程里 `pairs` 出来的顺序可以不同。所以「我本地跑是 a,b,c」这句话在 `pairs` 上没有任何信息量。

`ipairs(t)` 返回的是「迭代函数, t, 0」，迭代函数每轮把控制变量加一，取 `t[i]`，取到 `nil` 就返回 nil 结束。它只认从 1 开始的连续整数下标：遇到 `nil` 立刻停，后面的值一律看不见；`false` 不是 `nil`，所以 `{1, false, 3}` 能完整走完三条。这也是为什么它适合真正的数组，而不适合任何可能带洞的结构。

这里必须把 `#` 一起讲，因为大部分 bug 是它和 `ipairs` 混用造成的。`#t` 返回的是 table 的一个**边界**：存在某个 i，使得 `t[i]` 不是 nil 而 `t[i+1]` 是 nil，`#t` 可以是任何一个这样的 i。对 `{"a", "b", nil, "d"}`，2 和 4 都是合法答案；Lua 5.3 实测给 2，别的版本或别的构造路径给 4 也不违反规范。于是 `for i = 1, #t do` 和 `ipairs(t)` 都只处理前两个元素，而 `pairs` 能数出 3 个非 nil 值——三个「长度」互相矛盾，谁都不算错。

自定义迭代器只有两种写法。无状态迭代器是一个纯函数 `f(s, var)`，进度全靠控制变量传递，适合数组、链表、文件行这类「下一步只依赖当前位置」的结构；它不占额外内存，同一个迭代器可以同时被两个循环使用。有状态迭代器把进度藏在闭包的 upvalue 里，`explist` 只返回一个函数，此时 `s` 和 `var` 都是 nil；写起来短，但两个循环共用一个闭包就会互相干扰。

想要有序遍历，只有一条可靠路径：把键收集到数组里，`table.sort` 之后按序取。代价是 O(n log n) 的时间和一份额外的键数组；如果这段代码在热路径上，应该改成维护一个有序数组，或者干脆在数据写入时就保证顺序。

最后是修改规则，手册写得很清楚：遍历过程中**修改已有字段是允许的，包括把它设成 nil**；给不存在的字段赋值则是未定义行为。所以「遍历时不能删 key」是个流传很广的误解，真正危险的是「边遍历边加 key」。

## 三、代码逐行

```lua
local cart = {
  { sku = "A1", qty = 2, price = 100 },
  { sku = "B2", qty = 1, price = 250 },
}

local total, items = 0, 0
for i, row in ipairs(cart) do
  total = total + row.qty * row.price
  items = items + row.qty
end
print(total, items)                      -- 450    3

local meta = { currency = "CNY", updated = "2026-10-21" }
local keys = {}
for k in pairs(meta) do keys[#keys + 1] = k end
table.sort(keys)
print(table.concat(keys, ","))           -- currency,updated

local hole = { "a", "b", nil, "d" }
local n = 0
for _ in ipairs(hole) do n = n + 1 end
print(n)                                 -- 2
```

逐行说明：

1. `for i, row in ipairs(cart) do`：`ipairs(cart)` 先求值一次，得到「迭代函数, cart, 0」，之后每轮调用迭代函数。`i` 是控制变量，`row` 是第二个返回值。把 `ipairs` 换成 `pairs`，`row` 仍然是值，但 `i` 变成键、顺序也不保证——对数组结果一样，对混合表就完全不同。
2. `total = total + row.qty * row.price`：这里默认 `row` 一定是 table。如果数组中间有个 `nil`，`ipairs` 提前结束，这行不会报错，只是少算，这正是最危险的那类 bug。想让它显式失败可以加 `assert(type(row) == "table")`，但更好的做法是让上游不产生洞。
3. `for k in pairs(meta) do keys[#keys + 1] = k end`：只取键，不要值。`pairs` 返回两个值，这里只声明一个变量，第二个被丢弃。`#keys + 1` 是往数组尾部追加的惯用写法，前提是 `keys` 始终稠密——它确实是。
4. `table.sort(keys)`：这一步不是可选的「美化」。没有它，`keys` 的顺序就是 `pairs` 的顺序，跨进程会变。`table.sort` 默认按 `<` 比较，字符串就是字典序；传入自定义比较函数时必须是严格弱序，否则会抛 "invalid order function for sorting"。
5. `local hole = { "a", "b", nil, "d" }`：构造器里的 `nil` 占一个位置，所以 `hole[4]` 是 `"d"`，`hole[3]` 是 nil。这个表既有「长度 2」的边界，也有「长度 4」的边界。
6. `for _ in ipairs(hole) do n = n + 1 end`：只关心次数时用 `_` 接第一个返回值。这里数出来是 2，而 `pairs(hole)` 会数出 3。注意 `n` 要声明在循环外，写在循环里每轮都会被重置，这是另一个常见手误。
7. 如果这里换成 `for i = 1, #hole`，结果取决于 `#hole` 是 2 还是 4：可能只跑 2 次，也可能跑 4 次并在第三次拿到 nil 后崩在字段访问上。同一段代码在不同版本上行为不同，这种不确定性不该出现在业务逻辑里。


## 完整示例代码

```lua
-- lua-04：迭代器与泛型 for（Lua 5.3 / 5.4 可直接运行）
local cart = {
  { sku = "A1", qty = 2, price = 100 },
  { sku = "B2", qty = 1, price = 250 },
  { sku = "C3", qty = 3, price = 40 },
}

-- 1) 数组部分：ipairs 从 1 开始连续取，遇到第一个 nil 就停
local total, items = 0, 0
for i, row in ipairs(cart) do
  total = total + row.qty * row.price
  items = items + row.qty
end
print(total, items)                     -- 570    6

-- 2) 哈希部分：pairs 连非整数键一起遍历，顺序不保证
local meta = { currency = "CNY", updated = "2026-10-21" }
local keys = {}
for k in pairs(meta) do keys[#keys + 1] = k end
table.sort(keys)                        -- 要稳定输出，必须自己排序
print(table.concat(keys, ","))          -- currency,updated

-- 3) 空洞：ipairs 立刻停，pairs 仍然看得到后面的值
local hole = { "a", "b", nil, "d" }
local n = 0
for _ in ipairs(hole) do n = n + 1 end
print("ipairs", n)                      -- ipairs 2
local m = 0
for _ in pairs(hole) do m = m + 1 end
print("pairs", m)                       -- pairs  3

-- 4) 无状态迭代器：只靠 (状态, 控制变量) 推进，自己不保存进度
local function step(t, i)
  i = i + 1
  local v = t[i]
  if v ~= nil then return i, v end       -- 返回 nil 就等于让 for 结束
end
for i, v in step, { "x", "y", "z" }, 0 do
  io.write(i, "=", v, " ")              -- 1=x 2=y 3=z
end
print()

-- 5) 有状态迭代器：状态藏在闭包的 upvalue 里，explist 只给一个函数
local function values(t)
  local i = 0
  return function()
    i = i + 1
    return t[i]                        -- 返回 nil 时 for 自动结束
  end
end
for v in values({ 10, 20, 30 }) do
  io.write(v, " ")                     -- 10 20 30
end
print()

-- 6) 遍历时删除已有键是允许的；新增键才是未定义行为
local stock = { A = 0, B = 5, C = 0, D = 2 }
for sku, qty in pairs(stock) do
  if qty == 0 then stock[sku] = nil end
end
local left = {}
for sku in pairs(stock) do left[#left + 1] = sku end
table.sort(left)
print(table.concat(left, ","))          -- B,D
```

## 四、三个常见误区

### 误区一：以为 pairs 是「按插入顺序」或「按 key 排序」遍历

现象：本地输出的 JSON 字段顺序稳定，线上偶发全变；或者单元测试断言了拼接后的字符串，CI 隔几天红一次。原因：`pairs` 走的是哈希桶的物理顺序，字符串键的哈希还带启动随机种子。正确做法：需要顺序就显式排序（收集键加 `table.sort`），或者维护一个有序数组；测试里比较集合而不是字符串。

### 误区二：用 #t 当「元素个数」

现象：`for i = 1, #t` 漏掉带洞表后半段，或者多跑几轮访问到 nil 直接报错；日志里 `#t` 和 `pairs` 数出来的数量对不上。原因：`#` 返回任意一个边界，带洞表的「长度」本来就没有唯一答案。正确做法：要么保证表是稠密数组（不在中间置 nil，删除用 `table.remove`），要么用 `pairs` 显式计数，要么在数据模型里就不允许洞。

### 误区三：以为「遍历时不能删，只能先收集再删」

现象：为了删几个字段写了两趟循环、一个临时表，代码多了一倍。原因：把「不能新增」记成了「不能修改」。手册允许在遍历时修改已有字段，包括置 nil。正确做法：删除直接做；新增则先把要加的键值收进临时数组，遍历结束后再合并，不要一边 `pairs` 一边写不存在的键。

## 五、边界与代价

`ipairs` 只适合真正的序列。任何可能带洞的数据——外部 JSON 里的 null、按 id 稀疏存放的 map、被 `t[i] = nil` 删过的数组——都不该用它。判据很简单：如果这个表需要「第 n 个元素」这个概念，它就得是稠密的；否则用 `pairs` 加显式排序。

`pairs` 也不是免费的。每次 `next` 都要做一次哈希查找，在每秒几十万次的热循环里，纯数组用数字 for 通常更快，因为省掉了每轮一次函数调用；LuaJIT 会把 `ipairs` 特化掉，差距可能反过来。结论不要靠直觉，用 `os.clock` 量一遍再决定。

有序遍历的代价是 O(n log n) 加一份键数组。每次请求都 `pairs` 加 `sort` 再加 `concat` 生成响应，数据量一大就是明显开销；更划算的做法是写入时维护有序结构，或者只在调试、导出路径上排序。

还有一个容易被忽略的代价：删元素不会让 table 缩小。Lua 的 table 只在插入触发 rehash 时调整容量，`t[k] = nil` 只是把节点标记为已删除，内存仍然占着。一个曾经存过十万条记录、后来删空的表，`collectgarbage("count")` 不会降下来。要真正释放，得新建一个表再搬过去。

反例：有人为了「让所有 table 都按顺序遍历」，给共享的 metatable 加 `__pairs`。这确实能改变 `pairs` 的行为（5.3 和 5.4 都支持），但代价是每一个遍历这张表的地方都从 O(n) 变成 O(n log n)，而且 `next` 绕过元方法，两处代码看到的顺序不一样，排查时非常难解释。顺序应该在数据结构和调用点上解决，不该藏在元表里。

## 六、动手任务

实现两个函数，并用下面的验收代码检查输出。

1. `sorted_pairs(t, cmp)`：返回一个能直接放在 `for k, v in ...` 里的迭代器，按 key 升序（`cmp` 可选，默认 `<`）。要求不修改原表、空表不报错、同一个 key 不重复出现。
2. `compact(t)`：一趟 `pairs` 删掉所有值为 `nil` 或 `0` 的键，返回删除个数，不允许新建键。

验收：

```lua
local cfg = { timeout = 30, retries = 0, region = "cn", debug = false }
local out = {}
for k, v in sorted_pairs(cfg) do out[#out + 1] = k .. "=" .. tostring(v) end
print(table.concat(out, ","))              -- debug=false,region=cn,retries=0,timeout=30

local removed = compact(cfg)
print(removed, cfg.retries, cfg.timeout)   -- 1    nil    30
```

写完把 `sorted_pairs` 换成 `pairs` 再跑五次，观察输出是否还一样；然后故意在 `for k in pairs(t) do` 里加一行 `t["x" .. k] = true`，用三秒超时跑一次，确认它一直跑不完。亲手看到「未定义行为」长什么样，比背结论有用。

## 七、一句话总结

- 泛型 for 的协议是 `f(s, var)`：首值为 nil 就结束，控制变量由上一轮首值接管。
- `pairs` 走 `next`，覆盖全部键但顺序不保证；`ipairs` 只走从 1 开始的连续整数，遇 nil 即停。
- 带洞表的 `#` 是任意边界，`#t`、`ipairs`、`pairs` 数出的「长度」可以互相矛盾。
- 遍历时改已有字段（含置 nil）合法，新增键是未定义行为，可能死循环。
- 要顺序就收集键再 `table.sort`；要性能就用数字 for 并实测，别猜。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/lua)
- 🧭 章节导航：[← 上一篇：03 · metatable 与「Lua 怎么做面向对象」](/blog/posts/lua-roadmap-03-metatables-and-oop/) ｜ [路线目录](/blog/lua-roadmap/) ｜ [下一篇：05 · 错误处理与协程：pcall 与 coroutine →](/blog/posts/lua-roadmap-05-pcall-and-coroutines/)
