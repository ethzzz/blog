---
title: "01 · 变量、1-based 索引与唯一的 table"
published: 2026-12-13T09:30:00+08:00
description: "先看三个真实翻车现场，它们看起来都像「Lua 的 table 有 bug」，实际是三件不同的事。"
tags: ["Lua", "入门", "学习路线"]
category: "Lua学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[Lua 脚本与嵌入式实战](/blog/lua-roadmap/) · 阶段 1（入门）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/lua)。

## 一、先看一个会出事的场景

先看三个真实翻车现场，它们看起来都像「Lua 的 table 有 bug」，实际是三件不同的事。

第一个是读配置时「第一个元素凭空消失」。脚本把启动参数收进一张表，习惯性从 0 开始写：

```lua
local args = {}
args[0] = "start"
args[1] = "prod"
print(#args)                              -- 1，不是 2
for i = 1, #args do print(args[i]) end    -- 只打印 prod
```

`#args` 从 1 开始数，`args[0]` 是一个合法但不在序列里的键，于是 `"start"` 被静默跳过。没有报错，没有警告，参数少了一个，服务起在错误的环境里。

第二个是「备份把原件改了」。有人想给当前状态留一份快照：

```lua
local snapshot = state
snapshot.retries = 0
-- state.retries 也变成了 0
```

Lua 的 table 变量存的是引用，`snapshot` 和 `state` 是同一张表的两个名字，改哪个都是改它。更隐蔽的是浅拷贝：用 `pairs` 复制一层，嵌套的 table 仍然共享，改副本里的数组，原件跟着变。

第三个是「删了一个元素，长度反而没变」：

```lua
local queue = { "a", "b", "c" }
queue[2] = nil
print(#queue)                             -- 3
for i = 1, #queue do print(queue[i]) end  -- a nil c
```

`queue` 里只剩两个元素，`#queue` 却还是 3，循环里打印出一个 `nil`。如果这段代码把结果拼成 JSON，就会得到带空洞的数组；如果下游对每个元素调用 `string.upper`，就会在 `nil` 上崩掉。三个现象对应三个知识点：索引基准、引用语义、长度算子的真实定义。

## 二、原理：它到底怎么运作

先给一句能被复述的版本：Lua 只有一种复合数据结构 table，变量里放的是表的引用；下标从 1 开始是一种约定；`#` 返回的不是「元素个数」，而是一个满足 `t[n] ~= nil and t[n+1] == nil` 的边界。

全局变量其实是表字段。Lua 5.2 之后，每个 chunk 都有一个叫 `_ENV` 的 upvalue，默认指向全局表。写 `count = 1` 而前面没有 `local`，编译出来就是 `_ENV.count = 1`；读 `count` 就是 `_ENV["count"]`。所以「全局变量」既不特殊也不快：它是一次哈希查找，还会污染宿主的全局表，在嵌入式场景里甚至能成为沙箱逃逸的入口。`_G` 只是全局表里的一个字段，改它不等于换环境，换 `_ENV` 才是。`local` 声明的变量在编译期就分配好栈槽（寄存器），访问它是一条寄存器指令，不查表。这就是「能用 local 就用 local」的真正原因，不是风格问题。

`local` 的作用域是「从声明语句之后到所在块结束」。块包括 `do ... end`、函数体、`for` 循环体、`then/else` 分支。内层同名 `local` 会遮蔽外层，出了块外层恢复。`local x = x` 这个看起来奇怪的写法是合法的：右边的 `x` 在声明生效前求值，拿到的是外层那个。函数里忘了写 `local`，赋值会顺着 `_ENV` 写进全局表，两个并发请求就能互相覆盖状态。

table 在实现上分成数组部分和哈希部分。连续的整数键（1、2、3……）放进数组部分，按下标直接寻址；字符串键、稀疏的整数键、其他类型的键进哈希部分。两部分可以同时存在，所以一张表既能当数组又能当对象：`user.name` 和 `user[1]` 可以共存。`t[2]` 和 `t[2.0]` 是同一个键（5.3 起整数值的浮点键会被归一化），但 `t[1]` 和 `t["1"]` 是两个不同的键。把数字和字符串混着当键，是配置表读不到值的高频原因。

