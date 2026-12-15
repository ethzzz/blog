---
title: "06 · 调试与错误定位"
published: 2026-12-13T12:00:00+08:00
description: "attempt to index a nil value (field 'wallet')"
tags: ["Lua", "进阶", "学习路线"]
category: "Lua学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[Lua 脚本与嵌入式实战](/blog/lua-roadmap/) · 阶段 2（进阶）· 预计 40 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/lua)。

## 一、先看一个会出事的场景

线上接口偶发 500，日志只有这一行：

```text
attempt to index a nil value (field 'wallet')
```

位置指向 `charge.lua:12`，而 `charge(user)` 是所有下单入口共用的函数。是哪个入口传了没有 `wallet` 的用户？是登录态里缺字段，还是查询漏了 join？日志给不出任何线索。于是开始在 `charge` 里加 `print(user.id)`，发版，等下一次复现——如果这个错误一天只出现两次，排查就按天计。

第二类场景是「本地永远复现不了」。某个只在生产出现的空指针，来自上游缓存的脏数据；你需要在出错时把入参、几个关键局部变量、调用链一次性留下来，而不是靠猜。但直接 `print` 整个对象也不行：一张订单表能打几百行，还可能带手机号、地址，日志既刷屏又违规。

第三个场景是性能。接口 P99 从 80ms 涨到 400ms，大家猜是 JSON 编码，于是换库、加缓存，折腾两天没变化。最后用 `os.clock` 分段一量，80% 的时间在 `table.sort` 的比较函数里；再用每千条指令采样一次的钩子一看，热点行就是那个比较函数里的字符串拼接。

第四个场景最普通：调试时加了 `print(token)`，上线忘了删。日志平台按关键字告警，一条 token 触发了安全审计。

这四个场景是同一件事的四个面：**你得在错误发生的那一刻、用可接受的成本、拿到足够的上下文**。Lua 给了三样工具：错误对象、`debug` 库、计时与钩子。用对了，定位是分钟级；用错了，就是加打印、发版、等复现。

## 二、原理：栈、错误对象与观测成本

先理解「错误发生时栈还在」。`error` 抛出后，如果没有人保护，Lua 会一路展开栈直到边界；`pcall` 捕获时也会展开。只有 `xpcall` 的 message handler 是在展开**之前**调用的——所以想看完整调用栈，只能在 handler 里调 `debug.traceback`。这不是风格问题，是时机问题：`pcall` 返回之后，出错的那几层栈帧已经不存在了，此时再 `debug.traceback` 只能看到当前这一层。

`debug.traceback([message [, level]])` 返回一个字符串：`level` 决定从哪一层开始（默认 1，即调用 `traceback` 的函数；2 是它的调用者），`message` 不是字符串时原样返回。它的成本与栈深度成正比，因为要逐帧取信息再拼接。

`debug.getinfo([thread,] level, what)` 返回一张表。`level` 0 是 `getinfo` 自己，1 是调用 `getinfo` 的函数，2 是再上一层——写「谁调了我」必须用 2，差一层就会把工具函数自己打出来。`what` 是一串字母，常用的有：`S`（源文件与行范围）、`l`（当前行）、`n`（函数名与名字来源）、`u`（参数与 upvalue 数量）、`f`（函数本身）、`L`（有效行表）。返回表里的关键字段是 `short_src`、`currentline`、`linedefined`、`what`（"Lua" / "C" / "main"）、`name`、`namewhat`、`nups`、`nparams`、`isvararg`。

配合 `debug.getlocal(level, index)` 可以读栈上的局部变量（负索引读变长参数），`debug.getupvalue(f, i)` 读闭包捕获的变量。这两样是「变量快照」的基础：出错时把入参和几个关键局部变量打出来，比打整个对象有用得多。

`debug.sethook(hook, mask, count)` 装钩子。`mask` 里的 `c` 是每次函数调用、`r` 是每次返回、`l` 是每一行；`count` 大于 0 时，每执行 `count` 条指令调用一次 hook。行钩子的开销极大——每行都要调一次 Lua 函数，慢一个数量级很常见；`count` 钩子便宜得多，适合采样。钩子会一直生效到 `debug.sethook()` 无参调用为止，忘了关，性能就一直是残废状态。

`os.clock()` 返回本程序消耗的 **CPU 时间**（秒），不包含等待 IO 的时间，适合比较两段纯计算；`os.time()` 是秒级墙钟，精度不够测函数。测性能要跑多轮、取中位数、先热身，并且知道 GC 会在某一轮插进来——单次测量几乎总是骗人的。

