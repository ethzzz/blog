---
title: "05 · 错误处理与协程：pcall 与 coroutine"
published: 2026-12-13T11:30:00+08:00
description: "一个每天凌晨跑的同步任务，包了一层保护调用："
tags: ["Lua", "进阶", "学习路线"]
category: "Lua学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[Lua 脚本与嵌入式实战](/blog/lua-roadmap/) · 阶段 2（进阶）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/lua)。

## 一、先看一个会出事的场景

一个每天凌晨跑的同步任务，包了一层保护调用：

```lua
local ok, err = pcall(sync_orders)
if not ok then
  print("同步失败", err)
end
```

某天早上日志里只有一行：

```text
同步失败	attempt to index a nil value (field 'items')
```

`sync_orders` 有八十多行，中间调了三个工具函数。`items` 是谁的字段？不知道。错误消息里的位置指向某个通用函数内部，而那个函数被五个业务入口共用。为了找到是哪次调用传了空值，只能一行行加打印，花掉两个小时。原因不是错误没被捕获，而是捕获的姿势不对：`pcall` 只返回错误对象，不返回调用栈；等它返回时，出错的那几层栈帧已经被丢掉了。

第二个场景是错误信息本身。库里这样写：

```lua
local function validate(cfg)
  if not cfg.region then
    error("invalid config")
  end
end
```

调用方拿到的消息是 `lib/config.lua:3: invalid config`，位置指向库内部，而不是「你传的 cfg 少了 region」这一行。更糟的是消息是纯字符串，调用方没法按错误类型分支，只能 `string.find` 匹配文案——文案一改，上层逻辑全废。

第三个场景是我对协程的误解。为了让一段十万次的循环「不阻塞」，我把它塞进协程：

```lua
local co = coroutine.create(function()
  for i = 1, 100000 do heavy(i) end
end)
coroutine.resume(co)
print("主流程继续")
```

`resume` 返回之前，主流程什么都没做。协程在第一次 `yield` 之前就是同步执行的，而这段代码里根本没有 `yield`，所以它跑完整个循环才回来。我把「协程」当成了「线程」。

第四个场景最贵。请求入口用 `pcall` 包住整个处理器，失败后只记一行日志，然后继续用半初始化的对象往下走，结果写入了半条订单，第二天对账才发现。错误被捕获了，但状态没有被回滚，这比直接崩掉更难查。

这四个场景对应四件事：错误要带栈、错误要结构化、协程不是并行、捕获之后要决定「继续还是终止」。它们都属于同一节：`error` / `pcall` / `xpcall` 与 `coroutine`。

## 二、原理：错误对象、保护调用、协程

先看错误。`error(message, level)` 可以抛**任意值**，不只是字符串——table、数字、甚至 nil 都行。`level` 只影响字符串消息前面的位置前缀：`level` 为 0 不加位置；为 1（默认）指向调用 `error` 的那一行；为 2 指向「调用者的调用者」。所以库函数里想让位置落在调用方，可以传 2；但更稳的做法是抛一个带 `code` 字段的 table，让上层自己决定怎么展示和分支。

`pcall(f, ...)` 是一次保护调用：成功返回 `true` 加上 `f` 的全部返回值；失败返回 `false` 加上错误对象，**原样返回，不做 tostring**。这一点很关键：如果抛的是 table，`pcall` 给你的就是那张 table，你可以直接读 `err.code`，不需要解析字符串。

`xpcall(f, handler, ...)` 多一个 message handler。handler 在栈展开**之前**被调用，这是它和 `pcall` 的本质区别，也是唯一能拿到完整 traceback 的时机。handler 的返回值会成为 `xpcall` 的第二个返回值，所以最常见的写法是 `debug.traceback`。注意 handler 自己也在栈上：`level 1` 是 handler，`level 2` 才是出错的位置。

`assert(v, msg)` 是 `error` 的语法糖：`v` 为 false 或 nil 时等于 `error(msg)`（默认消息是 "assertion failed!"），否则**原样返回所有参数**。所以 `return assert(tonumber(x), "bad")` 既是校验又是转发，省掉一个临时变量；代价是它会给消息加上位置前缀，而且 `assert` 失败属于「编程错误」，不该拿来处理用户输入。

实际项目里错误分三档：可预期的失败（文件不存在、网络超时）用返回值 `nil, err`；违反前置条件（参数类型不对、状态机走错）用 `assert` 或 `error`；请求或进程边界用 `xpcall` 记一次带栈的日志，再转换成对外错误。三档混用，就会出现「什么都 pcall、什么都不处理」的代码。

