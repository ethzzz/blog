---
title: "11 · 性能：局部变量、table 复用与 LuaJIT"
published: 2026-12-13T14:30:00+08:00
description: "某个运营后台要导出 12 万行订单，脚本长这样："
tags: ["Lua", "精通", "学习路线"]
category: "Lua学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[Lua 脚本与嵌入式实战](/blog/lua-roadmap/) · 阶段 4（精通）· 预计 50 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/lua)。

## 一、先看一个会出事的场景

某个运营后台要导出 12 万行订单，脚本长这样：

```lua
local out = ''
for i = 1, #rows do
  out = out .. rows[i].id .. ',' .. rows[i].amount
end
write_file(out)
```

在测试环境 500 行数据上它跑 3 毫秒，上线后 40 分钟没结束，最后被网关超时切断。原因不是磁盘慢，而是 `..` 每次都会新建一个字符串并把左边整串复制一遍：拼到第 n 行时已经复制了大约 n²/2 个字符，12 万行就是十亿级别的字节搬运。同一份数据改成 `table.concat` 之后是 0.4 秒。

第二个现象更隐蔽：一个每帧跑的战斗结算，逻辑没改，只是把配置从「每次查全局表」改成「函数开头读进局部变量」，帧耗时从 9ms 降到 6ms。第三个现象：把服务从 Lua 5.3 换成 OpenResty（LuaJIT）后，一个用了 `//` 和 `&` 的模块直接语法报错，整个服务起不来。

这三件事分别是：字符串分配的复杂度、变量访问的路径长度、运行时方言的边界。它们都被叫作「性能」，但需要三套不同的判断。

## 二、原理：它到底怎么运作

Lua 是寄存器式虚拟机。编译期每个函数的局部变量就分配到固定的栈槽（register），访问是一条 `GETLOCAL` 或 `SETLOCAL` 加一个整数下标，等价于数组取值；而全局变量根本不是「变量」：5.2 起所有全局访问都编译成 `_ENV.name`，`_ENV` 是这个 chunk 的一个 upvalue 表，所以 `x` 实际是一次哈希查找（`GETTABUP`）。如果 `_ENV` 有元表且 `__index` 是函数，还要多一次函数调用。这就是「把全局读进局部」有效的全部原因：不是玄学，是少了一次哈希。

字符串方面，短字符串（5.3 里是不超过 40 字节）会被驻留到全局字符串表，相同内容只存一份，相等比较退化成指针比较；长字符串不驻留，`==` 要逐字节比较。`..` 每次都分配一个新字符串并复制两侧内容，所以「循环里累加」的复制量是 O(n²)。`table.concat` 先算总长度、一次分配、逐段拷贝，是 O(n)，中间不产生任何临时字符串。

table 内部是数组部分加哈希部分。顺序写 `t[i]`（i 从 1 递增）直接落数组部分，摊还 O(1)；写 `t[#t+1]` 每次都要先求 `#t`，而 `#` 在数组部分上是二分找边界，是 O(log n)。一旦 key 混用（数字和字符串混着写），会触发 rehash，扩容按 2 的幂，一次 rehash 要把所有 key 重新分布。构造器 `{1,2,3}` 在编译期就算好了数组部分大小，比「先建空表再逐个塞」少一次扩容。

分配与 GC 是一体的：每次分配都在给 GC 记账。短命 table 和字符串越多，GC 越频繁，扫描时间直接吃 CPU；复用 table 减少的是分配次数，不是「占用」。这就解释了为什么「复用」在帧循环里有效，在一次性初始化里毫无意义。

再补一个常被忽略的细节：`#` 的复杂度只在数组部分有明确边界时才可靠。表里有空洞（`t[1]=1`、`t[3]=3`）时，`#t` 返回 1 还是 3 是没有保证的，任何依赖它的循环都会变成不确定行为。顺序追加的表没有这个问题，所以 `t[i] = v` 不只是快，语义也更稳。

LuaJIT 不是「更快的 Lua」，是另一套实现。它做 trace 编译：记录热循环实际走过的路径，生成机器码；一旦遇到没有实现的操作（NYI），当前 trace 中止，回退到解释器，而且下次还会再试。它是 5.1 语义加少量 5.2 扩展（比如 `goto`），没有整数子类型，没有 `//`、`&`、`|`、`~`、`<<`、`>>`，没有 `<close>`，也没有 5.4 的分代 GC。它有 `table.new(narray, nhash)` 这类非标准扩展，PUC Lua 上没有对应物。

基准测试本身也有方法论：`os.clock()` 返回本进程消耗的 CPU 时间（不含阻塞等待），精度通常是毫秒级。测的时候必须预热，跑多轮取中位数，并且保证两边做的是同一件事——很多「优化了 3 倍」的结论，其实是两次跑的输入不一样。

## 三、代码逐行

完整程序在 code 字段，三组对照实验：全局 vs 局部、`..` vs `table.concat`、新建 vs 复用 table。