采样剖析的思路很简单：每 N 条指令记一次 `currentline`，跑完统计哪个行号出现最多，它就是近似热点。它不需要精确时钟，对长循环有效，对很短的函数有偏差（可能一次都没采到）；而且钩子本身会改变时序，所以结论只用来「找方向」，不用来「报数字」。

日志这块，原则是「边界记一次、字段结构化、敏感信息不落盘」。一条错误日志至少要有：时间、级别、请求 id、错误 code、可读消息、traceback。`print` 不是日志：没有级别、没有时间、无法按请求聚合。也不要在每一层都 `pcall` 加日志，同一个错误会被记五遍，真正的原因反而被淹没。

最后是读错误消息。Lua 5.3 起会在消息里带上变量种类，这直接决定你往哪找：

```text
attempt to index a nil value (global 'cfg')      -- 全局变量没赋值
attempt to index a nil value (local 'user')      -- 局部变量是 nil
attempt to index a nil value (field 'wallet')    -- 某个表的字段是 nil
attempt to index a nil value (upvalue 'cache')   -- 闭包捕获的是 nil
attempt to call a nil value (field 'save')       -- 函数名拼错/没 require
attempt to perform arithmetic on a nil value     -- 参与运算的是 nil
attempt to concatenate a nil value               -- 拼接的是 nil
```

看到 `(field 'x')` 就去查「谁构造了这个表、为什么少了 x」；看到 `(global 'x')` 基本就是拼写错误或初始化顺序问题。5.1 的消息格式不同（例如 `attempt to index global 'x' (a nil value)`），照搬 5.3 的关键字去搜日志会搜不到。

## 三、代码逐行

```lua
local function trace_error(fn, ...)
  local ok, err = xpcall(fn, function(e)
    local text = type(e) == "table" and (e.code or "UNKNOWN") or tostring(e)
    return text .. "\n" .. debug.traceback("", 2)
  end, ...)
  return ok, err
end

local function read_limit(cfg)
  return cfg.limits.requests        -- cfg.limits 为 nil
end

local ok, text = trace_error(read_limit, {})
print(ok)                                        -- false
print(text:find("stack traceback", 1, true) ~= nil)   -- true
print(text:find("trace_error", 1, true) ~= nil)       -- true
```

逐行说明：

1. `xpcall(fn, function(e) ... end, ...)`：三个位置分别是「被保护的函数」「消息处理器」「传给函数的参数」。参数用 `...` 透传，这样 `trace_error` 可以当通用的保护层用，不需要为每个函数写一个闭包。
2. `type(e) == "table" and (e.code or "UNKNOWN") or tostring(e)`：先判断错误对象类型。直接 `tostring(e)` 对 table 会得到地址，对排查没用；而直接读 `e.code` 在字符串错误上会抛二次错误，把原始错误盖掉。
3. `debug.traceback("", 2)`：第二个参数 `2` 表示从「调用 traceback 的函数的上一层」开始，也就是真正出错的位置。写 1 会把 handler 自己也算进去，日志第一行永远是工具函数，误导性很强。
4. `return ok, err`：把 `xpcall` 的两个返回值原样传出去。调用方拿到的是 `false` 加「消息 + 栈」的字符串，可以直接写日志，也可以再包一层业务错误码。
5. `return cfg.limits.requests`：典型的 nil 索引。`cfg` 本身是 `{}`，所以错误是 `attempt to index a nil value (field 'limits')`；如果 `cfg` 是 nil，消息会变成 `(local 'cfg')`。消息里的种类直接告诉你该查哪一层。
6. `print(ok)`：输出 false。保护层不应该吞掉失败，只负责把上下文补齐，让上层决定重试还是返回。
7. `text:find("stack traceback", 1, true)`：第四个参数 `true` 表示纯文本查找，避免把字符串里的特殊字符当模式。检查日志内容时这点很重要，`traceback` 里包含 `(`、`[` 这类字符，用模式匹配容易误判。


## 完整示例代码

