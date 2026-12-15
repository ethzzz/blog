---
title: "03 · 结构体、枚举与模式匹配"
published: 2026-12-11T10:30:00+08:00
description: "用字符串表示状态，是业务代码里最常见、也最贵的建模错误："
tags: ["Rust", "入门", "学习路线"]
category: "Rust学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[Rust 系统编程实战](/blog/rust-roadmap/) · 阶段 1（入门）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/rust)。

## 一、先看一个会出事的场景

用字符串表示状态，是业务代码里最常见、也最贵的建模错误：

```rust
struct Order {
    id: u32,
    status: String,
}

fn is_paid(order: &Order) -> bool {
    order.status == "payed"
}
```

调用方写的是 `"paid"`，函数永远返回 `false`。编译器不会报错，因为两边都是合法的 `String` 比较；测试如果刚好用了 `"payed"`，还会全部通过。线上表现是「支付成功了但订单一直显示未支付」，查日志只能看到两个看起来一样的单词。

第二个问题更严重：任何字符串都能被塞进这个字段。

```rust
let order = Order { id: 1, status: String::from("refunded") };
```

即使业务上只有 `pending`、`paid`、`shipped`、`cancelled` 四种状态，`"refunded"`、`"PAID"`、`" paid"` 也都能构造出来。于是每个处理函数都要写一堆 `if status == ...`，还要处理「不认识的字符串」；漏掉一种组合，就变成运行时的静默错误。

第三个问题是 `match` 里的通配分支：

```rust
match state {
    State::Idle => println!("idle"),
    _ => {}          // 以后新增的状态都被这里吞掉
}
```

加一个 `Loading` 变体，这段代码照样编译，行为却悄悄变成「什么都不做」。反过来，如果去掉 `_`、逐个列出变体，漏掉的状态会让编译器报：

```text
error[E0004]: non-exhaustive patterns: `&State::Failed` not covered
help: ensure that all possible cases are being handled by adding a match arm ...
```

这不是刁难：它把漏掉的状态逐个指出来，并让每个需要更新的 `match` 都编译失败，等于给了你一份待办清单。

第四个问题是 `if let` 的静默丢弃：

```rust
if let State::Ready { rows } = job.state {
    println!("{rows}");
}
```

`Loading`、`Failed` 都被忽略，函数继续往下走；如果这是个「取结果」的函数，调用方拿到的是「什么都没发生」，而不是一个错误。`if let` 适合「只关心一种情况，其余确实可以忽略」，不适合「必须处理成功与失败两条路」。

## 二、原理：它到底怎么运作

结构体有三种形式。具名结构体 `struct Job { id: u32, state: State }` 字段有名字，适合表达业务对象；元组结构体 `struct Meters(f64)` 给类型起一个新名字，让「米」和「秒」在类型层面不能互相赋值；单元结构体 `struct Marker;` 不占空间，只作为类型标记或 trait 实现的载体。Rust 默认使用 `repr(Rust)` 布局，编译器可以重排字段以节省空间，所以不要假设字段顺序；要和 C 交互或按固定字节布局序列化时，必须加 `#[repr(C)]`。

枚举是「带标签的联合体」（tagged union）。每个变体可以携带不同类型、不同数量的数据：`Idle` 不带数据，`Loading { progress: u8 }` 带一个字节，`Failed(String)` 带一个堆字符串。内存布局可以理解为「一个判别标签 + 能容纳最大变体的载荷」，实际大小由编译器按对齐规则计算。`Option<&T>` 是一个特殊优化：引用不能为 null，编译器把 null 当作 `None`，所以它与 `&T` 同宽，这叫 niche 优化；`Option<Box<T>>`、`Option<fn()>` 也享受这个优化。`Option<u32>` 没有可用的 niche，通常要额外的标签，64 位平台上占 8 字节。这就是为什么「用 `Option` 包装一下」不总是零成本，也解释了为什么把大结构体塞进 `Option` 会让所有值一起变大。

`match` 从上到下匹配，命中一个分支就停止，不会像 C 的 `switch` 那样 fallthrough。它要求穷尽：所有变体都要被覆盖，或者用 `_` 显式兜底。绑定默认按值进行，但如果被匹配的值是引用（例如 `match &self.state`），绑定会自动变成引用，这叫 match ergonomics；`ref` 关键字在 2021 edition 里基本不需要了。守卫 `if n > 1` 只是额外条件，不参与穷尽性判断，所以带守卫的分支后面还得有一个能覆盖同一变体的分支。