```lua
local function bench(label, f)
  f()                          -- 预热
  local t0 = os.clock()
  local r = f()
  print(string.format('%-20s %7.4f s  %s', label, os.clock() - t0, tostring(r)))
end

local function local_sum()
  local s, c = 0, counter      -- 只读一次全局
  for i = 1, N do s = s + c end
  return s
end
```

1. `f()` 预热 —— 第一次调用要付代码加载、分支预测、JIT trace 编译的成本；把它算进计时，短任务的结果会被一次性开销淹没。
2. `local t0 = os.clock()` —— 用 CPU 时间而不是 `os.time()`（精度只有秒）。要测挂钟时间得用宿主提供的高精度时钟，标准库没有。
3. `local s, c = 0, counter` —— 把全局读进局部，循环体里只剩栈槽加法。少写这个 `c`，每次迭代都要走一次 `_ENV` 哈希查找。
4. `s = s .. 'x'` —— 每次迭代分配新字符串并复制 `s` 的全部内容，M 为 20000 时累计复制约 2 亿字节，同时制造 2 万个待回收字符串。
5. `buf[i] = 'x'` —— 顺序下标直接落数组部分；写成 `buf[#buf+1]` 每次都要二分求长度，是同一件事的慢版本。
6. `table.concat(buf)` —— 只分配一次结果，长度已知，逐段拷贝，循环里不产生中间字符串。
7. `local t = { i, i+1, i+2 }` —— 每轮一次分配加一次构造；K 为 20 万次就是 20 万张短命表，全部要进 GC 的扫描队列。
8. `reuse[1], reuse[2], reuse[3] = ...` —— 多赋值、零分配；代价是状态残留，跨协程或重入时会读到上一轮的数据。


## 完整示例代码

```lua
-- perf.lua —— 三组对照：全局 vs 局部、两点拼接 vs table.concat、新建 vs 复用
-- 运行：lua perf.lua   （Lua 5.3 与 5.4 均可）
-- 输出形如（数字随机器与版本变化，看数量级和比值）：
--   global lookup           0.1860 s   0
--   local copy              0.0710 s   0
--   concat with ..          0.2340 s   20000
--   table.concat            0.0020 s   20000
--   fresh table             0.0410 s   20000500000
--   reused table            0.0180 s   20000500000
--   memory: ... KB

local N = 2000000                  -- 全局/局部对照的循环次数
local M = 20000                    -- 字符串对照的重复次数
local K = 200000                   -- table 对照的循环次数

local function bench(label, f)
  f()                              -- 预热：JIT 编译、缓存、分支预测都要先热起来
  local t0 = os.clock()
  local r = f()
  local dt = os.clock() - t0
  print(string.format('%-20s %7.4f s   %s', label, dt, tostring(r)))
  return dt
end

-- 1) 全局 vs 局部
counter = 0                        -- 故意留成全局变量
local function global_sum()
  local s = 0
  for i = 1, N do s = s + counter end   -- 每轮一次 _ENV 哈希查找
  return s
end
local function local_sum()
  local s, c = 0, counter          -- 全局只读一次
  for i = 1, N do s = s + c end    -- 循环体里全是栈槽访问
  return s
end

-- 2) 字符串：循环拼接 vs 一次性 concat
local function concat_loop()
  local s = ''
  for i = 1, M do s = s .. 'x' end     -- 第 i 轮复制 i 个字符
  return #s
end
local function concat_table()
  local buf = {}
  for i = 1, M do buf[i] = 'x' end     -- 顺序下标，直接落数组部分
  return #table.concat(buf)            -- 一次分配、逐段拷贝
end

-- 3) table：每轮新建 vs 复用同一张
local function fresh_table()
  local total = 0
  for i = 1, K do
    local t = { i, i + 1, i + 2 }      -- 每轮一次分配
    total = total + t[3]
  end
  return total
end
local reuse = {}
local function reuse_table()
  local total = 0
  for i = 1, K do
    reuse[1], reuse[2], reuse[3] = i, i + 1, i + 2   -- 零分配
    total = total + reuse[3]
  end
  return total
end

bench('global lookup', global_sum)
bench('local copy', local_sum)
bench('concat with ..', concat_loop)
bench('table.concat', concat_table)
bench('fresh table', fresh_table)
bench('reused table', reuse_table)

print(string.format('memory: %.0f KB', collectgarbage('count')))
```

## 四、三个常见误区

### 误区一：局部变量快，所以把一切都 local 化

现象：函数开头堆了二十个 `local xxx = M.xxx` 别名，性能没变，可读性和调试体验崩了。

原因：local 的收益只在热路径（百万次级别的循环）上成立；一次性的初始化、每请求只跑一遍的逻辑，省下的哈希查找连测量噪声都不到。而且 Lua 单函数最多 200 个 local 变量（5.3 与 5.4 的 `MAXVARS`），超了直接编译报错 `too many local variables`。

