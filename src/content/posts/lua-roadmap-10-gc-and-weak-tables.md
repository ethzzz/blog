---
title: "10 · GC 与弱表：把内存管起来"
published: 2026-12-13T14:00:00+08:00
description: "某游戏服务端用 Lua 写技能结算脚本，每次版本热更都会重新加载一份配置表。上线三天，运维发现进程 RSS 从 120MB 涨到 1.4GB，重启立刻回到 120MB，然后再慢慢涨回去。Lua 侧的数字更直白：每十分钟打印一次 c…"
tags: ["Lua", "精通", "学习路线"]
category: "Lua学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[Lua 脚本与嵌入式实战](/blog/lua-roadmap/) · 阶段 4（精通）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/lua)。

## 一、先看一个会出事的场景

某游戏服务端用 Lua 写技能结算脚本，每次版本热更都会重新加载一份配置表。上线三天，运维发现进程 RSS 从 120MB 涨到 1.4GB，重启立刻回到 120MB，然后再慢慢涨回去。Lua 侧的数字更直白：每十分钟打印一次 `collectgarbage('count')`，从 8000 一路爬到 400000（单位是 KB）。

出问题的代码只有六行：

```lua
local cache = {}
local function parse(cfg)
  if cache[cfg] then return cache[cfg] end
  local parsed = build(cfg)      -- 把配置表编译成闭包树
  cache[cfg] = parsed
  return parsed
end
```

`cache` 用配置表本身当 key。每次热更都会 `load` 一份全新的配置表，旧表在业务上已经没人用了，但 `cache` 还拿着它；而 `cache` 是模块级 upvalue，模块又被 `package.loaded` 持有，于是这条链上的每一个闭包、每一张子表都活着。更糟的是 table 作 key 比较的是身份而不是内容，热更后同样的配置也会 miss，缓存一条都命中不了，只剩「只增不减」这半个功能。

第二个现象是「手动 GC 也没用」：有人加了 `collectgarbage('collect')`，内存确实掉了一点，十分钟后又涨回来，而且 CPU 多了 8%。

这两个现象对应两件事：**谁在引用它**（可达性），以及**什么时候回收**（GC 策略）。Lua 不管「你以为没用了」，只管「根还能不能走到」。

## 二、原理：它到底怎么运作

Lua 的 GC 是标记-清除（mark and sweep），不是引用计数。这个区别决定了两件事：循环引用本身不会泄漏；但只要有任意一条从根出发的路径能走到对象，它就不会被回收。根包括注册表（registry）、主线程和所有活着的协程的栈、所有闭包捕获的 upvalue，以及宿主 C 侧通过 `luaL_ref` 持有的引用。

一次完整回收分三步。标记阶段从根出发把对象染灰放进队列，逐个取出、把它的子对象也染灰，自己变黑；清除阶段释放仍然是白色的对象；收尾阶段处理弱表和 `__gc`。Lua 5.3 用增量式（incremental），把标记拆成很多小步，每分配若干 KB 就走一步，`pause` 控制「一轮结束后允许内存再涨多少百分比才开下一轮」，`stepmul` 控制「每分配 1KB 走多少步」。好处是停顿短，坏处是总吞吐略低、参数难调。

Lua 5.4 默认换成**分代式**（generational）：对象分年轻代和老年代，minor 回收只扫年轻代，活过一轮的晋升到老年代，老年代涨到阈值才做一次 full 回收。它押注的是「大部分对象朝生夕死」，对脚本类负载通常更划算。两套模式可以用 `collectgarbage('incremental')` 与 `collectgarbage('generational')` 切换，但 `setpause` 和 `setstepmul` 只对增量模式有效——在 5.4 的默认模式下调这两个数，等于什么都没做。

还有一个容易忽略的点：**GC 是被分配驱动的**，不是定时器。不分配内存的长循环可能一直不触发回收；反过来，一秒创建几十万张临时表，GC 会被反复唤醒，CPU 全花在扫描上。所以「减少分配」往往比「调 GC 参数」有效得多。

弱表是这套机制上的一个开关。给表设置元表字段 `__mode`，值为 `'k'`、`'v'` 或 `'kv'`，表示 key 弱引用、value 弱引用、或两者都弱。弱的意思是：**这个引用不算可达**，如果对象只被弱表指着，它就可以被回收，回收时这条记录被删掉。只有「有明确构造过程的对象」才受弱表影响：table、function、thread、userdata；字符串、数字、布尔是值，永远不会因为弱引用被清掉。这一点是后面三个误区里最致命的一个。

弱 key 表从 5.2 起是 ephemeron 表：如果 value 反过来引用 key，这条记录不会因为「value 还活着」而永久驻留——只要 key 从外部不可达，整条记录一起删。这解决了早期 Lua 里「用对象做 key、value 又指回对象」的经典泄漏。

把这套机制画成一张图：根指向注册表和各线程的栈，线程栈指向正在调用的函数，函数指向它的常量表与 upvalue，upvalue 指向被捕获的 table，table 再指向自己的 key 与 value。查泄漏就是沿这张图从根往下走，找出那条本不该存在的边。弱表等于在图上把某条边标成虚线：图上还画着，遍历时却不跟着走。

