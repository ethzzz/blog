---
title: "09 · 协程调度与状态机"
published: 2026-12-13T13:30:00+08:00
description: "一个登录流程被写成了五层回调：请求验证码 → 校验验证码 → 拉取玩家档案 → 拉取背包 → 进主城。每一步都要处理成功、失败、重试三种情况，代码长到 400 行，其中“重试”分支复制了三份。后来产品要求“进主城失败时回到登录界面…"
tags: ["Lua", "实战", "学习路线"]
category: "Lua学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[Lua 脚本与嵌入式实战](/blog/lua-roadmap/) · 阶段 3（实战）· 预计 50 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/lua)。

## 一、先看一个会出事的场景

一个登录流程被写成了五层回调：请求验证码 → 校验验证码 → 拉取玩家档案 → 拉取背包 → 进主城。每一步都要处理成功、失败、重试三种情况，代码长到 400 行，其中“重试”分支复制了三份。后来产品要求“进主城失败时回到登录界面并清掉临时资源”，没人敢改——因为清理逻辑散落在五个回调里，漏一个就泄漏一份资源。第二个故障更隐蔽：战斗流程用计时器推进，玩家在结算动画播放中途退出，结算协程停在 `yield` 上再也没被恢复，它持有的怪物表和战斗日志一直不释放，内存监控上表现为“每场战斗涨一点”。

这两个故障指向同一个问题：多步流程的状态放在了回调闭包里，谁也没法一眼看出“现在走到第几步、还剩哪些清理没做”。协程给出的答案是把这个流程写成一个函数，用 `yield` 表示“等一会儿”，让调用栈自己记住进度。但协程不是线程，不能被打断，也不能并行，误用会得到“卡死”或“取消不掉”的新问题。这一节先讲协程的挂起与恢复，再讲一个几十行的调度器，最后讲取消与超时的真实边界。

## 二、原理：它到底怎么运作

协程是一个独立的执行栈加一个状态字段，状态只有四种：`suspended`（挂起，可以恢复）、`running`（正在跑）、`normal`（它恢复了别人，自己让出了控制权）、`dead`（结束或出错）。`coroutine.create(f)` 只是创建一个协程对象，不会执行 `f`；第一次 `coroutine.resume(co, ...)` 才开始跑，参数直接传给 `f`。跑到 `coroutine.yield(a, b)` 时，协程把 `a, b` 交回给 resume 的调用方并挂起；下一次 resume 传入的参数，会成为 `yield` 的返回值。两个方向都是多值传递，所以协程既能当生产者也能当消费者。

调度器的核心只有三件事：就绪队列、虚拟时钟、恢复顺序。任务把“我要等多久”作为 `yield` 的值交给调度器，调度器把任务放回队列并记下唤醒时间；每轮从队列里取出唤醒时间最早的任务，把时钟推到它的唤醒时间，再 resume 它。时钟只前进不后退，所以整个系统是确定性的：同样的输入、同样的等待时长，输出顺序每次都一样，这一点对测试和回放极其重要。要保证确定性，排序必须带第二关键字：`table.sort` 不是稳定排序，两个任务唤醒时间相同时，谁先谁后由排序算法决定，不写第二关键字就会出现“偶发顺序错乱”。

取消和超时在协作式模型里都不是“打断”，而是“不再恢复”。你无法从外部终止一个正在执行的协程，因为没有任何抢占点；你能做的只是把任务标记成已取消，等它下次被唤醒时直接丢掉，不 resume。协程于是永远停在最后一个 `yield` 上，它栈上的局部变量不会被释放，写在 `yield` 之后的清理代码也永远不会执行——这是取消最容易被忽略的代价。同理，超时检查只能发生在唤醒时：一个任务在 `t=100` 时被挂起、要求等 500，即使它的截止时间是 200，调度器也要等到 `t=600` 把它取出来才发现超时，所以“实际取消时间”通常晚于“截止时间”。