正确做法：只把循环体内反复读的全局与表字段提成局部；一次性代码保持可读，别为了「看起来优化过」加别名。

### 误区二：`table.concat` 永远比 `..` 快

现象：为了拼三个字段也建一张表，代码从一行变成四行，反而更慢。

原因：建表、写表、`concat` 有固定开销；而常量拼接在编译期就会被折叠，两次 `..` 的内联成本远低于一次表操作。只有「循环里未知次数的累加」才会退化成 O(n²)。

正确做法：固定少量拼接直接 `..`；循环累积、或最终长度可预估时用 `table.concat`；真要极致，先把每段放进预分配数组，最后 concat 一次。

### 误区三：换 LuaJIT 就自动快一个数量级

现象：把 PUC Lua 的模块搬到 OpenResty，一部分函数没变快，另一部分直接语法错误。

原因：LuaJIT 是 5.1 语义，`//`、位运算符、`<close>`、整数子类型都不存在；JIT 也只对「热且可编译」的路径生效，遇到 NYI 操作会中止 trace 回退解释器。短脚本、一次性脚本的收益接近于零，甚至因为编译开销更慢。

正确做法：先确认目标运行时（PUC 5.3/5.4 还是 LuaJIT），再决定能用哪些语法；需要双跑就限制在 5.1 交集。性能结论必须在目标运行时上测，不能拿 5.4 的 benchmark 推断 OpenResty。

## 五、边界与代价

微基准不能代替 profile。真实系统的瓶颈常在 IO、锁、序列化、GC 停顿，而不是某一行算术；先量出热点（分段 `os.clock`、宿主 profiler、火焰图），再谈优化，否则很容易把 3% 的路径优化两倍，然后宣布提升 100%。

手动复用 table 有正确性代价：复用意味着「上一次的数据还在」，忘记清空、跨协程共享、递归调用同一张表，都会变成难查的脏数据 bug。宁可在一个函数内复用，也不要跨模块共享一张 scratch 表。

可读性代价：`t[#t+1]` 比 `t[i]` 慢，但前者不依赖手写下标，改动时不容易错位。在非热路径上，正确性优先。

兼容性代价：为 LuaJIT 写的 `table.new`、FFI 代码不能跑 PUC Lua；反过来 5.3 的位运算在 LuaJIT 上是语法错误。一份代码要跑两个运行时，就得放弃两边的专有特性，这是持续成本，不是一次性成本。

反例：启动时读一次配置、拼三个字符串、遍历一百个元素的列表——对这些代码做「局部化 + 复用 + concat」是纯浪费，还会让 review 更难。

还有一个反直觉的结论：把 `t[#t+1]` 改成 `t[i]` 之后，如果这段代码每帧只跑几百次，性能差异会被 GC 的随机停顿完全掩盖；只有跑够多次，测量才有意义。基准测试真正要回答的不是「哪个更快」，而是「这个差异在我的调用频次下是否超过噪声」。

## 六、动手任务

写一个 `bench(f, rounds)`：跑 `rounds` 次，丢掉第一次（预热），返回剩余次数的中位数耗时。

用它对比三组，每组至少三轮：

1. `for i=1,N do t[#t+1] = i end` 对比 `for i=1,N do t[i] = i end`，N 取 100000；
2. 循环里 `s = s .. 'x'`（M 取 20000）对比 `table.concat`；
3. 循环里每次 `math.sin(i)`（查表加调 C 函数）对比先把 `math.sin` 存进局部再调用。

预期：第一组 `t[i]` 稳定更快，差距在小 N 下不明显、N 越大越明显；第二组是数量级差距；第三组通常在 10% 到 30% 之间，但会被噪声吃掉，需要多轮取中位数才看得出来。如果三轮结果连符号都不一致，就说明这个优化在你的场景里不值得做——这个结论同样有价值。

记录方式同样重要：把三轮的中位数、机器型号和 Lua 版本一起写进注释，缺了后两项的数字三个月后没人能复现，也就没人敢删这段「优化」。

## 七、一句话总结

- 全局访问等于一次 `_ENV` 哈希查找，热循环里把它读进局部。
- 循环里用 `..` 累加是 O(n²)，累积拼接交给 `table.concat`。
- 复用的收益是「少分配」，只在热路径上兑现，且要用正确性换。
- LuaJIT 是 5.1 方言，跨运行时之前先确认语法交集。
- 没有测量的优化都是猜测。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/lua)
- 🧭 章节导航：[← 上一篇：10 · GC 与弱表：把内存管起来](/blog/posts/lua-roadmap-10-gc-and-weak-tables/) ｜ [路线目录](/blog/lua-roadmap/) ｜ [下一篇：12 · 嵌入式实战：沙箱、热更新与服务端脚本 →](/blog/posts/lua-roadmap-12-embedded-sandbox-hotreload/)
