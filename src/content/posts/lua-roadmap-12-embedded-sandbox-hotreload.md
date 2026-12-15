---
title: "12 · 嵌入式实战：沙箱、热更新与服务端脚本"
published: 2026-12-13T15:00:00+08:00
description: "某 API 网关允许业务方上传一段 Lua 做路由判定，宿主这样执行："
tags: ["Lua", "精通", "学习路线"]
category: "Lua学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[Lua 脚本与嵌入式实战](/blog/lua-roadmap/) · 阶段 4（精通）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/lua)。

## 一、先看一个会出事的场景

某 API 网关允许业务方上传一段 Lua 做路由判定，宿主这样执行：

```lua
local chunk = assert(load(script))
chunk()
```

上线一周出了三件事。第一件，有人写了 `while flag do end`，一个 worker 卡死，健康检查连续失败，节点被负载均衡摘掉，剩下两个节点跟着雪崩。第二件，脚本里 `os.getenv('DB_PASSWORD')` 把数据库密码读出来，写进了响应头。第三件，热更新只替换了入口函数，但之前挂起的协程还捕获着旧版配置，同一个请求前半段走新逻辑（运费 8 元）、后半段走旧逻辑（运费 12 元），对账时才发现。

三件事对应三个边界：**能力**（脚本能碰什么）、**时间**（跑多久算失控）、**版本**（新旧代码怎么共存）。三个边界里任何一个没封住，都不该让这段脚本上线。

## 二、原理：它到底怎么运作

Lua 从 5.2 起把「全局环境」做成了一个普通的 upvalue：`_ENV`。函数体里每一处 `x` 都编译成 `_ENV.x`，`_ENV` 本身是这个 chunk 的一个 upvalue，可以按需替换。`load(chunk, chunkname, mode, env)` 的第四个参数就是干这个的：传入的表会成为新 chunk 的 `_ENV`。传一张空表，脚本里就没有 `os`、没有 `io`、没有 `require`、没有 `print`——因为名字解析全部落在这张空表上。

但 `_ENV` 只是**名字解析的边界，不是安全边界**。它挡不住四类事：死循环，因为完全不涉及全局名；无限分配，`string.rep('x', 1e9)` 只用到一个白名单函数；通过白名单里的「逃生舱」爬回宿主，比如你把 `getmetatable` 给了它，它能拿到空字符串的元表，再从 `__index` 摸到完整的 string 库；以及污染宿主，如果你直接把 `string` 这张库表放进 env，脚本一次赋值就能改掉宿主所有代码用的 `string.rep`。

所以一个能上线的沙箱是分层的。能力层：env 只放白名单，库表用只读代理（空表加 `__index` 指向原库、`__newindex` 报错），不放 `load`、`dofile`、`require`、`debug`、`os`、`io`、`package`。时间层：`debug.sethook(f, '', N)` 注册计数钩子，每执行 N 条虚拟机指令回调一次，在钩子里检查预算，超了就 `error()`，错误沿栈抛到外层的 `pcall`。内存层：纯 Lua 限不住，必须靠宿主，C 侧用 `lua_setallocf` 装一个带配额的分配器，或者干脆把脚本放进受限的进程或 cgroup。隔离层：一个租户一个 `lua_State`，或至少一个 env 加一份独立的库副本，别让两个租户共享 `_ENV` 表。

热更新的正确形状是「编译、校验、原子替换、排空旧版本」。关键是**状态外置**：模块的所有可变状态放在宿主持有的 `state` 表里，通过参数传进去，而不是藏在模块的 upvalue 里。否则新版本加载后看到的是一个全新的、空的 upvalue，旧数据全丢；反过来，旧闭包还握着旧 state，就会出现在飞请求读到旧值。入口函数替换是一次赋值，是原子的；「在飞请求」不是，所以要么等排空，要么让新旧版本各自持有自己的 state 快照。