1-based 不是语法强制的。`t[0]`、`t[-1]` 完全合法，只是它们进哈希部分，不参与「序列」。`#t` 的定义是：如果 `t[1]` 到 `t[n]` 非空且 `t[n+1]` 为空，那么 `n` 是一个边界；`#t` 返回其中一个边界。序列没有空洞时边界唯一，`#t` 就是元素个数；一旦中间有 `nil`，就可能有多个边界，规范不保证返回哪一个。PUC Lua 的实现会在数组部分做二分查找，在哈希部分做无界探测，所以同一张有空洞的表，在不同版本、不同插入顺序下可能给出不同结果。把 `#t` 当成 `count` 用，是在依赖实现细节。

引用语义是这一课最重要的一条。table 是 GC 对象，变量、参数、表字段里存的都是指向它的引用。`local b = a` 复制的是引用；`f(a)` 传的也是引用；`a == b` 比的是「是不是同一张表」，不是内容。要判断内容相等，得自己写逐字段比较，或者用 `__eq`（第三课）。`nil` 是唯一的「空引用」，把 `nil` 赋给字段就是删除这个键：Lua 里不存在「键还在、值是 nil」的状态，`pairs` 看不到它，`rawget` 也返回 `nil`；哈希槽位可能留到下一次 rehash 才回收，但语义上它已经没了。

既然赋值不复制，拷贝就得自己来。浅拷贝是一层循环或 `table.move`；深拷贝要递归，并且必须用一张 `visited` 表记录已经拷贝过的表，否则遇到循环引用会无限递归。这是后面所有「快照」「撤销」「事务」功能的基础，也是很多「我明明拷贝了」bug 的根源。

## 三、代码逐行

下面这段把引用、浅拷贝、空洞和 1-based 放在一起，输出都能直接对照：

```lua
local account = { id = 7, tags = { "vip" } }
local ref = account
ref.tags[1] = "svip"
print(account.tags[1])            -- svip

local copy = {}
for k, v in pairs(account) do copy[k] = v end
copy.tags[1] = "normal"
print(account.tags[1])            -- svip
print(copy.id, copy.tags[1])      -- 7 normal

local list = { "a", "b", "c" }
list[2] = nil
print(#list)                      -- 3：只剩两个元素，但 3 仍是合法边界
print(list[1], list[2], list[3])  -- a nil c

local sparse = {}
sparse[1] = "x"
sparse[3] = "z"
print(#sparse)                    -- 1 或 3 都合法：PUC 5.4 给 1，Fengari 给 3
```

逐行拆开看：

- `local account = { id = 7, tags = { "vip" } }`：创建两张表，`account.tags` 存的是内层表的引用。如果这里写成 `tags = "vip"`，后面 `ref.tags[1]` 就会报「attempt to index a string value」，因为字符串不是表。
- `local ref = account`：只复制引用，不复制表。去掉这一行、后面直接写 `account.tags[1] = "svip"`，结果一样，但就看不出「两个名字」这层关系了。
- `for k, v in pairs(account) do copy[k] = v end`：浅拷贝。`copy.tags` 和 `account.tags` 仍指向同一张内层表；循环只复制了顶层键。换成 `copy = account` 就完全没拷贝；换成递归函数才是深拷贝。
- `copy.tags[1] = "normal"`：通过 `copy` 改内层表，`account.tags[1]` 跟着变，所以下一行仍是 `svip`。这就是浅拷贝的边界：它断开的是顶层，不是整棵树。
- `local list = { "a", "b", "c" }`：构造时没有空洞，数组部分是满的，`#list` 为 3。`table.insert` 会顺带维护长度，这是它和 `list[#list + 1] = x` 几乎等价的原因。
- `list[2] = nil`：删除中间元素。数组部分不会自动左移；`table.remove(list, 2)` 才会把后面的元素前移并把长度减一。这两行的区别就是「留洞」和「填洞」。
- `print(#list)`：输出 3。因为 `list[3]` 还在，3 满足「`t[3]` 非空、`t[4]` 为空」；1 也满足，但实现选了 3。把这一行当成「元素个数」就会多算一个。
- `sparse[1]`、`sparse[3]` 再 `#sparse`：结果可能是 1，也可能是 3——两者都是合法边界。PUC Lua 5.4 给 1，Fengari 给 3，这正是不能依赖 `#` 的原因。想稳定拿到元素个数，只能自己维护计数，或者用 `table.pack` 的 `n` 字段。