协程与回调的取舍可以一句话概括：协程把状态放在调用栈上，回调把状态放在闭包或对象里。线性流程、需要顺序和重试的用协程；事件驱动、可能被多次触发、需要广播的用回调。协程的代价是栈被切成一段段，报错时调用栈只覆盖当前协程。

## 三、代码逐行

`table.sort(self.tasks, function(a, b) if a.wake ~= b.wake then return a.wake < b.wake end return a.id < b.id end)`：第一个键是唤醒时间，第二个键是创建序号。少了第二个键，启动时五个任务同在 0 时刻到期，谁先打印会随运行环境变化，测试就变成“偶尔失败”。`id` 用自增计数而不是 `tostring(task)`，因为表地址在不同进程里不同。

`self.now = math.max(self.now, task.wake)`：时钟只前进不后退。如果直接写 `self.now = task.wake`，当一个早于当前时间的任务被插入（比如在回调里补一个“立即执行”），时钟会倒流，已经算好的超时判定全部失效。

`if task.deadline and self.now > task.deadline then` 这一段的**位置**是关键：它在 `coroutine.resume` 之前。任务先被取出、时钟先被推进，然后才检查截止时间，所以超时任务不会再多跑一步，但它也确实是在“被唤醒的那一刻”才被发现，而不是在截止时间点。想要更精确的超时，得在任务每次 `yield` 时自己检查 `now`，或者拆出一个专门扫描截止时间的定时器任务。

`local ok, wait = coroutine.resume(task.co)`：`resume` 永远不抛异常，它把协程内的错误包成 `false` 加错误信息返回。这一点让调度器可以做到“一个任务崩了不影响其他任务”，是它比裸 `pcall` 包裹回调更好的地方。但要注意，错误信息里没有跨 `yield` 的调用栈，排查时通常需要 `debug.traceback(co)` 补一份。

`if coroutine.status(task.co) == "dead" then`：判断任务是否结束。这也是为什么用 `coroutine.create` 而不是 `coroutine.wrap`——`wrap` 只返回一个 resume 函数，拿不到协程对象，就没法查 `status`，只能靠“yield 返回了特殊值”来猜结束，一旦任务正常 `return` 就会被误判成挂起，然后被反复放回队列，变成死循环。

`task.wake = self.now + (tonumber(wait) or 0)`：把“等待”外化成数据。`tonumber` 是防御性的：任务如果 `yield` 了字符串或 `nil`，直接相加会抛错，兜底成 0 意味着“下一个时钟点继续”，比崩溃好。代价是写错类型的任务会静默变成忙等，所以更好的做法是断言 `type(wait) == "number"`。

`sched:cancel("voice")` 只是给任务打标记，真正的丢弃发生在它下次从队列里被取出时。这解释了为什么日志里取消时间是 180 而不是调用取消的 150——中间它还躺在队列里。如果调用方需要“立刻释放”，就得让任务自己在 `yield` 之后检查取消标记并执行清理，或者用 5.4 的 `coroutine.close`（配合 `<close>` 变量）在挂起状态下做收尾。

`local rule = states[state] and states[state][event]` 这一段是表驱动的状态机：状态是键，事件是二级键，规则里放目标状态和可选的 `guard`。它的好处是“合法转移”变成一份可读的数据，加一个状态只需要加一行，不会漏改 `if/else`；非法事件统一返回 `false` 加原因。协程负责“流程怎么走”，状态机负责“这一步允不允许”，两者配合时，协程只发事件，规则集中在表里。


## 完整示例代码

