---
title: "08 · 元表实战：只读表、默认值与 __index 链"
published: 2026-12-13T13:00:00+08:00
description: "策划在后台把某个关卡的重试次数从 3 改成 99，第二天全服玩家所有关卡都在无限重试。排查下来，代码里确实做了“只读配置”：外层是一个空表加 __newindex，任何写入都会 error。问题在于配置是嵌套的，cfg.retry…"
tags: ["Lua", "实战", "学习路线"]
category: "Lua学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[Lua 脚本与嵌入式实战](/blog/lua-roadmap/) · 阶段 3（实战）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/lua)。

## 一、先看一个会出事的场景

策划在后台把某个关卡的重试次数从 3 改成 99，第二天全服玩家所有关卡都在无限重试。排查下来，代码里确实做了“只读配置”：外层是一个空表加 `__newindex`，任何写入都会 `error`。问题在于配置是嵌套的，`cfg.retry.times = 99` 里的 `cfg.retry` 读到的是原始子表，写它根本不经过外层代理，而那张子表恰好就是全局默认表本身——一个人改，所有实例跟着变。同一份代码还有第二个坑：配置是通过 `__index` 落回默认值的，导出存档时用 `pairs(cfg)` 遍历，默认键一个都看不到，40 个字段的存档变成 3 个，玩家重启后金币、等级全部归零。

这两个故障的共同点是：`__index` 和 `__newindex` 看起来像“拦截器”，实际上它们的触发条件非常具体。不理解触发条件，就会写出“顶层只读、嵌套可写”的假只读，以及“看起来有值、遍历时没有”的假配置。这一节把两件事讲透：元方法到底在什么时候被调用，以及用代理表换来的灵活要付出什么代价。

## 二、原理：它到底怎么运作

`__index` 有两种形态。写成表时，Lua 会拿这张表继续走同一套查找规则，所以它可以是一条链：`t` 找不到就去 `A`，`A` 找不到再去 `A` 的元表指向的 `B`，每跳一次都是一次新的查找，链越长越慢。写成函数时，Lua 调用 `f(t, k)`，返回值就是查找结果，返回 `nil` 等同于“没找到”。两种形态都只在原始表里确实没有这个键时才触发——`t.x` 存在（哪怕是 `false`）就直连，元方法根本不会被调用。

`__newindex` 的触发条件更苛刻：只有当 `rawget(t, k) == nil` 时才触发。也就是说，一个已经存在的键被重新赋值，走的是普通赋值，`__newindex` 一声不响；`rawset(t, k, v)` 同样绕过它。这条规则决定了“只读表”只能用空代理实现——代理自己没有任何键，所有写入都缺键，才会次次触发。反过来，如果你想做“写入时校验”，得把数据放在别处，让代理永远为空。

代理表的本质是“一张空表 + 一个元表”，读写都转手给元方法。好处是不复制数据、原表改了代理立刻看到；坏处是它对很多操作不透明：`pairs` 和 `next` 只看代理自己的键（永远是空的），`#` 看的是代理的长度，`type` 仍然是 `table`，`rawequal(proxy, raw)` 是 `false`，JSON 序列化拿到的也是一张空表。这些不是 bug，而是“把数据搬到元方法里”的必然结果。

代理还要解决身份问题。如果每次读 `cfg.retry` 都新建一个代理，那么 `cfg.retry == cfg.retry` 会是 `false`，每次访问还会多分配一张表和一张元表，高频访问下 GC 压力会很明显。做法是用一张 `cache` 表按原始表缓存代理，保证同一张原始表永远对应同一个代理。

最后是继承链。Lua 的“类”就是三层表：实例表的元表是类表，类表的 `__index` 指向自己，于是实例上找不到的方法去类表找；子类表的元表 `__index` 指向父类，于是子类表上找不到的方法再去父类找。`s:greet()` 的查找深度等于链长，方法在父类时每次调用都要多跳一次。链本身的元表可以被 `__metatable` 字段保护起来，`getmetatable` 只会返回那个值，`setmetatable` 会直接报 `cannot change a protected metatable`。

## 三、代码逐行

