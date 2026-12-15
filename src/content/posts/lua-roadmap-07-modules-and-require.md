---
title: "07 · 模块与 require：把代码组织起来"
published: 2026-12-13T12:30:00+08:00
description: "线上一个活动脚本，入口 main.lua 里定义了全局 config，负责读档的 save.lua 里也有一张叫 config 的表，只是没写 local。两个文件谁先加载，最终生效的就是谁的配置——本地跑是好的，线上把入口文件挪…"
tags: ["Lua", "实战", "学习路线"]
category: "Lua学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[Lua 脚本与嵌入式实战](/blog/lua-roadmap/) · 阶段 3（实战）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/lua)。

## 一、先看一个会出事的场景

线上一个活动脚本，入口 `main.lua` 里定义了全局 `config`，负责读档的 `save.lua` 里也有一张叫 `config` 的表，只是没写 `local`。两个文件谁先加载，最终生效的就是谁的配置——本地跑是好的，线上把入口文件挪到加载列表末尾之后，活动奖励直接按测试服的倍率发了出去。同一周第二个故障：策划改完 `shop.lua` 里的价格表，运维在控制台执行了一次“重新加载脚本”，玩家看到的价格仍然是旧的。第三个故障最典型，启动日志第一行是 `stack overflow`，可代码里根本找不到递归函数——只有 `user.lua` 顶部 `require("mail")`，而 `mail.lua` 顶部又 `require("user")`。

这三个故障分别对应 require 的三件事：模块的名字与作用域、模块的缓存、模块的加载顺序。它们都不是语法错误，代码照样能编译通过，只能靠理解机制避免。下面先讲 require 的四步流程，再逐行看一段能复现这三个故障的代码。

## 二、原理：它到底怎么运作

`require(name)` 的行为可以压缩成四步。第一步，拿 `name` 去查 `package.loaded` 这张表，只要取到的值不是 `nil` 也不是 `false`，就直接把它返回，后面的步骤全部跳过。第二步，按顺序遍历 `package.searchers` 里的查找器：第一个查 `package.preload`（内存里注册的 loader），第二个按 `package.path` 里的模板去找 `.lua` 文件，第三个按 `package.cpath` 去找 C 动态库，第四个是 all-in-one 加载器。每个查找器要么返回一个 loader 函数加一个附带值，要么返回一句“我为什么没找到”，require 会把所有失败原因拼成 `module 'x' not found:` 后面那一长串。第三步，用 `(name, 附带值)` 两个参数调用这个 loader。第四步，把 loader 的返回值写进 `package.loaded[name]`；如果 loader 返回 `nil` 并且自己也没往 `package.loaded` 里写东西，require 就写入 `true`，并把这个 `true` 当作结果返回。

这里有两个容易被忽略的细节。其一，`package.path` 的模板里 `?` 会被替换成模块名，替换时模块名中的 `.` 会变成目录分隔符，所以 `require("a.b")` 找的是 `a/b.lua`，而不是名字里带点的文件。其二，缓存是按“名字”而不是按“文件”做的，它不关心文件的修改时间，也不关心内容有没有变。所谓热更新，在语言层面根本不存在，你能做的只是把 `package.loaded[name]` 置空，让下一次 require 重新走一遍查找和加载；而已经 `require` 过它的模块手里还攥着旧表，所以严格的热更新要连依赖链一起清。

模块本身不是语言特性，只是一个约定：loader 返回一张表，调用方拿这张表当命名空间。你可以返回函数、返回字符串、甚至不返回，运行时都不会阻止你，代价是错误被推迟到使用处才暴露。至于 5.1 时代常用的 `module("m")`，它在 5.2 就被标记为弃用，5.3 起默认不再提供（除非编译时打开兼容开关），新手照着十年前的教程写会直接得到 `attempt to call a nil value`。

全局变量的问题要单独说。Lua 5.2 之后，每个 chunk 里的全局访问在编译期就被改写成对 `_ENV` 这个 upvalue 的索引，`_ENV` 默认就是 `_G`。所以“模块里的全局变量会污染全局”不是玄学，而是因为那个 chunk 的 `_ENV` 就是共享的 `_G`；反过来，`load(chunk, name, mode, env)` 的第四个参数可以把 `_ENV` 换成一张你自己的表，chunk 里所有“全局”读写就都落在这张表上，宿主环境一点都碰不到。

