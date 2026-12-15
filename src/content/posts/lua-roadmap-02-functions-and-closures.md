---
title: "02 · 函数：多返回值、变长参数与闭包"
published: 2026-12-13T10:00:00+08:00
description: "Lua 的函数有两个别处少见的特性：可以一次返回多个值，函数本身也是值。这两点加起来，制造了一批「代码看起来毫无问题、结果就是不对」的故障。"
tags: ["Lua", "入门", "学习路线"]
category: "Lua学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[Lua 脚本与嵌入式实战](/blog/lua-roadmap/) · 阶段 1（入门）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/lua)。

## 一、先看一个会出事的场景

Lua 的函数有两个别处少见的特性：可以一次返回多个值，函数本身也是值。这两点加起来，制造了一批「代码看起来毫无问题、结果就是不对」的故障。

第一个是「错误信息凭空消失」。接口约定失败时返回 `nil, "not found"`，调用方这样写：

```lua
local user = find_user(42)
if not user then
  log("load failed")       -- 只有这一句，原因没了
end
```

`find_user` 明明返回了两个值，但 `local user = ...` 只要一个，第二个被截断。日志里永远只有「load failed」，排查时不知道是超时、无权限还是真的不存在。把 `err` 接住只需要多写一个变量。

第二个是「所有按钮都触发最后一个」。给列表注册回调，循环变量是共享的：

```lua
local callbacks = {}
local i = 1
while i <= 3 do
  callbacks[i] = function() return i end
  i = i + 1
end
print(callbacks[1](), callbacks[2](), callbacks[3]())  -- 4 4 4
```

三个闭包捕获的是同一个 `i`，循环结束后它等于 4，所以点哪个按钮都拿到 4。

第三个是「递归到一万层就崩」。树的深度遍历写成 `return 1 + walk(child)`，节点一深就 `stack overflow`；改成 `return walk(child, acc)` 又能跑了。差别不在算法，而在「这是不是尾调用」。

## 二、原理：它到底怎么运作

先记一句：多返回值是「调用表达式」的协议，不是数组；闭包捕获的是变量，不是值；尾调用复用栈帧。

多返回值的规则可以概括成「位置决定命运」。一个函数 `return a, b, c` 产生三个值，但只有它处在表达式列表的最后一位时，三个值才会全部展开；处在其他位置时，只保留第一个，其余丢弃。`local x, y = f()` 是赋值，按左边变量个数调整：多出来的丢掉，不够的补 `nil`。`print(f())` 展开三个；`print(f(), 0)` 只打印第一个和 0。表构造器同理：`{ f() }` 得到三个元素，`{ f(), 0 }` 只得到两个。把调用包进一对括号，`(f())`，会强制截断成一个值——这是少数「加括号改变语义」的地方。`return f()` 则是转发，把 `f` 的全部返回值原样交给上层。

变长参数 `...` 是同一套规则的延伸。函数内 `...` 代表「剩下的所有实参」，`select("#", ...)` 返回个数（`nil` 也算一个），`select(n, ...)` 返回从第 n 个起的值，n 为负时从尾部数。`{ ... }` 会丢掉尾部的 `nil`，因为表构造器无法用 `nil` 表示「元素存在」；要连 `nil` 一起保留，用 `table.pack(...)`，它返回的表带一个 `n` 字段记录真实个数。需要把表重新展开成实参时用 `table.unpack(t, i, j)`，注意它按 `#t` 的默认上界可能截断有空洞的表，所以显式传 `t.n` 更稳。

函数是一等值：`function f() end` 只是 `f = function() end` 的语法糖，函数可以存进表、当参数、当返回值。闭包是「函数 + 它捕获的外部局部变量」，这些变量叫 upvalue。关键点是：闭包捕获的是变量本身，不是创建时那一刻的值。多个闭包捕获同一个变量，就共享同一份存储；外层函数返回后，这个变量不会销毁，而是被搬到堆上由闭包持有，直到最后一个闭包被回收。所以计数器能跨调用保持状态，也容易写出「回调共享一个 i」的 bug。