`setmetatable(cfg, { __index = defaults })`：这里用的是表形态的 `__index`，实例表里只存被覆盖的键，其余全部落回默认表。它不复制任何键，所以默认表在运行期被修改，所有实例立刻看到新值——这既是特性也是风险，后面第 ③ 段会看到它怎么把默认值改坏。

`print(rawget(user, "host"))` 输出 `nil`：`rawget` 是“不带元方法”的读，它证明 `host` 从未被复制进实例表。这一行是理解“默认值不是值，而是一次查找”的最短证据。与之相对，`pairs` 也只看实例自己的键，所以后面那句“pairs 看到 1 个键”是必然结果——遍历看不到默认值是设计使然，不是漏写。

`__newindex = function(_, k) error(("%s 是只读配置，不能写 %s"):format(label, tostring(k)), 2) end`：`error` 的第二个参数是调用层级，传 `2` 让报错指向“调用写操作的那一行”，而不是元方法内部那一行。传 `1` 或省略的话，所有写入报错都指向同一行 `error(...)`，堆栈里看不出是谁写的，调试成本立刻翻倍。`tostring(k)` 是因为键可能不是字符串，直接拼进格式化串会抛类型错误。

`return deep_readonly(v, label .. "." .. tostring(k), cache)`：函数形态的 `__index` 在这里做了一件关键的事——读到的子表也换成代理。`label` 一路拼接成 `game.retry`，写入报错时能直接看出是哪一层配置，比只报一个键名有用得多。注意这里必须把 `cache` 继续往下传，否则子表的代理不会被复用，`frozen.retry == frozen.retry` 立刻变成 `false`。

`cache[t] = proxy`：这一行在返回之前执行，保证同一张原始表只对应一个代理。漏掉它的症状很隐蔽：功能看起来都对，只是比较和缓存失效——有人把 `cfg.server` 存进局部变量当缓存，下次再取 `cfg.server` 拿到的是另一个代理，于是“缓存没生效”这种问题会查很久。

`__metatable = "locked"`：`getmetatable(frozen)` 返回字符串 `locked`，外部拿不到真正的元表，也就没法通过 `getmetatable(cfg).__index = nil` 把只读拆掉；`setmetatable` 会直接报错。它挡不住 `rawset` 和 `debug` 库，但能挡住 90% 的误操作，成本只有一行。

`rawset(self, k, v)` 出现在惰性代理里：第一次读某个键时调用 loader 计算，然后 `rawset` 写回代理自己，下一次读取直接命中，不再进 `__index`。这是一次“用空间换时间”的自缓存，代价是代理从此有了自己的键，`pairs` 能看到它，而 `rawset` 写入 `nil` 时什么都不会存，于是 loader 会在每次访问时重跑——缓存函数返回 `nil` 时必须换一个哨兵值（比如 `false` 或一个专门的空对象）。

`local Sub = setmetatable({}, { __index = Base })` 与 `Sub.__index = Sub` 两行一起看：前一行让“子类表自己缺方法时去父类找”，后一行让“子类实例缺方法时去子类表找”。少写任何一行，继承都不成立——只写 `Sub.__index = Sub`，子类实例能找到子类方法但找不到父类方法；只写 `setmetatable(Sub, {__index = Base})`，子类表能拿到父类方法但实例拿不到。


## 完整示例代码

