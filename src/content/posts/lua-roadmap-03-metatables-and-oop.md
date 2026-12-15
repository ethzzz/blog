---
title: "03 · metatable 与「Lua 怎么做面向对象」"
published: 2026-12-13T10:30:00+08:00
description: "Lua 没有 class 关键字，面向对象是用 table 加 metatable 拼出来的。拼错一个环节，代码不会在定义处报错，而是在某个调用点以奇怪的方式失败。"
tags: ["Lua", "入门", "学习路线"]
category: "Lua学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[Lua 脚本与嵌入式实战](/blog/lua-roadmap/) · 阶段 1（入门）· 预计 50 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/lua)。

## 一、先看一个会出事的场景

Lua 没有 `class` 关键字，面向对象是用 table 加 metatable 拼出来的。拼错一个环节，代码不会在定义处报错，而是在某个调用点以奇怪的方式失败。

第一个是「方法调用时 `self` 不见了」。定义时用了点号，调用时用了冒号：

```lua
local Account = {}
Account.__index = Account

function Account.deposit(n)        -- 少了 self
  self.balance = self.balance + n  -- 这里 self 是 nil
end

local acc = setmetatable({ balance = 100 }, Account)
acc:deposit(10)                    -- attempt to index a nil value (local 'self')
```

`acc:deposit(10)` 等价于 `acc.deposit(acc, 10)`，第一个实参 `acc` 被塞进了形参 `n`，函数体里根本没有 `self` 这个名字，于是报 `nil`。反过来，定义用冒号、调用用点号，`self` 会变成 `10`，报错信息更难懂。

第二个是「只读配置被改了，而且没报错」：

```lua
local cfg = { debug = false }
setmetatable(cfg, { __newindex = function() error("read-only") end })
cfg.debug = true                   -- 没有报错
print(cfg.debug)                   -- true
```

`__newindex` 只在「键不存在」时触发。`debug` 已经在表里，赋值直接写进去，元方法完全没参与。很多「只读表」实现漏了这一点，上线后配置被悄悄改掉才发现。

第三个是「继承之后 `tostring` 失效」。子类实例能调用父类方法，但打印出来是 `table: 0x...`，`==` 也永远为 false。原因不是继承写错了，而是元方法不会沿着 `__index` 链继承——这是本课最容易踩的坑。

## 二、原理：它到底怎么运作

metatable 就是一张普通的 table，通过 `setmetatable(t, mt)` 挂到另一张表上；每张表最多一个 metatable，多张表可以共享同一个。它本身不改变表的存储，只在特定操作发生时被查询：读一个不存在的键查 `__index`，写一个不存在的键查 `__newindex`，调用表查 `__call`，打印查 `__tostring`，比较查 `__eq`/`__lt`/`__le`，拼接查 `__concat`，取长度查 `__len`，四则运算查 `__add` 等。没有对应元方法时，Lua 按默认规则处理或直接报错。

`__index` 是最核心的一个。访问 `t.k` 时，Lua 先做原始查找；找到了就返回，完全不管 metatable。只有原始查找得到 `nil`，才去看 `mt.__index`：如果它是函数，调用 `mt.__index(t, k)` 并把返回值作为结果；如果它是表，就对这个表重复同样的「先原始查找、再查它的 metatable」流程，于是形成一条链。链的尽头是 `nil`。`rawget(t, k)` 跳过整条链，只做原始查找；`pairs`、`next`、`#`（在没有 `__len` 时）也都不会去走 `__index`。所以「给表加默认值」的代价是：命中的键零成本，没命中的键每层一次查找，链越长越慢。

`__newindex` 对称但有陷阱：它只在「键不存在」时触发。键存在时，赋值是原始写入，元方法没机会插手。如果 `mt.__newindex` 是表，赋值会被转发到那张表（同样遵守那张表的 metatable），这就是代理表；如果是函数，调用 `mt.__newindex(t, k, v)`，函数里必须用 `rawset(t, k, v)` 才能真正写进原表，否则直接 `t[k] = v` 会再次触发 `__newindex`，无限递归。`rawset` 和 `rawget` 一样，是绕过元方法的逃生门。

面向对象就是这三个机制的组合。类是一张表，实例是另一张表；`Class.__index = Class` 让实例在找不到字段时去类表里找方法；`Class.new` 负责 `setmetatable(instance, Class)`。方法用 `function Class:method(...)` 定义，等价于 `Class.method = function(self, ...)`；调用 `obj:method(a)` 等价于 `obj.method(obj, a)`。冒号不是语法糖那么简单，它同时决定了「定义时有没有 self」和「调用时传不传 self」，两边必须配对。