再看协程。`coroutine.create(f)` 返回一个 thread，初始状态是 `suspended`。`coroutine.resume(co, ...)` 从挂起点恢复执行，参数会成为 `yield` 的返回值；协程里 `coroutine.yield(...)` 的参数会成为 `resume` 的返回值（第一个固定是 `true`）。状态只有四种：`suspended`（没跑或刚让出）、`running`（正在跑）、`normal`（它 resume 了别人，自己在等）、`dead`（函数返回或出错）。对 `dead` 的协程再 `resume`，返回 `false` 和 `cannot resume dead coroutine`。

`coroutine.wrap(f)` 把协程包成一个普通函数，调用即 `resume`；区别是出错时它**直接抛**，而不是返回 `false`，所以用 `wrap` 的地方要自己再套 `pcall`。

关键限制：协程是协作式的，只在 `yield` 和 `resume` 处切换，没有抢占、没有并行、没有锁。一个不让出的循环会卡住整个 Lua 状态，两个协程也不可能同时读写同一张表。`yield` 不能跨 C 调用边界：从 5.2 起 `pcall` 和多数元方法可以 yield，5.1 不行；主线程不能 yield（`coroutine.isyieldable()` 在主线程返回 false）。5.4 多了 `coroutine.close`，用来触发 to-be-closed 变量，5.3 没有。

协程里的错误同样走 `resume` 的返回值：`false` 加错误对象，协程随即变成 `dead`。也就是说，协程不会「自己重试」，错误必须由 resume 的一方处理。

生产者-消费者是最小可用模型：生产者每算出一个值就 `yield`，消费者 `resume` 一次取一个；控制权在两边来回，但同一时刻只有一个在跑。它解决的是「把多步流程写成顺序代码」的问题，不是「让多件事同时发生」的问题。

## 三、代码逐行

```lua
local function load_user(id)
  if type(id) ~= "string" then
    error({ code = "BAD_ID", got = type(id) }, 0)
  end
  return { id = id, name = "user-" .. id }
end

local ok, user = pcall(load_user, 42)
print(ok, type(user))                            -- false    table
if not ok then print(user.code, user.got) end    -- BAD_ID   number

local function handler(e)
  local text = type(e) == "table" and (e.code or "UNKNOWN") or tostring(e)
  return text .. "\n" .. debug.traceback("", 2)
end
local ok2, tb = xpcall(load_user, handler, nil)
print(ok2, tb:find("stack traceback", 1, true) ~= nil)   -- false    true
```

逐行说明：

1. `error({ code = "BAD_ID", got = type(id) }, 0)`：抛一张 table。`level` 对非字符串错误对象没有意义，写 0 是为了表明「我不需要位置前缀」。如果这里写 `error("BAD_ID")`，上层就只能拿到字符串，`code` 和 `got` 都得靠解析。
2. `local ok, user = pcall(load_user, 42)`：`pcall` 的第一个参数是函数，后面的参数原样传进去。失败时 `user` 不是 nil，而是那张错误 table——这是最容易踩的坑，很多人写 `if not user then`，永远不成立。
3. `print(ok, type(user))`：输出 `false` 和 `table`。`pcall` 不做字符串化，`type` 能直接看出拿到的是结构化错误。
4. `print(user.code, user.got)`：只有 `ok` 为 false 时才读这些字段。成功时 `user` 是用户表，读 `.code` 得到 nil，不会报错，但逻辑已经错了。先判 `ok` 是所有保护调用的第一条纪律。
5. `local text = type(e) == "table" and (e.code or "UNKNOWN") or tostring(e)`：handler 里必须自己决定怎么把错误对象变成字符串。直接 `tostring(e)` 会得到 `table: 0x...`，日志里毫无用处；直接 `e.code` 又会在字符串错误上崩掉。
6. `return text .. "\n" .. debug.traceback("", 2)`：`level 2` 让栈从「触发错误的那一层」开始，而不是从 handler 自己开始。`debug.traceback` 返回的是字符串，成本跟栈深度成正比，所以只在错误路径调用。
7. `xpcall(load_user, handler, nil)`：第三个参数 `nil` 会传给 `load_user`，触发类型检查失败。注意 `xpcall` 的额外参数是 5.2 起才支持的；在更老的版本里只能包一层闭包。


## 完整示例代码