```lua
-- lua-11：调试与错误定位（Lua 5.3 / 5.4 可直接运行）

-- 1) 统一的上报口：xpcall 的 handler 在栈展开前拿到错误对象
local function report(err)
  local text = type(err) == "table" and (err.code or "UNKNOWN") or tostring(err)
  return debug.traceback(text, 2)
end

local function charge(user)
  return user.wallet.balance          -- wallet 为 nil 时在这里炸
end

local ok, tb = xpcall(function() return charge({ name = "u1" }) end, report)
print(ok)                                              -- false
print(tb:find("stack traceback", 1, true) ~= nil)      -- true

-- 2) 剥掉位置前缀，只留可读正文
local function msg(f, ...)
  local _, e = pcall(f, ...)
  return (tostring(e):gsub("^.-:%d+: ", ""))
end
print(msg(function() local u; return u.name end))       -- attempt to index a nil value (local 'u')
print(msg(function() return nil + 1 end))               -- attempt to perform arithmetic on a nil value
print(msg(function() return "a" .. nil end))            -- attempt to concatenate a nil value
print(msg(function() local t = {}; return t.f() end))   -- attempt to call a nil value (field 'f')

-- 3) debug.getinfo：0 是自己，1 是调用者
local function where()
  local info = debug.getinfo(1, "Sl")
  return info.what, info.currentline ~= nil
end
print(where())                                         -- Lua    true

-- 4) 精简栈：只要 short_src:line，最多 5 帧
local function stack(level, limit)
  local out, i = {}, level
  while #out < (limit or 5) do
    local info = debug.getinfo(i, "Sl")
    if not info then break end
    out[#out + 1] = info.short_src .. ":" .. tostring(info.currentline)
    i = i + 1
  end
  return table.concat(out, " <- ")
end
local function inner() error("deep") end
local function middle() inner() end
local ok2, text = xpcall(middle, function(e)
  return tostring(e) .. "\n" .. stack(2)
end)
print(ok2, text:find(" <- ", 1, true) ~= nil)          -- false true

-- 5) 变量快照：递归 dump，seen 防环，排序后输出稳定
local function dump(v, indent, seen)
  indent = indent or ""
  if type(v) ~= "table" then return tostring(v) end
  seen = seen or {}
  if seen[v] then return "<cycle>" end
  seen[v] = true
  local parts = {}
  for k, val in pairs(v) do
    parts[#parts + 1] = indent .. "  " .. tostring(k) .. " = " .. dump(val, indent .. "  ", seen)
  end
  table.sort(parts)
  return "{\n" .. table.concat(parts, "\n") .. "\n" .. indent .. "}"
end
local node = { id = "n1", tags = { "a", "b" } }
node.self = node                                       -- 自引用
print(dump(node))                                      -- 键按字典序，环打印成 <cycle>

-- 6) 计时：os.clock 是 CPU 时间，只用来做相对比较
local t0 = os.clock()
local sum = 0
for i = 1, 20000 do sum = sum + i end
local dt = os.clock() - t0
print(sum, dt >= 0)                                    -- 200010000  true

-- 7) 采样剖析：每 1000 条指令记一次当前行，钩子用完必须关
local hits, total = {}, 0
debug.sethook(function()
  local info = debug.getinfo(2, "Sl")
  if info and info.currentline then
    local key = info.short_src .. ":" .. info.currentline
    hits[key] = (hits[key] or 0) + 1
  end
end, "", 1000)
local function hot(n)
  local s = 0
  for i = 1, n do s = s + i % 7 end
  return s
end
for _ = 1, 20 do total = total + hot(20000) end
debug.sethook()
local top, best = nil, 0
for k, v in pairs(hits) do
  if v > best then top, best = k, v end
end
print(total > 0, top ~= nil, best > 0)                 -- true true true
```

## 四、三个常见误区

### 误区一：pcall 之后只打印错误消息

现象：日志里永远只有一行 "attempt to index a nil value"，没有调用链，也没有入参。原因：`pcall` 返回时栈已经展开，错误对象里只有消息和位置。正确做法：在边界用 `xpcall` 加 `debug.traceback` 作为 handler；如果确实只能用 `pcall`，就在错误消息里手工带上业务标识（订单号、用户 id），至少能定位到请求。

### 误区二：debug.getinfo 的层级算错

现象：日志里打印的「调用者」永远是日志工具自己，或者第一帧永远是 `debug.getinfo`。原因：`level 0` 是 `getinfo` 自己，`1` 是调用它的函数，`2` 才是上一层；而 `traceback` 的 `level 1` 是调用 `traceback` 的函数。两套编号都以「当前调用」为起点，但起点不同。正确做法：封装时先写死一个已知层级的测试用例，确认输出里出现的是业务函数名，再拿去用。

### 误区三：把 os.clock 当墙钟，或者长期开着行钩子

现象：测出来「这段只花了 3ms」，但用户感知是 300ms——因为时间花在等数据库，`os.clock` 不计等待；或者上线时忘了关 `debug.sethook`，QPS 直接掉一个数量级。原因：`os.clock` 是 CPU 时间；行钩子是每行一次函数调用。正确做法：CPU 用 `os.clock`，墙钟用宿主提供的单调时钟（或 `os.time` 加粗粒度统计）；钩子只在 profiling 时开，用 `count` 而不是 `l`，并且用 `pcall` 保证异常时也能关掉。