跨语言边界（C 或 Go 宿主）有三条硬规矩：C 侧要长期持有 Lua 对象，必须走 registry 的 `luaL_ref`，并在不用时 `luaL_unref`，否则对象永远不会被回收；Lua 字符串在 C 里是「指针加长度」，不保证以零字节结尾，别直接当 C 字符串用；从 C 回调 Lua 一律用 `lua_pcall` 而不是 `lua_call`，并且每一步都保持栈平衡。

错误隔离：每个入口用 `xpcall(f, handler)`，把 Lua 的 error 统一转成宿主的错误码。不要裸 `pcall` 之后只打一行日志——`pcall` 不带 traceback，栈已经展开，事后无法定位。

把这些层叠起来看，沙箱不是一个函数，而是一份契约：宿主承诺给脚本哪些能力、多少时间、多少内存，脚本承诺在这些边界内返回结果。契约写不清楚，边界就一定守不住——线上大多数事故不是「有人恶意攻击」，而是「能力给多了，脚本作者根本不知道那是危险动作」。

## 三、代码逐行

完整程序在 code 字段：一个二十来行的沙箱，加上一个带状态迁移的热更新器。

```lua
local chunk, err = load(src, '=(script)', 't', env)
if not chunk then return false, err end

local steps = 0
debug.sethook(function()
  steps = steps + 1
  if steps > limit then error('script exceeded budget', 0) end
end, '', 1000)
```

1. `load(src, '=(script)', 't', env)` —— 第二个参数是 chunkname，以等号开头表示「就用这个字面名字」，报错时不会拼成 `[string "..."]`；第三个参数 `'t'` 只接受源码，挡住预编译字节码（恶意字节码可以让虚拟机直接崩，这是真实攻击面）；第四个参数才是 env。
2. `if not chunk then return false, err end` —— 编译失败返回的是错误消息而不是抛异常，这是 `load` 和 `dofile` 的关键区别；不检查就会拿到 nil，然后报 `attempt to call a nil value`。
3. `debug.sethook(fn, '', 1000)` —— 第二个参数是事件掩码，空串表示不要行事件和调用事件（它们更贵）；第三个参数是计数间隔，每 1000 条指令回调一次。
4. `steps = steps + 1` —— 钩子本身要极轻，只做整数自增和比较，别在里面拼字符串或调 `os.clock`，那会让开销翻几倍。
5. `error('script exceeded budget', 0)` —— level 为 0 表示不加位置前缀，错误消息干净；如果这里只是 `return`，钩子看一眼就放行，脚本继续跑。
6. `debug.sethook()` —— 必须清掉。忘了清，宿主后续所有代码都每 1000 条指令回调一次，而且闭包里还握着早就过期的 `steps`。
7. `loader.impl = fn` —— 编译、校验、赋值三步分开写，任何一步失败都不会动到旧版本，这就是「热更新不炸」的全部秘密。
8. `loader.impl(loader.state, req)` —— state 从参数进来，不从 upvalue 进来；换版本时 state 还是同一张表，所以计数、连接、缓存都能延续。


## 完整示例代码