```lua
-- lua-07 完整示例：只读配置、默认值、惰性代理与 __index 链
-- Lua 5.3/5.4 与 Fengari 均可运行，预期输出写在 --> 后面

local DEFAULTS = {
  host = "127.0.0.1",
  port = 8080,
  retry = { times = 3, backoff = 100 },
}

-- ① 默认值：__index 指向默认表，实例表里只存被覆盖的键
local function with_defaults(cfg, defaults)
  return setmetatable(cfg, { __index = defaults })
end

local user = with_defaults({ port = 9000 }, DEFAULTS)
print("读到:", user.host, user.port)                     --> 读到:	127.0.0.1	9000
print("rawget:", tostring(rawget(user, "host")))         --> rawget:	nil
local n = 0
for _ in pairs(user) do n = n + 1 end
print("pairs 键数:", n)                                  --> pairs 键数:	1

-- ② 只读浅代理：代理自己必须是空表，写入才会次次触发 __newindex
local function readonly(t, label)
  return setmetatable({}, {
    __index = t,
    __newindex = function(_, k)
      error(("%s 是只读配置，不能写 %s"):format(label, tostring(k)), 2)
    end,
  })
end

local cfg = readonly(user, "config")
print("代理读:", cfg.host, cfg.port)                     --> 代理读:	127.0.0.1	9000
local ok_top, err_top = pcall(function() cfg.port = 1 end)
print("写顶层是否报错:", not ok_top,
  "信息含 port:", tostring(err_top):find("port", 1, true) ~= nil)

local ok_nest = pcall(function() cfg.retry.times = 99 end)
print("写嵌套是否报错:", not ok_nest)                     --> 写嵌套是否报错:	true
print("默认表被改:", DEFAULTS.retry.times)               --> 默认表被改:	99

-- ③ 深代理：子表也换成代理，cache 保证同一张原始表对应同一个代理
local function deep_readonly(t, label, cache)
  cache = cache or {}
  if cache[t] then return cache[t] end
  local proxy = setmetatable({}, {
    __index = function(_, k)
      local v = t[k]
      if type(v) == "table" then
        return deep_readonly(v, label .. "." .. tostring(k), cache)
      end
      return v
    end,
    __newindex = function(_, k)
      error(("%s 是只读配置，不能写 %s"):format(label, tostring(k)), 2)
    end,
    __metatable = "locked",
  })
  cache[t] = proxy
  return proxy
end

local frozen = deep_readonly({ retry = { times = 3 } }, "game")
print("身份稳定:", frozen.retry == frozen.retry)          --> 身份稳定:	true
local ok_deep, err_deep = pcall(function() frozen.retry.times = 9 end)
print("写嵌套是否报错:", not ok_deep,
  "信息含 game.retry:", tostring(err_deep):find("game.retry", 1, true) ~= nil)
print("getmetatable:", getmetatable(frozen))             --> getmetatable:	locked
print("换元表:", pcall(setmetatable, frozen, {}))
-- --> 换元表:	false	cannot change a protected metatable

-- ④ 惰性代理：第一次读才计算，结果 rawset 回代理，下次不再进 __index
local loads = 0
local function lazy(loader)
  return setmetatable({}, {
    __index = function(self, k)
      loads = loads + 1
      local v = loader(k)
      rawset(self, k, v)          -- 自缓存；v 为 nil 时等于没缓存
      return v
    end,
  })
end

local conf = lazy(function(k) return "<" .. k .. ">" end)
print("惰性:", conf.a, conf.a, conf.b, "loader 次数:", loads)
-- --> 惰性:	<a>	<a>	<b>	loader 次数:	2

-- ⑤ 继承链：实例 → 子类 → 父类，缺方法时逐层 __index 跳转
local Base = {}
Base.__index = Base
function Base.new(name) return setmetatable({ name = name }, Base) end
function Base.greet(self) return "base:" .. self.name end

local Sub = setmetatable({}, { __index = Base })
Sub.__index = Sub
function Sub.new(name) return setmetatable(Base.new(name), Sub) end
function Sub.greet(self) return "sub/" .. Base.greet(self) end

local s = Sub.new("p1")
print("继承:", s:greet(), s.name)                        --> 继承:	sub/base:p1	p1
```

## 四、三个常见误区

### 误区一：以为 `__newindex` 每次赋值都会触发

现象是“只读表”在第二次写入同一个键时静默成功。原因就是触发条件：键已存在时直接赋值。正确做法是用空代理承载所有写入，数据放在被代理的表里；如果一定要在已有键上做校验，只能放弃普通赋值，改走 `set(k, v)` 方法，把校验显式写在方法里，而不是依赖元方法。

### 误区二：以为浅代理的只读能保护嵌套结构