最后是 `__gc`。对象第一次被标记为「需要终结」时（设置元表那一刻就决定了），GC 会在收尾阶段调用它的 `__gc` 方法，且只调用一次。它不保证及时（可能要等下一轮），不保证顺序，也不该在里面做重活。

## 三、代码逐行

完整程序在下面的 code 字段里：两张表吃同样的数据，一张强引用、一张弱 key，看回收后的条目数。

```lua
local strong = {}
local weakk = setmetatable({}, { __mode = 'k' })

local function fill()
  for i = 1, N do
    local key = { id = i }
    strong[key] = PAYLOAD
    weakk[key] = PAYLOAD
  end
end
```

1. `setmetatable({}, { __mode = 'k' })` —— 元表在创建时就挂上。`__mode` 的改动不保证立刻生效，可能要到下一轮回收才被识别，所以别在运行中途改弱性。
2. `local key = { id = i }` —— 每轮一张新表。table 作 key 时比较的是身份（引用地址），不是内容，所以两张字段完全一样的表也是两个不同的 key。这一行是「缓存永不命中」的根源。
3. `strong[key] = PAYLOAD` —— 这一赋值让 `strong` 成为 key 的强引用根。`fill` 返回后 `key` 这个局部变量虽然没了，对象却还挂在 `strong` 上，回收不了。
4. `weakk[key] = PAYLOAD` —— 弱表里的同一条记录不算根。`fill` 返回后 key 只剩弱引用，下一轮回收就把整条记录删掉。
5. `collectgarbage('collect')` —— 触发一次完整回收。放在这里是**为了让输出可复现**，生产代码不要这么写：它会打断增量节奏，制造一次明显停顿。
6. `strong = nil` —— 断掉唯一的根。注意只置 nil 一张表不够，如果还有闭包 upvalue 或另一张表引用着这些 key，它们照样活着。
7. 计数用 `pairs` 遍历而不是 `#t` —— 弱表删除记录后不保证收缩内部结构，`#` 只对数组部分有意义，计数必须遍历。

代码里的 `PAYLOAD` 是 64 字节字符串，用来放大强弱差异；`N = 2000` 是为了让计数在终端上一眼能读。


## 完整示例代码

```lua
-- gc_weak.lua —— 强引用 / 弱 key / 弱 value / __gc 四件事的对照实验
-- 运行：lua gc_weak.lua   （Lua 5.3 与 5.4 均可）
-- 预期输出（条目计数固定；KB 数字随版本和平台浮动）：
--   filled       strong=2000 weakk=2000  mem=... KB
--   after gc     strong=2000 weakk=0     mem=... KB
--   after drop   strong=0    weakk=0     mem=... KB
--   weak value   entries=0
--   finalized    count=2

local N = 2000
local PAYLOAD = string.rep('x', 64)   -- 固定长度载荷，放大强弱差异

local function kb()
  return collectgarbage('count')      -- 单位 KB，只统计 Lua 堆
end

local function count(t)
  if t == nil then return 0 end
  local n = 0
  for _ in pairs(t) do n = n + 1 end  -- 弱表清空后不收缩，计数只能遍历
  return n
end

local function line(tag, strong, weakk)
  print(string.format('%-12s strong=%d weakk=%d  mem=%.0f KB',
    tag, count(strong), count(weakk), kb()))
end

-- 强引用缓存：缓存持有 key，key 又持有 value，谁都不会死
local strong = {}
-- 弱 key 缓存：key 不可达时整条记录被删
local weakk = setmetatable({}, { __mode = 'k' })

local function fill()
  for i = 1, N do
    local key = { id = i }       -- 每轮一张新表：身份不同，不能当值相等用
    strong[key] = PAYLOAD
    weakk[key] = PAYLOAD
  end
end

fill()                            -- 函数返回，所有 key 只剩「被表引用」这一种状态
line('filled', strong, weakk)     -- strong=2000 weakk=2000

collectgarbage('collect')         -- 一次完整回收
line('after gc', strong, weakk)   -- strong=2000 weakk=0

strong = nil                      -- 断掉强引用这个根
collectgarbage('collect')
collectgarbage('collect')         -- 第二轮：给 finalizer 与弱表清理留余量
line('after drop', strong, weakk) -- strong=0 weakk=0

-- 弱 value：适合「旁挂元数据」，对象活着数据才在
local meta = setmetatable({}, { __mode = 'v' })
do
  local obj = {}
  meta[1] = obj                   -- key 是数字，弱的是 value
end
collectgarbage('collect')
print(string.format('%-12s entries=%d', 'weak value', count(meta)))   -- entries=0

-- __gc：只调用一次，时机不确定
local finalized = 0
local function make(id)
  -- 元表必须在对象被 GC 看见之前就带上 __gc
  return setmetatable({ id = id }, {
    __gc = function(_) finalized = finalized + 1 end,
  })
end

do
  local a, b = make(1), make(2)
  a, b = nil, nil
end
collectgarbage('collect')
collectgarbage('collect')
print(string.format('%-12s count=%d', 'finalized', finalized))         -- count=2
```