继承要接两条链。第一条是实例到子类：`Sub.__index = Sub`，否则子类实例找不到子类方法。第二条是子类到父类：`setmetatable(Sub, { __index = Base })`，这样 `Sub.deposit` 这种「类表上的查找」才能落到 `Base`。实例方法查找于是变成：实例原始查找 → `Sub` → `Base`。构造函数通常先调父类 `Base.new(...)` 拿到初始化好的实例，再 `setmetatable(self, Sub)` 把元表换成子类，最后补子类字段。

关键限制：元方法是「在 metatable 上原始查找」的，不会走 `__index` 链。也就是说，`Sub` 的 metatable 是 `{ __index = Base }`，`Sub` 自己没写 `__tostring` 时，`tostring(sub_instance)` 不会去 `Base` 找 `__tostring`，而是直接当作没有，输出默认的 `table: 0x...`。`__eq`、`__lt`、`__call` 全都一样。做继承时要么把需要的元方法显式复制到子类表上，要么用「元方法表 + 类表」两层结构，把元方法集中放在一个会被继承的位置——但后者需要自己实现查找，Lua 不会替你走。

还有几条选择规则要记住：`__eq` 只在两个操作数都是 table（或都是 userdata）时才会被考虑，table 和数字比较永远为 false；`__lt`/`__le` 在两侧不都是数字、也不都是字符串时走元方法；`__le` 在 5.3 缺失时会退化成 `not (b < a)`，5.4 去掉了这个回退；`__eq` 的结果会被转成布尔值；`__tostring` 必须返回字符串，否则 `print` 报错。`__metatable` 字段可以锁住 metatable，让 `getmetatable` 返回你设定的值、`setmetatable` 直接报错，这是库作者防止调用方改元表的常用手段。

## 三、代码逐行

先看一个最小的「值对象」，它把构造、方法、运算符重载放在一起：

```lua
local Vec = {}
Vec.__index = Vec

function Vec.new(x, y)
  return setmetatable({ x = x, y = y }, Vec)
end

function Vec:add(other)
  return Vec.new(self.x + other.x, self.y + other.y)
end

Vec.__add = function(a, b) return a:add(b) end
Vec.__eq = function(a, b) return a.x == b.x and a.y == b.y end
Vec.__tostring = function(v) return "(" .. v.x .. ", " .. v.y .. ")" end

local v = Vec.new(1, 2) + Vec.new(3, 4)
print(v, v == Vec.new(4, 6))       -- (4, 6) true
```

逐行解释：

- `local Vec = {}`：类本身只是一张空表。它同时承担三个角色：实例方法的仓库、实例的 metatable、`__index` 的目标。把这三个角色分开（方法表、元表、类表）是更工程化的写法，但小对象用一张表最省事。
- `Vec.__index = Vec`：让实例在找不到字段时回到 `Vec` 找。去掉这一行，`v:add(...)` 会报 `attempt to call a nil value (method 'add')`，因为方法只存在于 `Vec` 上，实例自己没有。
- `setmetatable({ x = x, y = y }, Vec)`：创建实例并挂元表。注意这里先构造表再挂元表，顺序不能反；如果先 `setmetatable({}, Vec)` 再赋值 `x`、`y`，因为 `Vec` 没有 `__newindex`，赋值仍然是原始写入，结果一样，但多了一次元表设置。
- `function Vec:add(other)`：定义成 `Vec.add = function(self, other)`。`self` 是隐式的第一个参数；写成 `function Vec.add(other)` 而用冒号调用，`other` 会收到实例本身，`self` 变成 `nil`。
- `Vec.__add = function(a, b) return a:add(b) end`：`+` 的元方法。两个操作数都是 `Vec` 实例时，`a + b` 调它；如果 `a` 是 `Vec`、`b` 是数字，Lua 仍会尝试 `a` 的 `__add`，所以要在函数里做类型检查，否则 `a:add(b)` 会在 `b.x` 上崩。
- `Vec.__eq = function(a, b) ...`：让「内容相等」成立。Lua 只在两个操作数都是 table 时调用它，且会先用第一个操作数的元方法；`v == 1` 永远 false，不会进这个函数。`~=` 是 `==` 取反，也会走它。
- `Vec.__tostring = function(v) ...`：`tostring` 和 `print` 会查 metatable 上的这个字段。它必须返回字符串；返回数字会报 `'__tostring' must return a string`。
- `local v = Vec.new(1, 2) + Vec.new(3, 4)`：先算 `+` 得到新实例，再赋给 `v`。`__add` 返回的是 `Vec` 实例而不是普通表，所以 `v` 仍然能继续调用方法；如果返回 `{ x = ..., y = ... }` 没挂元表，下一行 `tostring(v)` 就会退回默认输出。


## 完整示例代码