循环里的捕获要分两种。`for` 循环（数值 for 和泛型 for）每一轮都会关闭上一轮的 upvalue，闭包拿到的是当轮的值，所以 `for i = 1, 3` 注册的回调分别返回 1、2、3；`while` 循环只有一个在外层声明的 `i`，所有闭包共享它，循环结束后全是 4。这不是版本差异，5.3 和 5.4 都是这个行为。要修 `while` 的版本，就在循环体里 `local j = i` 再捕获 `j`。

尾调用是另一条独立规则：当 `return` 后面只有一个函数调用、没有别的运算时，当前栈帧可以复用，不再压新帧。`return f(x)` 是尾调用；`return (f(x))` 因为括号强制取一个值，不是；`return f(x) + 1`、`return f(x), 1` 也不是。`return pcall(f, x)` 本身是尾调用，但 `f` 不是——`pcall` 还要接住 `f` 的返回值并打包成 `ok, err`。尾调用优化让「递归」可以写成循环的等价形式而不增长栈，代价是调用栈上不再保留中间帧，出错时 traceback 看不到完整的递归路径，调试信息会变少。

最后是成本。全局变量要查 `_ENV`；upvalue 要经过一层间接引用；局部变量是寄存器，最快。闭包不是免费的：每次执行到 `function` 表达式都会分配一个新闭包对象，捕获的变量还要分配 upvalue。热路径里「每次请求都创建一堆闭包」和「每次调用都 `table.pack`」都会产生可观的 GC 压力。优化手段很朴素：把不变的东西提到循环外，把常用函数缓存成 `local`，别在每帧里造闭包。

## 三、代码逐行

下面这段覆盖多返回值展开、闭包共享、变长参数转发，输出可以直接对照：

```lua
local function split(s)
  local out = {}
  for part in string.gmatch(s, "[^,]+") do
    out[#out + 1] = part
  end
  return table.unpack(out)     -- 展开成多个返回值
end

local a, b, c = split("x,y,z")
print(a, b, c)                 -- x y z
print((split("x,y,z")))        -- x：括号强制只取第一个

local function counter()
  local n = 0
  return function() n = n + 1; return n end
end
local c1, c2 = counter(), counter()
print(c1(), c1(), c2())        -- 1 2 1

local function join(sep, ...)
  local n = select("#", ...)
  return n, table.concat({ ... }, sep)
end
print(join("-", "a", "b", "c"))  -- 3 a-b-c
```

逐行解释：

- `for part in string.gmatch(s, "[^,]+") do`：`gmatch` 返回一个迭代函数，每次循环产出一段非逗号文本。这个模式会跳过空段，需要保留空段就得换模式并显式处理。
- `return table.unpack(out)`：把表展开成多个返回值。如果 `out` 有空洞，`unpack` 会在边界处截断，更稳的写法是 `table.unpack(out, 1, out.n)`。
- `local a, b, c = split("x,y,z")`：三个变量接三个返回值。如果只写 `local a = split(...)`，`b`、`c` 根本不存在；如果写 `local a, b, c, d = ...`，`d` 会是 `nil`，这是赋值规则的「不够补 nil」。
- `print((split("x,y,z")))`：括号把调用变成「一个值」，所以只打印 `x`。去掉这对括号，会打印 `x y z`；这对括号是调试「为什么只拿到第一个」时最该先检查的地方。
- `local function counter()`：`local function` 先声明名字再赋函数体，所以函数体内可以递归调用自己；写成 `local counter = function` 则不行。
- `return function() n = n + 1; return n end`：返回的闭包捕获了 `n`。`n` 在 `counter` 返回后仍然活着，被搬到堆上；每次调用 `counter()` 都会创建一份新的 `n`，所以 `c1` 和 `c2` 互不影响。
- `print(c1(), c1(), c2())`：输出 `1 2 1`。两次 `c1()` 共享同一个 `n`，`c2()` 是另一个闭包、另一个 `n`。如果把 `local c1, c2 = counter(), counter()` 改成 `local c1 = counter(); local c2 = c1`，两者就会共享，输出变成 `1 2 3`。
- `local function join(sep, ...)`：`...` 只能出现在变长参数函数的函数体里。`select("#", ...)` 数的是实参个数，包含 `nil`；`{ ... }` 则会把尾部 `nil` 丢掉，两者对不上时优先相信 `select`。