## 四、三个常见误区

### 误区一：`collectgarbage('collect')` 能立刻把内存还回去

现象：调用后 `count` 只降了一点，甚至不降，于是以为「GC 没生效」。

原因：它只回收**不可达**对象。栈上还没被覆盖的局部变量、闭包 upvalue、C 侧 registry 引用、正在被 finalizer 排队处理的对象，全都算可达。另外，Lua 的字符串表、栈本身，以及分配器向操作系统要来的页，通常不会立刻归还给 OS——`count` 降了，RSS 也可能不降。

正确做法：把 `count` 当成「Lua 堆的趋势线」，先找出谁在引用，再谈回收；需要精确定位时看前后差值并二分注释代码，而不是反复 `collect`。

### 误区二：给缓存加 `__mode = 'k'`，字符串 key 也会被清掉

现象：用 URL 或用户 ID 当 key 的缓存，加了弱表之后内存照样涨，于是断定「弱表没用」。

原因：字符串是值，不是带生命周期的对象。弱表不会删除字符串 key，也不会删除字符串 value，`__mode = 'k'` 只对 table、function、thread、userdata 生效。

正确做法：要么用对象做 key（请求对象、userdata 句柄），要么承认这是强缓存，改用「显式上限 + LRU 淘汰」控制增长。

### 误区三：调 GC 参数能治内存问题

现象：把 `setpause` 调到 1000，内存峰值反而更高；或者用 `collectgarbage('stop')` 压测，进程直接 OOM。

原因：`pause` 只是推迟下一轮回收，不是减少分配；`stop` 是彻底关掉回收，只适合「接下来会一次性分配很多、之后统一收」的极端场景。更关键的是，5.4 默认分代模式，`setpause` 与 `setstepmul` 对分代模式无效。

正确做法：先降分配（复用 table、避免循环拼字符串、别在热路径建闭包），再考虑模式选择；要观测就记录 `count` 曲线和单次 `collectgarbage('step')` 的耗时，而不是凭感觉调参。

## 五、边界与代价

弱表不是「有界缓存」。它没有容量概念，回收时机由 GC 决定，命中率会随负载抖动；线上需要可预测命中率时，用「显式容量 + LRU」而不是弱表。

`__gc` 不是析构函数。它不保证及时、不保证顺序，5.4 里 finalizer 抛错还会被吞成警告；不要在里面关文件、发网络请求、写日志。真要做资源释放，用显式的 `close()` 方法，并由上层 `pcall` 保证一定被调用。

分代 GC 也有代价：老年代堆积大量长生命周期对象（比如全局缓存）时，一次 full 回收的停顿比增量模式更长；它对「每秒创建几万个短命 table」的脚本更友好，对「少量大对象长期存活」的脚本未必。

反例：插件系统用弱 value 表注册插件，宿主没有其他引用，于是插件被回收，表现为「插件随机消失」。这种场景必须强引用，卸载走显式 `unload`。

观测成本也要说清：`collectgarbage('count')` 只统计 Lua 堆，C 侧 `malloc` 的内存它看不见；生产上要同时看 RSS 和 Lua 堆，两者背离通常意味着宿主侧泄漏或字符串表膨胀。

## 六、动手任务

给一个 memoize 加两种模式，用数字证明差异。

输入：`memoize(f, weak)`，`weak` 为 true 时用 `setmetatable({}, { __mode = 'k' })` 做缓存，为 false 时用普通表。测试数据是 10000 个临时 table，每个先塞 3 个元素，再调用 `f(t)` 返回 `#t`。

预期输出，自己验证：

- 强模式：调用结束后 `count(cache)` 为 10000，`collectgarbage('collect')` 后再数仍是 10000，`collectgarbage('count')` 不回落。
- 弱模式：调用结束后 `count(cache)` 为 10000（调用期间对象仍然可达），`collectgarbage('collect')` 后回落到 0，`count` 明显下降。

再做一步：在弱模式下对**同一个**对象连续调用两次，确认第二次命中，因为调用方还持有它。这一步能验证「弱引用不等于立刻回收」，也能解释为什么弱表不适合要求稳定命中率的缓存。

## 七、一句话总结

- 可达性决定生死，引用计数的直觉在 Lua 里会骗你。
- 弱表只弱化对象，字符串和数字永远清不掉。
- `collect` 解决不了泄漏，它只是把「什么时候回收」提前了一点。
- 分代模式下调 `pause` 是无效操作；先降分配，再谈参数。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/lua)
- 🧭 章节导航：[← 上一篇：09 · 协程调度与状态机](/blog/posts/lua-roadmap-09-coroutine-scheduler/) ｜ [路线目录](/blog/lua-roadmap/) ｜ [下一篇：11 · 性能：局部变量、table 复用与 LuaJIT →](/blog/posts/lua-roadmap-11-performance-and-luajit/)