```lua
-- lua-03 完整示例：table + metatable 实现类、继承、运算符重载与只读代理
-- 运行：lua basic-03.lua（Lua 5.3 / 5.4 均可）

local Account = {}
Account.__index = Account

function Account.new(owner, balance)
  return setmetatable({ owner = owner, balance = balance or 0 }, Account)
end

function Account:deposit(n)
  self.balance = self.balance + n
  return self
end

function Account:withdraw(n)
  if n > self.balance then
    return nil, "insufficient funds"
  end
  self.balance = self.balance - n
  return self.balance
end

function Account:describe()
  return self.owner .. ": " .. tostring(self.balance)
end

-- 元方法必须挂在 metatable 上；它们不会沿 __index 链继承
Account.__tostring = function(self) return self:describe() end
Account.__eq = function(a, b) return a.balance == b.balance end
Account.__lt = function(a, b) return a.balance < b.balance end
Account.__add = function(a, b)
  return Account.new(a.owner .. "+" .. b.owner, a.balance + b.balance)
end
Account.__call = function(self, n) return self:deposit(n) end

-- 继承：实例 -> Savings -> Account
local Savings = setmetatable({}, { __index = Account })
Savings.__index = Savings

function Savings.new(owner, balance, rate)
  local self = Account.new(owner, balance)
  setmetatable(self, Savings)
  self.rate = rate
  return self
end

function Savings:add_interest()
  self.balance = self.balance + self.balance * self.rate // 100
  return self
end

-- 显式复制元方法，否则 tostring/==/< 在子类实例上会失效
Savings.__tostring = Account.__tostring
Savings.__eq = Account.__eq
Savings.__lt = Account.__lt
Savings.__add = Account.__add
Savings.__call = Account.__call

local a = Account.new("ann", 100)
local b = Account.new("bob", 50)

print(tostring(a))                       -- ann: 100
print(a == Account.new("x", 100), a < b) -- true	false

a(25)                                    -- __call：等价于 a:deposit(25)
print(a.balance)                         -- 125
print(tostring(a + b))                   -- ann+bob: 175

local s = Savings.new("sue", 200, 10)
s:add_interest()
print(tostring(s))                       -- sue: 220
print(s:withdraw(1000))                  -- nil	insufficient funds
print(s.balance)                         -- 220

-- 顺着 metatable 链判断实例属于哪个类
local function is_instance(obj, class)
  local mt = getmetatable(obj)
  while mt do
    if mt == class then
      return true
    end
    local parent = getmetatable(mt)
    mt = parent and parent.__index or nil
  end
  return false
end

print(is_instance(s, Account), is_instance(a, Savings)) -- true	false

-- 只读代理：自身必须为空，所有读写都转发到 store
local function readonly(store)
  return setmetatable({}, {
    __index = store,
    __newindex = function(_, k)
      error("attempt to modify read-only key '" .. tostring(k) .. "'", 2)
    end,
  })
end

local limits = readonly({ max = 10 })
print(limits.max)                        -- 10
local ok, err = pcall(function() limits.max = 20 end)
print(ok, err ~= nil)                    -- false	true
```

## 四、三个常见误区

### 误区一：`__index` 在每次访问时都会执行

现象：以为给表挂了 `__index` 函数，就能拦截所有读取、做日志或权限检查；结果读已有字段时函数一次都没进。

为什么错：`__index` 只在原始查找失败时触发。已经存在的键直接返回，元方法不参与；`rawget` 永远跳过它；`pairs` 只看表自身；`#` 默认也不看它（除非定义了 `__len`）。想把「读」变成可拦截的操作，只能让表本身保持为空、把所有数据放到另一张表里，用代理的方式做。

正确做法：默认值、懒加载、只读视图这些需求适合 `__index`；审计每次读取不适合，应该显式包一层函数。调试时用 `rawget(t, k)` 确认「这个值到底是表里的，还是元表给的」。

### 误区二：`__newindex` 能拦截所有赋值

现象：给已有字段的表挂 `__newindex` 做只读保护，结果赋值成功；或者代理表内部用 `t[k] = v` 写回，造成无限递归。

为什么错：`__newindex` 只在键不存在时触发；已存在的键走原始写入。代理表的 `__newindex` 函数里如果写 `t[k] = v`，键仍然不存在，于是再次触发自己，直到栈溢出。

正确做法：只读要么用空代理表加一个内部存储表（所有读走 `__index`，所有写走 `__newindex`），要么在赋值处做校验而不是依赖元方法；元方法内部写回一律用 `rawset`。还要接受一个事实：`rawset` 永远能绕过你的保护，Lua 层面没有真正的私有。

### 误区三：继承之后元方法会自动继承