## 完整示例代码

```lua
-- lua-02 完整示例：多返回值、变长参数、闭包与尾调用
-- 运行：lua basic-02.lua（Lua 5.3 / 5.4 均可）

local function divmod(a, b)
  return a // b, a % b
end

local q, r = divmod(17, 5)
print(q, r)                  -- 3	2
print((divmod(17, 5)))       -- 3：括号强制只取第一个

-- select("#", ...) 数真实个数（nil 也算），select(i, ...) 逐个取
local function stats(...)
  local n = select("#", ...)
  local total = 0
  for i = 1, n do
    local v = select(i, ...)
    if type(v) == "number" then
      total = total + v
    end
  end
  return n, total
end

print(stats(1, nil, 3, "x")) -- 4	4
print(stats())               -- 0	0

-- table.pack 用 n 字段保住尾部的 nil
local function pack_all(...)
  return table.pack(...)
end

local p = pack_all("a", nil, "c")
print(p.n, p[1], p[3])       -- 3	a	c

-- 每次调用 make_counter 都会产生一份独立的 upvalue
local function make_counter(start)
  local n = start or 0
  return function(step)
    n = n + (step or 1)
    return n
  end
end

local c1 = make_counter(10)
local c2 = make_counter()
print(c1(), c1(5), c2())     -- 11	16	1

-- while 只有一个共享变量，必须用 local j = i 固定当轮的值
local fns = {}
local i = 1
while i <= 3 do
  local j = i
  fns[i] = function() return j * 10 end
  i = i + 1
end
print(fns[1](), fns[2](), fns[3]()) -- 10	20	30

-- 尾调用复用栈帧，十万层也不会爆栈
local function countdown(n)
  if n == 0 then
    return "done"
  end
  return countdown(n - 1)
end
print(countdown(200000))     -- done

-- 函数是一等值，可以当参数转发；... 只有在最后一位才完整展开
local function apply(f, ...)
  return f(...)
end
print(apply(math.max, 3, 9, 2)) -- 9
```

## 四、三个常见误区

### 误区一：多返回值会一路自动传下去

现象：`local total = stats()` 只拿到第一个返回值；`{ stats(), 0 }` 里只剩一个；`"count=" .. stats()` 直接报错或只拼第一个。

为什么错：展开只发生在「表达式列表的最后一位」。赋值、表构造、函数实参、`return` 都遵循这条规则；一旦后面还有别的表达式，或者被括号包住，就只剩第一个值。`and`/`or`、算术、拼接这些运算符只接受单值，也会截断。

正确做法：要接几个就写几个变量；要整体保留就用 `table.pack`；要把多个值转发给另一个函数，就让调用处于最后一个实参的位置，或者用 `table.unpack(t, 1, t.n)` 显式展开。

### 误区二：闭包捕获的是创建时的值

现象：循环里注册的回调全部返回最后一个值；以为 `local f = function() return x end` 之后改 `x` 不会影响 `f()`。

为什么错：闭包捕获的是变量（upvalue），不是快照。变量之后怎么变，闭包读到的就是什么。`for` 每轮会关闭上一轮的 upvalue，所以看起来像「按值捕获」；`while` 只有一个共享变量，立刻就暴露了。多个闭包捕获同一个变量时，它们看到的是同一份存储。

正确做法：需要固定当轮的值，就在循环体里 `local j = i`，捕获 `j`；需要每个回调独立状态，就用工厂函数为每个回调创建独立的局部变量；确实需要共享状态时才捕获外层变量，并在注释里写明这是有意的。

### 误区三：`return f(x)` 和 `return (f(x))` 都是尾调用

现象：以为写了尾递归就不会爆栈，结果加了括号或加了一个 `+ 1` 之后照样 `stack overflow`；或者反过来，尾调用把栈压没了，traceback 里看不到出错的那一层。