循环依赖则是加载顺序的必然结果：加载是同步、深度优先的，A 的 loader 还没返回时，`package.loaded["a"]` 仍然是空的，此时 B 里再 require A，require 认为 A 没加载过，于是重新执行 A 的 loader，又走到 require B……Lua 5.3 和 5.4 都没有内建的循环检测，最终以 `stack overflow` 收场。解决办法只有两个方向：把 require 推迟到真正使用的那一刻（函数体内部），或者先用一张占位表写进 `package.loaded` 再补内容。

## 三、代码逐行

下面的例子不读磁盘，用 `package.preload` 在内存里注册模块，因此 Lua 5.3、5.4 和浏览器里的 Fengari 都能直接跑，输出顺序也是确定的。

第一行 `package.preload[name] = function(modname, loaderdata)`：这是往“第一个查找器”里塞东西。函数签名两个参数是 require 传进来的，第一个是模块名，第二个是查找器的附带值；preload 查找器不提供附带值，所以第二个参数恒为 `nil`。把注册包在 `define` 里，是为了顺手统计 loader 被执行了几次——这个计数就是缓存是否生效的直接证据。

`local s1 = require("store")` 与紧跟的 `local s2 = require("store")`：第一次会打印一行 loader 日志并把表写进 `package.loaded`，第二次什么都不打印。如果这两行之间你手动 `package.loaded.store = nil`，第二次就会重新执行 loader，`data` 那张私有表也会被重建，之前 `set` 进去的数据全部消失——这就是“清缓存”的真实代价，它不只是重新读文件。

`package.preload["bad"] = function() local conf = { debug = false } end`：这个 loader 忘了 `return`。require 拿到 `nil`，于是往缓存里写 `true`，调用方得到布尔值。错误不会在这里报，而是在几十行之后某处 `conf.debug` 时才炸成 `attempt to index a boolean value`，堆栈指向的已经不是肇事文件。修复方式不是加 `pcall`，而是让每个 loader 都以 `return M` 结尾，并在模块头部写 `local M = {}` 保持结构统一。

`local B = require("b")` 出现在 a 的 loader 顶部，而 b 的第一行是 `local A = require("a")`：这就是最小的循环依赖。执行时 `package.loaded["a"]` 还是 `nil`，于是 a 的 loader 被再次调用，形成递归，最终栈溢出。注意错误信息里的 `stack overflow` 是运行时栈耗尽，不是你的代码里有显式递归，这类报错第一时间应该去搜“同一个 require 环”。

`function A.peer() return require("b2").label end`：把 require 挪进函数体，加载期不再触发，第一次真正调用 `a2.peer()` 时才去解析 b2。这是最省事的修法，代价是把“加载失败”推迟到了运行期，启动自检就查不出来了；所以延迟加载的模块最好在启动时做一次显式预热，让错误早一点暴露。

`local fn = assert(load(src, "=sandbox", "t", env))`：第四个参数把 chunk 的 `_ENV` 换成 `env`，第二个参数里的 `=` 前缀让报错信息显示成 `sandbox:1` 而不是一长串调用栈。`assert` 是为了接住语法错误——`load` 失败时返回 `nil` 加错误信息，不包 `assert` 就会在后面调用 `nil` 时得到一个和真正原因无关的报错。最后那行 `print("env.answer:", env.answer, "全局 answer:", answer)` 是隔离是否成功的判据：`env.answer` 是 42，而全局 `answer` 仍然是 `nil`。


## 完整示例代码