## 完整示例代码

```lua
-- lua-01 完整示例：引用、浅拷贝/深拷贝、1-based 与空洞
-- 运行：lua basic-01.lua（Lua 5.3 / 5.4 均可）

local function shallow_copy(t)
  local out = {}
  for k, v in pairs(t) do
    out[k] = v
  end
  return out
end

local function deep_copy(t, seen)
  if type(t) ~= "table" then
    return t
  end
  seen = seen or {}
  if seen[t] then
    return seen[t]
  end
  local out = {}
  seen[t] = out
  for k, v in pairs(t) do
    out[deep_copy(k, seen)] = deep_copy(v, seen)
  end
  return out
end

local function count(t)
  local n = 0
  for _ in pairs(t) do
    n = n + 1
  end
  return n
end

local state = { name = "gateway", retries = 3, tags = { "prod", "edge" } }

-- 1) 赋值只复制引用
local alias = state
alias.retries = 0
print(state.retries)                 -- 0

-- 2) 浅拷贝断开了顶层，但内层表仍然共享
local snap = shallow_copy(state)
snap.tags[1] = "test"
print(state.tags[1])                 -- test

-- 3) 深拷贝连内层表一起复制
local deep = deep_copy(state)
deep.tags[1] = "dev"
print(state.tags[1], deep.tags[1])   -- test	dev

-- 4) # 是边界，不是元素个数
local list = { "a", "b", "c" }
list[2] = nil
print(#list, count(list))            -- 3	2

local looped = {}
for i = 1, #list do
  looped[#looped + 1] = tostring(list[i])
end
print(table.concat(looped, ","))     -- a,nil,c

-- 5) 稀疏表：1 和 3 都是合法边界，返回哪个由实现决定
local sparse = {}
sparse[1] = "x"
sparse[3] = "z"

local function is_border(t, n)
  return t[n] ~= nil and t[n + 1] == nil
end

local len = #sparse
-- Fengari（5.3）给 3，PUC Lua 5.4 给 1；两者都满足边界定义
print(len, is_border(sparse, 1), is_border(sparse, 3)) -- 3	true	true
print(sparse[0])                                       -- nil
```

## 四、三个常见误区

### 误区一：`#t` 就是元素个数

现象：`{ "a", nil, "c" }` 的 `#` 是 3，`queue[2] = nil` 之后 `#queue` 还是 3，于是循环里出现 `nil`。

为什么错：`#` 的定义是「一个边界」，不是「计数」。有空洞时边界不唯一，规范只要求返回其中一个，实现可以在不同版本里选不同的。数组部分和哈希部分的探测方式也不同，所以「我本地跑出来是 3」不能当成保证。

正确做法：需要计数就自己维护 `n`，或者用 `table.pack`（它把 `n` 存成字段）；需要紧凑数组就用 `table.remove` 或手动前移，不要留洞；遍历时用 `for i = 1, #t` 只适用于「保证无洞」的表。

### 误区二：`local b = a` 复制了 table

现象：改 `b.n`，`a.n` 也变；把「副本」传给函数，函数里的修改污染了调用方。

为什么错：table 变量存的是引用，赋值、传参、放进另一个表，复制的都是引用。Lua 没有隐式拷贝，也没有写时复制。

正确做法：明确区分「共享」和「快照」。只读共享就直接传；要快照就浅拷贝（一层循环或 `table.move`）；嵌套结构要深拷贝，并处理循环引用。比较两张表是否「内容相同」也要自己写，`==` 只比引用。

### 误区三：`t[k] = nil` 只是把值设成 nil，键还留着

现象：以为「先置 nil、以后再填回去」能保留键的顺序或位置，结果 `pairs` 再也遍历不到，`#t` 也变了。