```lua
-- lua-12 完整示例：协作式调度器 + 表驱动状态机
-- 不做真实等待：任务 yield 一个时长，调度器只推进虚拟时钟，所以输出顺序固定
-- Lua 5.3/5.4 与 Fengari 均可运行

local Scheduler = {}
Scheduler.__index = Scheduler

function Scheduler.new()
  return setmetatable({ now = 0, tasks = {}, seq = 0 }, Scheduler)
end

function Scheduler:spawn(name, fn, deadline)
  self.seq = self.seq + 1
  local task = {
    id = self.seq,
    name = name,
    co = coroutine.create(fn),   -- 用 create 而不是 wrap，才能查 status
    wake = self.now,
    deadline = deadline,
  }
  self.tasks[#self.tasks + 1] = task
  return task
end

function Scheduler:cancel(name)
  for _, t in ipairs(self.tasks) do
    if t.name == name then t.cancelled = true end
  end
end

function Scheduler:step()
  -- 唤醒时间优先，同一时刻按创建序号，保证顺序确定
  table.sort(self.tasks, function(a, b)
    if a.wake ~= b.wake then return a.wake < b.wake end
    return a.id < b.id
  end)
  local task = table.remove(self.tasks, 1)
  if not task then return false end
  self.now = math.max(self.now, task.wake)     -- 时钟只前进

  if task.cancelled then
    print(("[%3d] 取消 %s（外部请求）"):format(self.now, task.name))
    return true
  end
  if task.deadline and self.now > task.deadline then
    print(("[%3d] 取消 %s（超过截止 %d）"):format(self.now, task.name, task.deadline))
    return true
  end

  local ok, wait = coroutine.resume(task.co)    -- 协程内错误不会抛给调度器
  if not ok then
    print(("[%3d] %s 抛错：%s"):format(self.now, task.name, tostring(wait)))
    return true
  end
  if coroutine.status(task.co) == "dead" then
    print(("[%3d] %s 结束"):format(self.now, task.name))
  else
    task.wake = self.now + (tonumber(wait) or 0)  -- 把等待外化成数据
    self.tasks[#self.tasks + 1] = task
  end
  return true
end

function Scheduler:run(limit)
  local n = 0
  while n < limit and self:step() do n = n + 1 end
  return self.now
end

local sched = Scheduler.new()

sched:spawn("login", function()
  print("  [login] 请求验证码")
  coroutine.yield(50)
  print("  [login] 提交密码")
  coroutine.yield(120)
  print("  [login] 拿到 token")
  return "token"
end)

sched:spawn("ping", function()
  for i = 1, 2 do
    print("  [ping] 心跳 " .. i)
    coroutine.yield(100)
  end
end)

sched:spawn("preload", function()
  for i = 1, 5 do
    print("  [preload] 资源 " .. i)
    coroutine.yield(80)
  end
end, 200)

sched:spawn("voice", function()
  print("  [voice] 预载语音 1")
  coroutine.yield(90)
  print("  [voice] 预载语音 2")
  coroutine.yield(90)
  print("  [voice] 预载语音 3")
end)

sched:spawn("ui", function()
  print("  [ui] 打开背包面板")
  coroutine.yield(150)
  sched:cancel("voice")
  print("  [ui] 离开页面，取消语音")
end)

print("虚拟时钟终点:", sched:run(40))      --> 虚拟时钟终点:	240
print("剩余任务:", #sched.tasks)            --> 剩余任务:	0

-- 表驱动状态机：合法转移是一份数据，不是一串 if/else
local Quest = {
  idle    = { accept = { to = "running" } },
  running = { finish = { to = "done" }, abandon = { to = "idle" } },
  done    = {},
}

local function fire(states, state, event, ctx)
  local rule = states[state] and states[state][event]
  if not rule then return state, ("%s 不接受 %s"):format(state, event) end
  if rule.guard and not rule.guard(ctx) then return state, "guard 未通过" end
  return rule.to
end

print(fire(Quest, "idle", "finish"))       --> idle	idle 不接受 finish
print(fire(Quest, "idle", "accept"))       --> running
print(fire(Quest, "running", "finish"))    --> done
```

## 四、三个常见误区

### 误区一：以为 `yield` 可以在任何地方调用

在 `table.sort` 的比较器、`string.gsub` 的替换函数、C 库回调里调用 `yield`，会得到 `attempt to yield across a C-call boundary`。原因是这些位置是从 C 代码里回调进 Lua 的，栈上有一段 C 帧，Lua 无法把这段帧保存下来再恢复。正确做法是把 `yield` 放在由调度器直接 resume 的纯 Lua 调用链上；确实需要在排序过程中等待，就先把数据收集出来，排完序再 `yield`。