`if let`、`while let`、`let else` 都是单分支模式匹配的语法糖。`if let PAT = EXPR { ... }` 在匹配时执行块，不匹配时什么也不做；`while let` 在匹配时持续循环；`let else` 要求 `else` 块发散（`return`、`break`、`continue`、`panic!` 或 `std::process::exit`），这样成功分支之后的代码才能确定绑定一定存在。

用类型建模状态的核心是「让非法状态无法构造」。字符串状态允许无限多种值，枚举只允许你列出的变体，而且每个变体可以强制携带它需要的数据：`Loading` 一定有 `progress`，`Ready` 一定有 `rows`。编译器因此能在新增状态时检查所有 `match`，而不是等到线上才发现某个分支没写。

## 三、代码逐行

完整代码在下方「完整示例代码」一节，这里挑关键行说明。

- `enum State { Idle, Loading { progress: u8 }, Ready { rows: usize }, Failed(String) }`：四个变体携带不同数据。`Failed(String)` 保存错误信息，`Loading` 的 `progress` 只在这个状态存在。若改成 `struct` 加一个 `String status`，就无法保证「Loading 时一定有 progress」。
- `fn tick(&mut self, p: u8) { if let State::Loading { progress } = &mut self.state { ... } }`：`&mut self.state` 让 `progress` 绑定为 `&mut u8`，`*progress` 解引用后写回；`p.min(100)` 把输入夹到 0 到 100；`(*progress).max(...)` 保证进度不回退。状态不是 `Loading` 时 `if let` 什么都不做，这里「忽略」是正确的语义，因为只有加载中才有进度。
- `fn describe(&self) -> String { match &self.state { ... } }`：匹配 `&self.state`，绑定出来的 `msg` 是 `&String`、`progress` 是 `&u8`，不会移出借用的字段。如果写成 `match self.state`，编译器会报 E0507，因为 `self` 只是共享借用，不能把字段移出去。
- `State::Failed(msg) => format!("#{} failed: {msg}", self.id)`：每个变体都有显式分支。以后给 `State` 加 `Refunded`，这里立刻 E0004，逼你决定退款怎么显示，而不是悄悄落入 `_`。
- `let n: u16 = s.parse().map_err(|_| format!("not a port: {s}"))?;`：`parse::<u16>()` 返回 `Result<u16, ParseIntError>`，`map_err` 把底层错误换成可读信息，`?` 在 `Err` 时提前返回。`u16` 的上限是 65535，负数、字母、超大数字都会在 `parse` 阶段失败，所以后面的判断只需要处理业务上的 0。
- `let Some(v) = maybe else { println!("let else: no value"); return; };`：`else` 里必须离开函数，因此后面的 `v` 一定存在。若把 `return` 去掉，编译器会报 `let-else` 的 else 分支必须发散；若用 `if let` 代替，`v` 就只在块内可见，后面的代码拿不到。
- `let dev = Config { port: 8080, ..base };`：结构体更新语法把 `base` 剩余的字段移进 `dev`。`base.host` 是 `String`，被移动；之后读 `base.host` 会报 E0382（部分移动），但读 `base.port`（`u16`，`Copy`）仍然合法。这个细节常在生产代码里以「更新配置后原配置不能再用」的形式出现。
- `std::mem::size_of::<Marker>()` 返回 0：单元结构体没有字段，不占空间。`Meters(1.5)` 用 `.0` 访问元组字段；两个值类型不同，不能把 `f64` 直接当 `Meters` 用，这就是新类型模式的价值。


## 完整示例代码