```lua
-- lua-05：错误处理与协程（Lua 5.3 / 5.4 可直接运行）

-- 1) error 的 level：0 不带位置，1（默认）带出错位置
local function fail(level) error("boom", level) end
local _, e0 = pcall(fail, 0)
local _, e1 = pcall(fail, 1)
print(e0)                                          -- boom
print((e1:gsub("^.-:%d+: ", "")))                  -- boom（位置前缀被剥掉）
print(e0 ~= e1)                                    -- true

-- 2) 错误对象可以是 table：pcall 原样返回，不做字符串化
local function parse_amount(text)
  local n = tonumber(text)
  if not n then error({ code = "BAD_AMOUNT", value = text }) end
  return n
end
local ok, err = pcall(parse_amount, "12x")
print(ok, type(err), err.code, err.value)          -- false table BAD_AMOUNT 12x

-- 3) xpcall：handler 在栈展开前执行，所以拿得到完整调用栈
local function handler(e)
  return debug.traceback(tostring(e), 2)
end
local ok2, tb = xpcall(function() error("inner") end, handler)
print(ok2)                                         -- false
print(tb:find("stack traceback", 1, true) ~= nil)  -- true

-- 4) assert 成功时原样返回所有参数，可以「校验 + 解包」一步完成
local function pair(s)
  local a, b = s:match("^(%d+):(%d+)$")
  return assert(tonumber(a), "格式错误: " .. s), assert(tonumber(b))
end
print(pair("3:4"))                                 -- 3    4
local ok3, e3 = pcall(pair, "3-4")
print(ok3, (tostring(e3):gsub("^.-:%d+: ", "")))   -- false 格式错误: 3-4

-- 5) 协程：生产者 yield，消费者 resume；状态只有 4 种
local co = coroutine.create(function(n)
  for i = 1, n do coroutine.yield("item-" .. i) end
  return "done"
end)
print(coroutine.status(co))                        -- suspended
print(coroutine.resume(co, 2))                     -- true    item-1
print(coroutine.resume(co))                        -- true    item-2
print(coroutine.resume(co))                        -- true    done
print(coroutine.status(co))                        -- dead
print(coroutine.resume(co))                        -- false   cannot resume dead coroutine

-- 6) wrap：包成普通函数，出错时直接抛，而不是返回 false
local gen = coroutine.wrap(function()
  for i = 1, 3 do coroutine.yield(i * i) end
end)
print(gen(), gen(), gen())                         -- 1    4    9

-- 7) 协程里也能 pcall；从 5.2 起允许跨 pcall yield
local co2 = coroutine.create(function()
  local ok4, e4 = pcall(function()
    coroutine.yield("before-error")
    error("boom")
  end)
  local plain = (tostring(e4):gsub("^.-:%d+: ", ""))   -- 只留消息正文
  coroutine.yield(tostring(ok4) .. " " .. plain)
  return "end"
end)
print(coroutine.resume(co2))                       -- true    before-error
print(coroutine.resume(co2))                       -- true    false boom
print(coroutine.resume(co2))                       -- true    end

-- 8) 协程不会并行：两个协程在 yield 处交替，顺序完全由 resume 决定
local trace = {}
local a = coroutine.create(function()
  trace[#trace + 1] = "A1"
  coroutine.yield()
  trace[#trace + 1] = "A2"
end)
local b = coroutine.create(function()
  trace[#trace + 1] = "B1"
  coroutine.yield()
  trace[#trace + 1] = "B2"
end)
coroutine.resume(a) coroutine.resume(b)
coroutine.resume(a) coroutine.resume(b)
print(table.concat(trace, " "))                    -- A1 B1 A2 B2
```

## 四、三个常见误区

### 误区一：pcall 之后不看 ok，或者把 err 当字符串

现象：`local ok, res = pcall(f); return res` 把错误对象当结果返回；或者 `err:match("timeout")` 在 table 错误上抛出 "attempt to index a table value"，真正的错误被二次错误掩盖。原因：`pcall` 的第二个返回值在失败时是错误对象，类型不确定。正确做法：永远先判 `ok`；需要字符串时先 `type(err)` 分支，或者在项目里约定「所有错误对象都是带 code 的 table」，并在边界统一转换。

### 误区二：用 pcall 包住整个请求，失败后继续跑

现象：日志里有一条「失败」，接口却返回了 200，数据库里留下半条记录。原因：捕获错误的目的是「决定怎么处理」，不是「让错误消失」；`pcall` 只保护调用，不回滚状态。正确做法：在真正能处理的那一层捕获（单个外部调用、单个可跳过条目），捕获后要么重试、要么跳过并记录、要么向上抛；请求边界捕获后必须把响应标记为失败。