为什么错：尾调用的条件是「`return` 后面只有一个函数调用，且它的返回值不再参与任何运算」。括号强制取单值、`+ 1` 要等调用返回后相加，都会让当前帧在调用返回后还有活干，因此不能复用；`pcall` 里的 `f` 也不是尾调用，因为结果要打包成 `ok, err`。尾调用优化本身是语言规范行为，5.3/5.4 都保证。

正确做法：要享受尾调用就把递归写成 `return recurse(...)`，累加器作为参数传进去；要保留调用栈用于调试，就别依赖尾调用，或者显式记录日志。不要在「需要 traceback」的路径上做尾递归。

## 五、边界与代价

- 返回值超过三个就该考虑 table。`return id, name, age, email, created_at` 这种签名，调用方记不住顺序，加字段时到处改；返回一张带字段名的表更可读，代价是一次分配。两个值（`value, err` 或 `x, y`）是多返回值最舒服的区间。
- `nil, err` 约定和异常是两套错误模型。前者要求调用方每次都检查，漏检就变成「把 nil 当对象用」；后者（`error` + `pcall`）把错误集中处理，但会打断正常控制流。同一个项目里最好只选一套。
- 闭包会延长变量的生命周期。事件监听、缓存、定时器里捕获了大 table 或请求上下文，只要回调没被注销，整条引用链都不会被回收——这是 Lua 服务内存缓慢上涨的常见原因。
- 尾调用优化牺牲了调用栈。递归深度不再是问题，但 traceback 会缺帧，线上定位「第几层递归出错」会变难；有些调试器和 profiler 也会把尾调用合并。对需要审计调用链的业务代码，这不是免费的。
- 反例：热路径上为了「优雅」把每个元素都包成闭包传进 `map`，每秒几十万次分配，GC 会把延迟打上来；这种场景用显式循环反而更快也更好读。把 `...` 透传多层也会让参数含义只存在于文档里。

## 六、动手任务

实现 `map(f, ...)`：对变长参数里的每个值调用 `f`，返回一张保留位置的表，并用 `n` 字段记录真实个数（包括 `nil` 占的位置）。

要求：

1. 不能用 `{ ... }` 直接构造结果，因为它会丢掉尾部的 `nil`；用 `select("#", ...)` 拿个数，用 `select(i, ...)` 逐个取。
2. 返回的表满足 `t.n == 3`，且 `t[1] == 2`、`t[2] == nil`、`t[3] == 6`。
3. 用 `table.unpack(t, 1, t.n)` 展开后 `print`，预期输出 `2 nil 6`。
4. 再写一个 `filter(pred, ...)`，只保留 `pred(v)` 为真的值，返回同样带 `n` 的表；用 `filter(function(x) return x % 2 == 1 end, 1, 2, 3, 4, 5)` 验证，预期 `3` 个元素、`1 3 5`。
5. 故意把 `map` 写成用 `{ ... }` 收集参数，跑一遍，观察 `t.n` 和 `#t` 的差异，把原因写进注释。

预期输出：

```text
2 nil 6
3
1 3 5
```

如果再想一步：把 `map` 改成「先打包成表再遍历」，哪些地方会变慢？把答案写进一行注释。

## 七、一句话总结

- 多返回值只在表达式列表最后一位展开；赋值按变量个数调整，括号强制取一个。
- `select("#", ...)` 数真实个数，`table.pack` 保留 `nil`，`table.unpack` 负责反向展开。
- 闭包捕获变量而不是值；`for` 每轮新变量，`while` 共享同一个变量。
- 尾调用要求 `return` 后只有一个裸调用；它能省栈，也会让 traceback 缺帧。
- 函数是一等值，但闭包有分配成本；热路径上用局部变量和显式循环，比堆闭包更可控。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/lua)
- 🧭 章节导航：[← 上一篇：01 · 变量、1-based 索引与唯一的 table](/blog/posts/lua-roadmap-01-variables-and-tables/) ｜ [路线目录](/blog/lua-roadmap/) ｜ [下一篇：03 · metatable 与「Lua 怎么做面向对象」 →](/blog/posts/lua-roadmap-03-metatables-and-oop/)