```rust
// rust-03.rs —— 结构体、枚举与模式匹配
// 运行：rustc --edition 2021 rust-03.rs -o rust-03 && ./rust-03

#[derive(Debug, Clone, PartialEq)]
enum State {
    Idle,
    Loading { progress: u8 },
    Ready { rows: usize },
    Failed(String),
}

#[derive(Debug)]
struct Job {
    id: u32,
    state: State,
}

impl Job {
    fn new(id: u32) -> Self {
        Self { id, state: State::Idle }
    }

    fn start(&mut self) {
        self.state = State::Loading { progress: 0 };
    }

    fn tick(&mut self, p: u8) {
        if let State::Loading { progress } = &mut self.state {
            *progress = (*progress).max(p.min(100));
        }
    }

    fn finish(&mut self, rows: usize) {
        self.state = State::Ready { rows };
    }

    fn describe(&self) -> String {
        match &self.state {
            State::Idle => format!("#{} idle", self.id),
            State::Loading { progress } => format!("#{} loading {progress}%", self.id),
            State::Ready { rows } => format!("#{} ready {rows} rows", self.id),
            State::Failed(msg) => format!("#{} failed: {msg}", self.id),
        }
    }
}

struct Meters(f64);
struct Marker;

#[derive(Debug)]
struct Config {
    host: String,
    port: u16,
}

fn parse_port(s: &str) -> Result<u16, String> {
    let n: u16 = s.parse().map_err(|_| format!("not a port: {s}"))?;
    if n == 0 {
        return Err(String::from("port 0 is reserved"));
    }
    Ok(n)
}

fn main() {
    let mut job = Job::new(7);
    println!("{}", job.describe());       // #7 idle
    job.start();
    job.tick(40);
    job.tick(20);                         // 不会让进度回退
    println!("{}", job.describe());       // #7 loading 40%
    job.finish(12);
    println!("{}", job.describe());       // #7 ready 12 rows

    let mut broken = Job::new(8);
    broken.state = State::Failed(String::from("disk full"));
    println!("{}", broken.describe());     // #8 failed: disk full

    for raw in ["8080", "0", "abc"] {
        match parse_port(raw) {
            Ok(p) => println!("{raw} -> {p}"),
            Err(e) => println!("{raw} -> err: {e}"),
        }
    }
    // 8080 -> 8080
    // 0 -> err: port 0 is reserved
    // abc -> err: not a port: abc

    if let Some(text) = Some("hello") {
        println!("if let: {text}");        // if let: hello
    }

    let maybe: Option<u8> = None;
    let Some(v) = maybe else {
        println!("let else: no value");    // 走这一支并离开 main
        return;
    };
    println!("{v}");

    let base = Config { host: String::from("localhost"), port: 80 };
    let dev = Config { port: 8080, ..base };
    println!("{}:{} -> {dev:?}", dev.host, dev.port);
    // localhost:8080 -> Config { host: "localhost", port: 8080 }
    // println!("{}", base.host);          // E0382：base.host 已被部分移动

    let m = Meters(1.5);
    println!("{} {}", m.0, std::mem::size_of::<Marker>()); // 1.5 0
}
```

## 四、三个常见误区

### 误区一：`_ =>` 兜底让 `match` 更健壮

现象：每个 `match` 最后都加 `_ => {}`，觉得这样以后加变体也不会编译失败，比较「稳」。

为什么错：`_` 主动放弃了穷尽性检查。新增变体时编译器不再提醒，代码会静默走进兜底分支；如果兜底是空操作，线上表现就是「新状态没有任何处理」。这不是健壮，是把编译期错误推迟成运行时 bug。

正确做法：自己的状态枚举列出全部变体，让新增变体变成编译错误；只有匹配外部输入（字符串、数字、协议字段）且确实只关心部分取值时，才用 `_`。公开库的枚举可以加 `#[non_exhaustive]`，要求下游保留兜底分支，同时给自己留加变体的空间。

### 误区二：`if let` 和 `match` 等价

现象：用 `if let Ok(v) = result` 处理 `Result`，`Err` 被静默丢弃；或者以为 `if let` 加上 `else` 就覆盖了所有情况。

为什么错：`if let` 只匹配一个模式，其余分支既不执行也不报错；它没有「必须处理所有情况」的约束。对于 `Result`、`Option` 这种必须区分成功与失败的类型，静默丢弃错误往往是最贵的 bug。

正确做法：需要两条路都处理时用 `match`；不匹配就必须离开当前函数时用 `let else`；循环消费时用 `while let`；只有「其余情况确实可以忽略」时才用 `if let`，并在注释里写清为什么可以忽略。

### 误区三：枚举只能表示无数据的常量