### 误区三：以为协程能并行、能加速

现象：把 CPU 密集的循环塞进协程，主流程照样卡住；或者两个协程读写同一张表，担惊受怕地加锁。原因：协程是单线程内的协作式切换，没有并行，也没有 race；不让出就一直占着。正确做法：协程用来表达「多步流程」和「生产者-消费者」，CPU 密集任务要么分片后主动 `yield`，要么交给宿主的多线程、多进程。

## 五、边界与代价

`pcall` 不是免费的。每次保护调用都要建立恢复点、保存现场，比直接返回 `nil, err` 贵；在百万行级别的解析循环里，每行套一个 `pcall` 是典型的反例——正确做法是在循环外捕获一次，或者用返回值表达可预期失败。

`xpcall` 加 `debug.traceback` 的成本更高：要遍历栈、拼字符串。只在错误路径构造，不要每个请求都提前构造一份「备用栈」。如果错误量很大，还要限流，否则日志本身会成为瓶颈。

协程有独立栈，创建和保活都有内存成本。几万个协程同时存在时，光栈就会占掉可观的内存；而且调度、超时、取消都没有内建支持，全部要自己写。用协程池之前先算一笔账：真的需要几万个并发流程，还是只需要一个队列。

版本差异也要注意。5.1 不能跨 `pcall` yield，5.2 才可以；5.3 有 `coroutine.isyieldable`，5.4 才有 `coroutine.close`。一个库如果要在 5.1 到 5.4 都能跑，就别在 `pcall` 里面 `yield`。

反例：把协程当「异步 IO」用。Lua 本身没有事件循环，`yield` 之后如果没有人 `resume`，这个协程就永远停在 `suspended`，既不会超时也不会报错。异步能力来自宿主（OpenResty 的 cosocket、Skynet 的调度器），不是来自 `coroutine` 这个库。

还有一个隐蔽的代价：错误对象如果携带了大的上下文（整个请求体、用户列表），它会一直活到被丢弃为止；把错误对象塞进队列慢慢处理，等于把这些数据钉在内存里。错误对象应该只放 `code`、简短消息和必要的定位字段。

## 六、动手任务

实现两个工具，并用验收代码检查。

1. `retry(fn, times)`：最多调用 `times` 次，成功返回结果；全失败返回 `nil` 和最后一次的错误对象。要求记录尝试次数，且不吞掉错误类型。
2. `paged(items, size)`：返回一个 `coroutine.wrap` 的生成器，每次 `yield` 一页（数组），最后一页可以不足 `size`。

验收：

```lua
local tries = 0
local function flaky()
  tries = tries + 1
  if tries < 3 then error({ code = "TEMP" }) end
  return "ok"
end
print(retry(flaky, 3), tries)          -- ok    3
print(retry(function() error("boom", 0) end, 2))   -- nil    boom

local pages = {}
for page in paged({ 1, 2, 3, 4, 5 }, 2) do
  pages[#pages + 1] = table.concat(page, ",")
end
print(table.concat(pages, " | "))      -- 1,2 | 3,4 | 5
```

做完再加两个实验：把 `retry` 里的 `pcall` 换成 `xpcall` 加 `debug.traceback`，确认最终错误里能看到栈；把 `paged` 的 `wrap` 换成 `create` 加手写 `resume` 循环，确认你能自己处理 `false` 和 `dead`。

## 七、一句话总结

- `error` 能抛任意值，`level` 只决定字符串消息的位置前缀，0 表示不加。
- `pcall` 返回 `true` 加结果或 `false` 加错误对象；`xpcall` 的 handler 在栈展开前运行，是拿 traceback 的唯一时机。
- `assert` 成功时原样返回所有参数，失败时等价于 `error`，适合表达前置条件而不是用户输入错误。
- 协程是协作式控制流：四种状态、只在 yield/resume 处切换、不并行；`wrap` 出错直接抛。
- 捕获之后必须决定重试、跳过还是终止；`pcall` 保护调用，但不回滚状态。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/lua)
- 🧭 章节导航：[← 上一篇：04 · 迭代器与泛型 for：pairs 和 ipairs 的区别](/blog/posts/lua-roadmap-04-iterators-pairs-ipairs/) ｜ [路线目录](/blog/lua-roadmap/) ｜ [下一篇：06 · 调试与错误定位 →](/blog/posts/lua-roadmap-06-debugging-and-traceback/)