## 五、边界与代价

`debug` 库不是永远可用。很多嵌入式场景会把它整个移除，或者只保留白名单函数；沙箱里跑用户脚本时更是必须移除。依赖 `debug.traceback` 的日志代码到了这种环境会直接报 "attempt to index a nil value (global 'debug')"。稳妥写法是先探测：`local tb = debug and debug.traceback`，拿不到就降级成普通消息。

traceback 的构造成本与栈深度成正比，深度几十层时一次就是几微秒到几十微秒。每个请求都构造一份「备用栈」，在高 QPS 下就是纯浪费；只在错误分支构造，并且对同一错误只构造一次。

`debug.getinfo` 依赖调试信息。用 `luac -s` 编译会去掉行号和局部变量名，`currentline` 变成 -1、`name` 变成 nil，栈就只剩函数地址。发布版本如果 strip 了调试信息，就别指望线上栈能指到行——要么保留带符号的构建，要么在构建时把 `short_src` 映射回源码。

采样有偏差。执行时间极短的函数可能一次都采不到；LuaJIT 内联之后行号会失真；钩子本身改变时序，让「快」和「慢」的差距变小。采样适合回答「大概在哪」，不适合回答「慢了多少毫秒」——后者要用分段计时。

日志本身也有成本。同步写文件会阻塞；每条错误都带完整栈，磁盘和日志平台都会吃不消。做法是：错误日志限流（同一 code 每分钟最多 N 条）、栈只保留前若干帧、字段化之后按需查询。同时注意合规：手机号、token、地址不要进日志，宁可在日志里放一个可反查的 id。

反例：在每秒十万次的热函数里调用 `debug.traceback` 做「调用审计」，或者在 `__index` 元方法里 `dump` 整个表。前者让 CPU 直接翻倍，后者在元表链上递归，日志量随访问次数爆炸。观测代码必须比被观测的代码便宜一个数量级，否则它自己就是故障源。

## 六、动手任务

实现两个工具，并用验收代码检查。

1. `trace_error(fn, ...)`：返回 `ok` 和文本；失败时文本包含错误消息和最多 3 帧「文件:行号」，帧之间用 ` <- ` 连接；错误对象是 table 时取 `code` 字段。
2. `profile(fn)`：用 `debug.sethook` 的 `count` 模式（每 1000 条指令一次）统计 `currentline`，跑完关闭钩子，返回出现次数最多的行号和次数。

验收：

```lua
local function a() error("boom", 0) end
local function b() a() end
local function c() b() end

local ok, text = trace_error(c)
local frames = 0
for _ in text:gmatch("\n") do frames = frames + 1 end
print(ok, frames >= 3, text:find("boom", 1, true) ~= nil)   -- false true true

local line, hits = profile(function()
  local s = 0
  for i = 1, 200000 do s = s + i % 7 end
  return s
end)
print(line ~= nil, hits > 0)                                -- true true
```

做完再做一个对照实验：把 `trace_error` 里的 `xpcall` 换成 `pcall`，只在失败后调 `debug.traceback`，观察输出里还剩几帧——你会直观看到「栈已经展开」是什么意思。然后把 `profile` 的 `count` 改成 `1` 并加上行钩子，用 `os.clock` 对比开关钩子前后的耗时，记住这个倍数。

## 七、一句话总结

- 完整调用栈只能在栈展开前拿到：用 `xpcall` 加 `debug.traceback`，不要用 `pcall` 事后补。
- `getinfo` 的 0 是自己、1 是调用者；`traceback` 的 1 是调用它的函数，封装时先验证层级。
- 错误消息里的 `(global/local/field/upvalue 'x')` 直接告诉你该查哪一层，别只看行号。
- `os.clock` 是 CPU 时间，墙钟要另测；`count` 钩子适合采样，行钩子只在短时间 profiling 时开。
- 日志在边界记一次，带 code、消息、精简栈；不放敏感字段，不让观测代码比业务代码更贵。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/lua)
- 🧭 章节导航：[← 上一篇：05 · 错误处理与协程：pcall 与 coroutine](/blog/posts/lua-roadmap-05-pcall-and-coroutines/) ｜ [路线目录](/blog/lua-roadmap/) ｜ [下一篇：07 · 模块与 require：把代码组织起来 →](/blog/posts/lua-roadmap-07-modules-and-require/)