```lua
-- lua-06 完整示例：require 的加载、缓存、循环依赖与沙箱
-- 不读磁盘：模块用 package.preload 注册在内存里，Lua 5.3/5.4 与 Fengari 都能直接运行
-- 运行：lua lua-06.lua    预期输出写在每行 --> 后面，顺序固定

local loader_runs = 0            -- 记录 loader 被执行了几次，用来看缓存是否生效

-- ① 注册模块：loader 就是普通函数，require 会用 (模块名, 附带值) 调用它
local function define(name, loader)
  package.preload[name] = function(modname, loaderdata)
    loader_runs = loader_runs + 1
    print(("  loader<%s> 第 %d 次执行，收到 (%s, %s)")
      :format(name, loader_runs, tostring(modname), tostring(loaderdata)))
    return loader()
  end
end

-- ② 带私有状态的模块：data 是 upvalue，外部只能通过方法访问
define("store", function()
  local data = {}
  local M = {}
  function M.set(k, v) data[k] = v end
  function M.get(k) return data[k] end
  function M.count()
    local n = 0
    for _ in pairs(data) do n = n + 1 end
    return n
  end
  return M
end)

-- ③ 第二次 require 命中 package.loaded，不再执行 loader
local s1 = require("store")
local s2 = require("store")
s1.set("gold", 100)
print("同一个表:", rawequal(s1, s2), "缓存命中的表:", rawequal(s2, package.loaded.store))
print("读到:", s2.get("gold"), "条目数:", s2.count())

-- ④ 忘记 return：require 把 true 写进缓存，错误被推迟到使用处
package.preload["bad"] = function()
  local conf = { debug = false }  -- 没有 return
end
local bad = require("bad")
print("bad 模块拿到:", tostring(bad), "缓存里是:", tostring(package.loaded.bad))

-- ⑤ 循环依赖：a 的 loader 里 require b，b 的 loader 里又 require a
package.preload["a"] = function()
  local A = { name = "a" }
  local B = require("b")          -- 此时 package.loaded["a"] 还是 nil
  A.peer = B.name
  return A
end
package.preload["b"] = function()
  local A = require("a")          -- 重新执行 a 的 loader，无限递归
  return { name = "b", a = A }
end
local ok, err = pcall(require, "a")
print("循环依赖是否报错:", not ok, "错误里含 stack overflow:",
  tostring(err):lower():find("stack overflow", 1, true) ~= nil)

-- ⑥ 延迟加载：把 require 挪进函数体，加载期不再触发
package.preload["a2"] = function()
  local A = { name = "a2" }
  function A.peer()
    return require("b2").label    -- 第一次调用时才解析
  end
  return A
end
package.preload["b2"] = function()
  return { label = "b2-ready" }
end
print("延迟加载:", require("a2").peer())

-- ⑦ 沙箱：load 的第四个参数把 chunk 的 _ENV 换成 env
local env = { print = print }
local src = [[ answer = 42; print("沙箱内 answer:", answer) ]]
local fn = assert(load(src, "=sandbox", "t", env))
fn()
print("env.answer:", env.answer, "全局 answer:", answer)
```

## 四、三个常见误区

### 误区一：以为 require 每次都会重新读文件

现象是改完模块跑测试，结果还是旧逻辑；或者两个测试用例互相污染，因为前一个用例改过模块级状态。原因就是 `package.loaded` 缓存按名字命中，require 连文件都不会打开。正确做法分两种场景：生产热更新要显式 `package.loaded["mod"] = nil`，并且把依赖它的上层模块一起清掉，否则上层还握着旧表；测试隔离则应该给每个用例一个干净的加载环境——重新注册 preload、清空相关键，而不是指望 require 帮你重来。

### 误区二：以为模块返回什么都行

很多人写模块时习惯最后 `return M`，但复制粘贴时漏掉一行也不会报错，于是 require 返回 `true`。这个错误最坑的地方是延迟暴露：坏掉的是模块边界，报错的却是几百行之外的使用点，堆栈里甚至看不到模块文件。正确做法是把“必须有返回值”变成结构约束：所有模块统一 `local M = {}` 开头、`return M` 结尾，加载后立刻 `assert(type(mod) == "table", "模块 x 必须返回 table")`，让错误在边界处就炸。

### 误区三：以为 `module()` 还能用，或者以为 require 会自动隔离全局