现象：父类定义了 `__tostring`、`__eq`，子类实例调用 `tostring` 得到 `table: 0x...`，`==` 也比较不出内容相等；但普通方法 `obj:deposit()` 却工作正常。

为什么错：普通方法走 `__index` 链，所以能继承；元方法是 VM 直接在 metatable 上做原始查找，不走 `__index`。子类的 metatable 是 `Sub`，`Sub` 上没有 `__tostring`，VM 就认为没有，不会去 `Sub` 的 metatable 里找。

正确做法：做继承时把需要的元方法显式复制到子类表上，或者在 `Sub` 上重新定义；也可以设计一个「元方法表」专门存放这些函数，让每个类的 metatable 指向它的一层拷贝。写完继承后用 `tostring`、`==`、`#` 各测一次，不要只测普通方法。

## 五、边界与代价

- 元表会让「读一个字段」从一次哈希查找变成一条链上的多次查找。链有三层、每秒几十万次访问时，开销很实在；`__index` 是函数时还要加一次函数调用。热路径里先把方法或字段缓存成局部变量（`local deposit = obj.deposit`），或者干脆用普通函数加显式参数。
- 调试成本明显上升。拼错的字段名不会报错，`__index` 返回 `nil` 或默认值，错误被推迟到很远的地方；`__newindex` 会把写入藏起来，`pairs` 看不到继承来的字段，序列化出来的对象缺一半。线上排查时先 `getmetatable`、再 `rawget`，确认值到底来自哪一层。
- 这套 OOP 没有访问控制。`rawset` 可以改任何字段，`getmetatable` 可以拿到类表，`type(instance)` 仍然是 `"table"`，`#instance` 也不是元素个数。需要不变量的对象，只能靠构造函数校验加文档约束，不能指望语言强制。
- 序列化和跨语言边界会丢方法。JSON 编码器只看表里的键，继承来的方法、元表本身都不会被编码；反过来从 JSON 解出来的对象也没有元表。持久化时存「数据」，恢复时重新 `setmetatable`，不要试图序列化行为。
- 反例：数值密集的向量/矩阵运算，每次 `a + b` 都走 `__add`、每次取分量都走 `__index`，通常比直接用 `{x, y}` 加普通函数明显更慢；这种场景应该用扁平数组和普通函数，把 OOP 留给「对象数量有限、调用不频繁」的业务层。

## 六、动手任务

用 table + metatable 实现一个 `Stack`，再派生出有容量上限的 `BoundedStack`。

要求：

1. `Stack.new()` 返回实例，内部用 `items` 数组和 `n` 计数（不要依赖 `#items` 判断空）。
2. `push(v)` 返回 `self` 以便链式调用；`pop()` 在空栈时返回 `nil, "empty"`，否则返回值；`peek()` 只看不弹。
3. 定义 `__len` 返回 `n`，`__tostring` 返回 `Stack[1, 2, 3]` 形式，`__eq` 比较两个栈的 `n` 和每个元素。
4. `BoundedStack.new(cap)` 继承 `Stack`：普通方法要能继承，`push` 在 `n >= cap` 时返回 `nil, "full"`；记得处理元方法不会自动继承的问题。
5. 验证：`s` 依次 push `1,2,3`，打印 `#s` 和 `tostring(s)`；`pop()` 得到 `3`；两个内容相同的栈 `==` 为 true；容量为 2 的栈 push 三次，第三次返回 `nil, "full"`。

预期输出：

```text
3	Stack[1, 2, 3]
3
true
nil	full
```

做完再改一版：给 `Stack` 加 `__concat`，让 `s1 .. s2` 返回一个包含两者元素的新栈；再想清楚「新栈应该属于 `Stack` 还是 `BoundedStack`」，把答案写进注释。

## 七、一句话总结

- metatable 是一张普通表，只在特定操作发生时被查询；`__index` 管读缺失键，`__newindex` 管写缺失键。
- `__index`/`__newindex` 都只处理「键不存在」的情况，已存在的键直接原始读写，`rawget`/`rawset` 永远能绕过。
- OOP = 类表 + `Class.__index = Class` + 实例 `setmetatable`；冒号定义和冒号调用必须配对。
- 继承要接「实例→子类→父类」两条链，且元方法不会沿 `__index` 继承，必须显式复制。
- 元表把查找和调试变复杂；热路径用普通函数，业务层再用它换可读性。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/lua)
- 🧭 章节导航：[← 上一篇：02 · 函数：多返回值、变长参数与闭包](/blog/posts/lua-roadmap-02-functions-and-closures/) ｜ [路线目录](/blog/lua-roadmap/) ｜ [下一篇：04 · 迭代器与泛型 for：pairs 和 ipairs 的区别 →](/blog/posts/lua-roadmap-04-iterators-pairs-ipairs/)