```lua
-- sandbox.lua —— 最小沙箱 + 热更新（Lua 5.3 / 5.4 均可运行）
-- 运行：lua sandbox.lua
-- 预期输出：
--   expr      ok=true  result=42
--   escape    ok=true  sees_os=false
--   loop      ok=false err=script exceeded budget
--   mutate    ok=false err=script:1: string is read-only
--   v1        -> v1 a
--   v2        -> v2 b hits=2
--   bad reload ok=false, still v2
--   after bad -> v2 c hits=3

-- 只读代理：读走 __index，写直接报错；__metatable 挡住 getmetatable 的窥探
local function readonly(name, lib)
  return setmetatable({}, {
    __index = lib,
    __newindex = function() error(name .. ' is read-only', 2) end,
    __metatable = false,
  })
end

-- 白名单环境：库表全部换成代理，不提供 load/require/os/io/debug/getmetatable
local function make_env()
  return {
    print = function() end,                  -- 沙箱里静音，避免脚本刷屏
    string = readonly('string', string),
    table = readonly('table', table),
    math = readonly('math', math),
    tostring = tostring, tonumber = tonumber, type = type,
    pairs = pairs, ipairs = ipairs, next = next,
    error = error, assert = assert, select = select,
  }
end

-- 执行：编译 -> 装计数钩子 -> pcall -> 清钩子
local function run(src, env, budget)
  local chunk, err = load(src, '=(script)', 't', env)
  if not chunk then return false, err end
  local limit = budget or 2000            -- 单位：千条指令
  local steps = 0
  debug.sethook(function()
    steps = steps + 1
    if steps > limit then error('script exceeded budget', 0) end
  end, '', 1000)
  local ok, res = pcall(chunk)
  debug.sethook()                         -- 必须清，否则宿主后续代码也带着钩子
  return ok, res
end

local env = make_env()

local ok, res = run('return 40 + 2', env)
print('expr      ok=' .. tostring(ok) .. '  result=' .. tostring(res))

ok, res = run('return os ~= nil', env)
print('escape    ok=' .. tostring(ok) .. '  sees_os=' .. tostring(res))

ok, res = run('while true do end', env)
print('loop      ok=' .. tostring(ok) .. ' err=' .. tostring(res))

ok, res = run('string.rep = nil', env)
print('mutate    ok=' .. tostring(ok) .. ' err=' .. tostring(res))

-- 热更新：版本化入口 + 外置 state
local loader = { version = 0, impl = nil, prev = nil, state = { hits = 0 } }

local function compile(src)
  local chunk, err = load(src, '=(module)', 't', make_env())
  if not chunk then return nil, err end
  local ok2, fn = pcall(chunk)
  if not ok2 then return nil, fn end
  if type(fn) ~= 'function' then return nil, 'module must return a function' end
  return fn
end

local function reload(src)
  local fn, err = compile(src)
  if not fn then return false, err end   -- 失败路径：旧版本原封不动
  loader.prev = loader.impl
  loader.version = loader.version + 1
  loader.impl = fn                       -- 原子替换
  return true, loader.version
end

local function call(req)
  if not loader.impl then return 'no module' end
  return loader.impl(loader.state, req)
end

local v1 = [[
return function(state, req)
  state.hits = state.hits + 1
  return 'v1 ' .. req
end
]]

local v2 = [[
return function(state, req)
  state.hits = state.hits + 1
  return 'v2 ' .. req .. ' hits=' .. state.hits
end
]]

reload(v1)
print('v1        -> ' .. call('a'))           -- v1 a

reload(v2)
print('v2        -> ' .. call('b'))           -- v2 b hits=2

local okk = reload('return function(')       -- 语法错误：编译阶段就失败
print('bad reload ok=' .. tostring(okk) .. ', still v' .. loader.version)
print('after bad -> ' .. call('c'))           -- v2 c hits=3
```

## 四、三个常见误区

### 误区一：把 `_ENV` 设成空表就安全了

现象：沙箱上线后，脚本还是能把进程搞挂。

原因：`_ENV` 只改名字解析。死循环、`string.rep` 撑爆内存、`while true do local t = {} end` 这种慢性泄漏，一个全局名都不用。更隐蔽的是逃生舱：只要 env 里有 `getmetatable`，脚本就能 `getmetatable('')` 拿到字符串元表，上面挂着完整的 string 库；给了 `load` 就能重新编译一段用默认 `_ENV` 的代码，沙箱形同虚设。

正确做法：能力白名单按「最小可用」给，连 `getmetatable`、`setmetatable`、`rawset` 都要想清楚再给；同时配时间预算和宿主侧内存配额。

### 误区二：用 `os.clock()` 做超时

现象：脚本里 `os.execute('sleep 30')` 或者一次大文件读，`os.clock` 几乎不涨，超时逻辑永远不触发。

原因：`os.clock` 是进程消耗的 CPU 时间，阻塞等待不计入；而且检查点只存在于 Lua 代码里，一旦进了 C 函数（`io`、socket、FFI 调用），钩子根本不会执行。更糟的是，如果 `os` 在 env 里，脚本自己就能把表换掉。