### 误区二：以为协程可以被强杀

很多人找 `coroutine.kill`。Lua 没有这个函数，因为正在执行的 Lua 代码没有安全的中断点。`coroutine.close` 是 5.4 才有的，它只能关闭“挂起或已死”的协程，作用是触发 `to-be-closed` 变量的清理，而不是打断正在跑的代码。真正需要强杀的场景（用户脚本死循环）只能靠沙箱里的指令计数钩子抛错，那属于另一套机制。

### 误区三：以为协程能加速计算，或者等于多线程

协程是单线程协作式调度：同一时刻只有一个协程在跑，`yield` 只是把控制权交出去，不会让两段代码并行。把 CPU 密集的循环塞进协程，总耗时一点不会减少，反而多了切换和调度开销。它的价值在于“用同步写法表达异步流程”，让等待期间可以去跑别的任务；真要压满多核，得用多进程或宿主提供的线程。

## 五、边界与代价

协作式调度最大的边界是没有抢占：任何一个任务只要不 `yield`，整个调度器就停摆，其他任务的超时、心跳、渲染全部延迟。所以协程里不能有长循环；必须把长任务切成小片，每片结束 `yield(0)`。这个约束没有编译期检查，只能靠代码评审和运行时监控。

第二个代价是调试。跨 `yield` 的调用栈不连续，`debug.traceback` 只能看到当前这一段；错误发生时如果不在 resume 处记录协程名，日志里就只有一个匿名栈。实践做法是给每个任务一个名字，resume 失败时打印“任务名 + traceback”，并监控单次 resume 的耗时。

第三个代价是内存与清理。每个协程持有自己的栈，几千个常驻协程的内存不可忽略；被取消的协程停在 `yield` 上，栈上的表不会自动释放，必须靠显式清理或 5.4 的 `coroutine.close`。

反例：把每帧 AI 决策做成几百个常驻协程轮转，总耗时不变、内存翻倍，一个 AI 不让出就卡住整帧，这里该用状态机分片。

## 六、动手任务

在示例调度器上加两个能力，并用固定输出验证：

1. **重试**：给任务加 `retries` 参数；任务通过 `yield({retry = true})` 表示“这一步失败，请重试”，调度器按 `retries` 次数重试，每次等待时间翻倍（100 → 200 → 400），超过次数后打印 `give up` 并把任务标记为失败。
2. **优先级**：`spawn` 增加 `priority` 参数（数字越小越优先），排序时先比 `wake`，再比 `priority`，最后比 `id`；验证同一时刻到期的两个任务按优先级恢复。

验收点：用 3 个任务（一个必然失败两次后成功、一个普通任务、一个高优先级任务）跑完，轨迹必须满足：失败任务的等待间隔是 100、200、400；同一唤醒时刻高优先级任务先打印；最终 `#sched.tasks == 0` 且失败任务的最终状态是 `done`。

## 七、一句话总结

- 协程是独立栈加四种状态，`resume`/`yield` 双向多值传递，第一次 resume 的参数给函数，之后给 `yield` 的返回值。
- 调度器只需三样东西：就绪队列、只增不减的虚拟时钟、带第二关键字的确定性排序。
- 取消和超时都不是打断，而是“不再恢复”；正在跑的协程无法终止，清理代码不会自动执行。
- 超时检查发生在唤醒时，实际取消时间晚于截止时间；要精确就得在每次 `yield` 后自查或单独扫描。
- 协程是单线程协作式，适合把多步异步流程写成线性代码，不适合并行计算，也不能有不让出的长循环。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/lua)
- 🧭 章节导航：[← 上一篇：08 · 元表实战：只读表、默认值与 __index 链](/blog/posts/lua-roadmap-08-metatable-patterns/) ｜ [路线目录](/blog/lua-roadmap/) ｜ [下一篇：10 · GC 与弱表：把内存管起来 →](/blog/posts/lua-roadmap-10-gc-and-weak-tables/)