现象：把状态和数据分开存：`status: Status` 加 `progress: u8` 加 `rows: usize`，靠注释和约定保证「只有 Loading 时 progress 才有意义」。

为什么错：Rust 枚举的每个变体都可以携带不同的数据。分开存会让非法组合可以被构造（`Idle` 却带着 `progress = 50`），每个使用点都要重复判断「这个字段现在有没有意义」，而且编译器无法帮你检查。

正确做法：把数据放进变体：`Loading { progress }`、`Ready { rows }`、`Failed(msg)`。取值时用 `match` 一次性把状态和数据一起拿出来，非法组合在类型层面就构造不出来。

## 五、边界与代价

- 枚举的大小由最大变体决定。如果一个变体装 `[u8; 4096]`，那么所有 `State` 值都至少 4KB，哪怕大多数时候是 `Idle`；把大载荷放进 `Box`（`State::Big(Box<Payload>)`）能让枚举变小，代价是一次堆分配和一次间接访问。这是「用空间换分支」的典型取舍。
- 穷尽性是把双刃剑。内部代码新增变体导致所有 `match` 编译失败，这是好事，强制你更新；但公开库的枚举加变体对下游是 breaking change，语义上等同于改 API。需要演进时用 `#[non_exhaustive]`，或者新增一个独立类型而不是改老枚举。
- 默认布局不保证字段顺序，序列化、FFI、共享内存不能假设布局。需要稳定布局时用 `#[repr(C)]`，跨语言还要考虑对齐、字节序和填充；即便如此，也不要把 Rust 枚举直接按字节传给 C，应该用明确的整数编码。
- 反例：热路径里的 `describe()` 每次 `format!` 分配一个 `String`。如果它每秒被调用几十万次，分配和释放会成为瓶颈；应该实现 `Display` 直接写入 formatter，或者返回 `&'static str`，把分配留给真正需要拥有字符串的地方。
- 反例：为了「灵活」用 `HashMap<String, String>` 存订单状态和字段。编译器完全失去检查能力，拼错的 key 只在运行时返回 `None`，类型也全是字符串；这种「灵活」换来的是每个使用点的 unwrap 和线上事故。

## 六、动手任务

把 `struct Order { id: u32, status: String }` 改写成枚举驱动：

```rust
enum Status {
    Pending,
    Paid { at: u64 },
    Shipped { tracking: String },
    Cancelled { reason: String },
}
```

要求：

1. 实现 `fn next(&mut self) -> Result<(), String>`：`Pending` 转到 `Paid { at }`，`Paid` 转到 `Shipped { tracking }`，其余状态返回 `Err(format!("no next state from {}", self.label()))`。
2. 用 `let else` 从 `Option<Order>` 取出订单；`None` 时打印 `no order` 并返回。
3. 实现 `fn label(&self) -> &'static str`，用 `match` 覆盖全部变体，不许出现 `_`。
4. 在 `main` 里依次调用 `next` 两次并打印 `label`，第三次调用打印错误；再用 `let else` 处理 `None`。预期输出：

```text
pending
paid
shipped
err: no next state from shipped
no order
```

验证方式：`rustc --edition 2021 task.rs -o task && ./task`。然后给 `Status` 加一个 `Refunded` 变体，确认 `label` 报 E0004；再决定退款状态该显示什么、`next` 该怎么处理它。

## 七、一句话总结

- 结构体组合数据，元组结构体和单元结构体分别用来区分语义和做零大小标记。
- 枚举是带标签的联合体，每个变体可携带不同数据，整体大小由最大变体决定。
- `match` 强制穷尽，`_` 会放弃这份保护；自己的状态机不要用 `_` 兜底。
- `if let` 只处理一种情况，`let else` 处理「不匹配就必须退出」，`while let` 用于循环消费。
- 用类型建模状态，让非法状态在编译期就无法构造，而不是靠字符串约定和运行时判断。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/rust)
- 🧭 章节导航：[← 上一篇：02 · 借用与生命周期](/blog/posts/rust-roadmap-02-borrowing-and-lifetimes/) ｜ [路线目录](/blog/rust-roadmap/) ｜ [下一篇：04 · trait 与泛型约束：Rust 的抽象方式 →](/blog/posts/rust-roadmap-04-traits-and-generics/)