为什么错：Lua 的 table 没有「键存在但值为 nil」这种状态，`nil` 就是删除。`next`/`pairs` 跳过它，`rawget` 返回 `nil`，长度算子也不再把它算进序列。哈希槽位可能暂时留到 rehash，但那是内存管理细节，语言层面不可见。

正确做法：要占住位置就用一个显式的哨兵值（比如 `false` 或 `{}`），并在读取处判断；要保留顺序就另存一个数组记录键；要删除就接受「它真的没了」，不要指望之后还能按原位置遍历。

## 五、边界与代价

- 稀疏表不要用 `#` 和 `ipairs`。以用户 ID 为键、ID 可能到几百万时，把 ID 直接当下标会得到一张稀疏表：数组部分几乎用不上，哈希部分膨胀，`#` 的结果没有意义。这种场景应该用 `pairs` 遍历，或者另存一个 ID 数组。
- 1-based 在跨语言边界上要换算。和 C/JS/Python 交互时，宿主传来的 0-based 下标必须加一；反过来把 Lua 的下标传出去要减一。这类 off-by-one 在嵌入层最常出现，而且往往只在「最后一个元素」上暴露。
- 引用语义让「不可变」很难保证。把表交给第三方库、传给回调、塞进缓存，任何一方都能改。需要防御性拷贝时，深拷贝的成本是 O(节点数)；大对象上每次调用都拷贝，会把 O(1) 的读取变成 O(n)。
- `local` 不是免费的。局部变量太多会占用寄存器，函数体内活跃局部变量有上限；闭包捕获的 upvalue 也会阻止变量及时回收。把一切都 `local` 化不是目标，控制作用域才是。
- 反例：需要稳定顺序的序列化不要依赖 `pairs`。`pairs` 的顺序由哈希决定，同一张表在不同进程、不同版本里可能不同；要稳定输出，先收集键、排序、再按序取。这一点在第一课先记住结论，进阶课会展开。

## 六、动手任务

写一个 `compact(t)`，接收一张可能带空洞的数组，返回一张紧凑的新表，并保持原顺序。

输入自己构造，保证既有空洞又有非连续下标：

```lua
local raw = {}
raw[1] = "a"
raw[3] = "c"
raw[7] = "g"
```

要求：

1. `compact(raw)` 返回的新表满足 `#result == 3`，且 `result[1] == "a"`、`result[2] == "c"`、`result[3] == "g"`。
2. 不要用 `#raw` 当循环上界——先想清楚为什么它不可靠，再决定用什么上界（提示：`pairs` 能拿到所有非空键，但顺序不保证，需要自己排序）。
3. 打印 `#raw` 和 `#result`，观察前者是 1 而不是 3；在注释里写一句「为什么 1 也是一个合法边界」。
4. 加一个用例：`raw[2] = nil` 之后重新跑，确认结果不变。

预期的关键输出（`#raw` 在 PUC Lua 上是 1，但语言只保证它是某个边界）：

```text
#raw = 1
#result = 3
a c g
```

做完再改一版：让 `compact` 同时返回被跳过的键的数量，用多返回值（下一课的内容）返回 `result, skipped`。

## 七、一句话总结

- Lua 只有 table 一种复合结构，变量里存的是引用；赋值、传参、比较都不复制内容。
- 下标从 1 开始是约定不是强制；`t[0]` 合法但不属于序列，`#t` 不会数它。
- `#t` 返回的是一个边界而不是元素个数；有空洞时结果不保证，计数要自己维护。
- `nil` 赋值即删除键；浅拷贝只断顶层，深拷贝要处理循环引用。
- 全局变量是 `_ENV` 的一次哈希查找，`local` 是编译期确定的栈槽——这是性能差异，也是作用域差异。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/lua)
- 🧭 章节导航：[← 返回总览：Lua 脚本与嵌入式实战总览](/blog/posts/lua-roadmap-00-overview/) ｜ [路线目录](/blog/lua-roadmap/) ｜ [下一篇：02 · 函数：多返回值、变长参数与闭包 →](/blog/posts/lua-roadmap-02-functions-and-closures/)