`module("m")` 在 5.2 弃用、5.3 默认移除，照旧教程写会得到 `attempt to call a nil value (global 'module')`。另一个相反的误会是认为“写成模块就不会污染全局”——只要模块内部写了 `function helper() end` 这种没加 `local` 的定义，它照样进 `_G`，而且因为模块被缓存，这个全局只会在第一次 require 时被创建，第二次加载别的模块时反而读不到，行为随加载顺序变化。正确做法是模块内部一律 `local`，只把要暴露的东西挂到返回的表上；需要执行外部代码时用 `load` 加 `_ENV` 沙箱。

## 五、边界与代价

拆模块不是免费的。每个模块都会在 require 时执行一次顶层代码，顶层代码里的副作用（读配置、连数据库、注册全局回调）会变成隐式的启动顺序依赖；模块级的可变状态会让测试之间互相污染，也让热更新变得几乎不可能做对。`package.path` 是运行期配置，部署目录一变、启动参数一改，require 就可能找不到文件，这类故障在打包工具和嵌入式宿主里尤其常见。

所以有几类代码不该拆成 require 模块：只跑一次的入口脚本、几十行的构建辅助脚本、生命周期和进程一样长的引导代码。反例很具体：把“活动配置表”做成 require 模块，本意是复用，结果策划要改一个数字就必须重启进程或者手动清缓存，还不如直接 `loadfile` 一个纯数据文件、每次现读。另一个反例是把只有两个函数的工具拆成三个文件，调用方要写三行 require，读代码的人要在三个文件之间跳——模块化的收益是隔离和复用，没有这两样需求时，拆开只是增加跳转成本。

## 六、动手任务

在单个文件里用 `package.preload` 搭三个模块：`log`（提供 `info(fmt, ...)`，内部用 `table.concat` 拼字符串并计数）、`repo`（依赖 `log`，提供 `save(k, v)` 和 `load(k)`，数据存在模块私有的 table 里）、`service`（依赖 `repo`，提供 `register(name)`，内部调用 `repo.save` 并打日志）。要求与验收点：

1. 每个 loader 第一次执行时打印一行 `load <名字>`，第二次 require 同一模块时不再打印——验收看输出里每个名字只出现一次。
2. 先加载 `service`，确认打印顺序是 `load log` → `load repo` → `load service`（依赖深度优先），这说明加载顺序由 require 链决定，不是你写 require 的顺序。
3. 人为制造 `a` 与 `b` 的循环依赖，用 `pcall` 捕获并把错误信息里是否含 `stack overflow` 打印出来；然后把其中一处 require 挪进函数体，确认不再溢出，且 `a` 的返回值里能看到 `b` 提供的数据。
4. 用 `load(src, "=sandbox", "t", env)` 执行一段故意写全局变量的代码，打印 `env.x` 与全局 `x`，确认前者有值后者为 `nil`。

预期输出是 5 到 8 行，每行都能对应上面某一条。如果第 2 条的顺序不对，说明你的 `service` 在顶层把 `repo` 又 require 了一次，或者 loader 里用了延迟加载。

## 七、一句话总结

- `require` 只有四步：查 `package.loaded`、按 `package.searchers` 找 loader、用 `(名字, 附带值)` 调用、把返回值写回缓存（`nil` 则写 `true`）。
- 缓存按名字命中，与文件修改时间无关；热更新必须清 `package.loaded`，并连带清掉依赖它的上层模块。
- 模块只是“loader 返回一张表”的约定，忘了 `return` 不会当场报错，而是在使用处炸成 `attempt to index a boolean value`。
- 循环依赖会递归到 `stack overflow`，修法只有延迟 require 或先写占位表两条路。
- 模块内部一律 `local`，需要执行外部代码时用 `load` 的 `_ENV` 参数做隔离，`module()` 在 5.3 已经没有了。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/lua)
- 🧭 章节导航：[← 上一篇：06 · 调试与错误定位](/blog/posts/lua-roadmap-06-debugging-and-traceback/) ｜ [路线目录](/blog/lua-roadmap/) ｜ [下一篇：08 · 元表实战：只读表、默认值与 __index 链 →](/blog/posts/lua-roadmap-08-metatable-patterns/)