正确做法：指令计数（管住纯 Lua 的死循环）加宿主看门狗（管住阻塞调用，超时直接杀线程或进程）双保险；时间用宿主的高精度时钟，不要用 `os.clock`。

### 误区三：热更新就是再 `dofile` 一次

现象：改了代码，日志显示新版本已加载，但线上行为一半新一半旧；或者 `require` 的模块怎么都不更新。

原因：`require` 有 `package.loaded` 缓存，重跑 `dofile` 不会清缓存；已经挂起的协程、已经注册的回调、闭包里捕获的旧 upvalue 都不会自动迁移。`dofile` 还是边读边执行，执行到一半出错会留下半初始化的全局状态。

正确做法：显式加载（`load` 加校验加赋值）、显式失效（`package.loaded[name] = nil` 只影响下一次 require）、显式迁移（state 外置、带版本号、兼容读旧字段），并且等在飞请求排空后再释放旧版本。

## 五、边界与代价

沙箱越严，脚本越难写。业务方要读配置、要发 HTTP、要查缓存，每开一个口子就是一块攻击面；口子开在 Lua 里（给个 `http_get` 函数）比开在 env 里（直接给整个 socket 库）可控得多，因为前者你能加超时、限流、审计。

计数钩子有实打实的开销：每 1000 条指令一次回调，实测在 5% 到 20% 之间，间隔越小越贵。间隔太大，超时精度就差——预算一百万条指令，实际可能跑到一百万零九百九十九条才被打断。这个开销要写进容量规划，不能假装不存在。

纯 Lua 限不住内存。`collectgarbage('count')` 只能事后观测，不能阻止 `string.rep` 分配两个 GB；要硬限制就得在宿主侧做（自定义分配器、进程内存上限、cgroup），并且想清楚超限时是拒绝还是杀掉。

热更新引入「两个版本同时活着」的窗口：内存翻倍、日志两套格式、状态字段可能不兼容。要么接受这个窗口并做灰度，要么做双缓冲加排空。

反例：给完全可信的内部脚本（自己写的构建脚本、一次性数据迁移）套沙箱，只会增加调试成本——`debug` 库被拿掉后连 `print` 定位都费劲，收益为零。

## 六、动手任务

在示例沙箱上做两处加固，并用三个脚本验证。

1. 给返回值加长度上限：`run` 返回的字符串超过 1024 字节就当作错误，防止脚本把几十 MB 塞进响应。
2. 从 env 里去掉 `setmetatable`，确认脚本调用它时报 `attempt to call a nil value`。

三个测试脚本与预期：

- `return 40 + 2` 成功，结果 42；
- `return string.rep('x', 4096)` 失败，错误是「返回值超长」；
- `return setmetatable({}, {})` 失败，错误里含 `attempt to call a nil value`。

再给 `reload` 加一个 `rollback()`：保存上一版 `impl` 和 `version`，连续两次坏更新后调用它，确认版本号回到上一版且 `call` 仍能正常返回。这一步会逼你想清楚「回滚时 state 要不要一起回滚」——答案通常是不要，状态属于业务，代码属于版本。

## 七、一句话总结

- `_ENV` 管名字，不管时间、内存和逃生舱。
- 纯 Lua 里唯一可移植的中断手段是指令计数钩子，但它有 5% 到 20% 的成本。
- 热更新的关键是状态外置加原子替换入口，而不是重新 `dofile`。
- 沙箱的强度最终由宿主决定：分配器、看门狗、进程隔离。
- 可信脚本不要上沙箱，那是纯成本。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/lua)
- 🧭 章节导航：[← 上一篇：11 · 性能：局部变量、table 复用与 LuaJIT](/blog/posts/lua-roadmap-11-performance-and-luajit/) ｜ [路线目录](/blog/lua-roadmap/) ｜ [返回路线主页：Lua 脚本与嵌入式实战 →](/blog/lua-roadmap/)