`cfg.retry.times = 99` 不报错，因为 `cfg.retry` 返回的是原始子表，写入发生在子表上。更糟的是如果子表就是默认表，改的是所有人的默认值。正确做法是递归代理，读到的每张子表都包一层；同时要清楚这只防“误写”，`rawset` 和 `debug.setmetatable` 都能绕过——真要防篡改，得把配置放在沙箱里执行，或者干脆在加载时深拷贝成普通表并只暴露副本。

### 误区三：以为 `pairs` 能看到默认值

现象是导出存档、打日志、做配置对比时字段少了一大半，因为 `pairs` 只看表自己的键。有人以为加个 `__pairs` 就万事大吉，但那是 5.3 的扩展点，5.4 起不再保证，跨版本方案不可靠。正确做法是提供一个 `snapshot(cfg)`：先按链把所有层浅拷贝进一张普通表，再返回它；需要序列化的地方一律用快照，而不是直接传代理。

## 五、边界与代价

代理表的代价集中在三处。第一是不透明：`pairs`、`#`、`ipairs`、序列化、深比较全部看不到真实数据，任何“把表当数据结构用”的第三方库都可能出问题。第二是性能：每次缺失键的读取都要走一次元方法调用，函数形态还要执行 Lua 代码，深层链最坏是链长次跳；在每帧执行几百次的热路径上，这个开销比一次普通字段读取高一个数量级。第三是身份：代理与原始表不是同一对象，`rawequal` 为假，`cache` 没做好时同一张表会产出多个代理。

所以“读多写少、需要默认值、需要防止误改”的配置适合用代理；而“要序列化、要遍历、要按数组用”的数据不该用。反例很典型：把玩家存档做成代理表，读起来很方便，但存档必须整体序列化，`pairs` 拿到的只有被覆盖的字段，写盘后默认值全丢；正确做法是启动时把默认值和存档深合并成一张普通表，之后所有读写都在普通表上，代理只用在只读的静态配置上。另一个反例是热路径上的单位属性：给每个单位包一层 `__index` 做默认值，十万次属性读取就是十万次元方法调用，不如在创建时把默认值直接灌进表里。

## 六、动手任务

写两个函数并配一个自检脚本：`freeze(t)` 返回深只读代理（支持嵌套、身份稳定、`__metatable` 保护），`snapshot(cfg, defaults)` 返回一张把默认值与覆盖项合并后的普通表。用 `assert` 写至少 6 条验证，全部通过后打印 `all passed`：

1. `freeze({a = {b = 1}}).a.b` 等于 1；
2. 写顶层 `p.foo = 1` 抛错，错误信息里包含 `foo`；
3. 写嵌套 `p.a.b = 2` 抛错，错误信息里包含 `a.b`；
4. `p.a == p.a` 为真（证明 `cache` 生效）；
5. `getmetatable(p)` 不等于真实的元表；
6. `snapshot({port = 9000}, {host = "127.0.0.1", port = 8080})` 的 `port` 是 9000、`host` 是 `127.0.0.1`，且 `pairs` 能遍历出两个键。

再加一条“反例验证”：用 `rawset(p.a, "b", 2)` 确认能绕过只读并成功，打印一句说明——这条断言的意义是让你亲手确认边界在哪里，而不是相信“只读”这个词。

## 七、一句话总结

- `__index` 只在键缺失时触发，表形态可以串成链，函数形态每次缺键都会执行一次 Lua 调用。
- `__newindex` 只在 `rawget(t, k) == nil` 时触发，所以只读表必须是空代理，已存在的键和 `rawset` 都绕得过去。
- 浅代理保护不了嵌套表，深代理要递归包装，并用 `cache` 保证同一张原始表对应同一个代理。
- 代理对 `pairs`、`#`、序列化都是不透明的，需要导出或遍历时先做一份普通表快照。
- `__metatable` 只能挡住误改元表，挡不住 `rawset` 和 `debug` 库；只读是防误写，不是防攻击。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/lua)
- 🧭 章节导航：[← 上一篇：07 · 模块与 require：把代码组织起来](/blog/posts/lua-roadmap-07-modules-and-require/) ｜ [路线目录](/blog/lua-roadmap/) ｜ [下一篇：09 · 协程调度与状态机 →](/blog/posts/lua-roadmap-09-coroutine-scheduler/)
