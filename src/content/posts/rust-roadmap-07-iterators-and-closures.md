---
title: "07 · 迭代器与闭包：把循环写成可组合的管道"
published: 2026-12-11T12:30:00+08:00
description: "凌晨两点，一个跑了半年的日志聚合任务被 OOMKilled，退出码 137。它每天读一遍 Nginx 访问日志，按 path 汇总请求数与总耗时；代码一行没改，只是那天的日志从 8 万行长到 210 万行。定位到中间一行：先把每行…"
tags: ["Rust", "实战", "学习路线"]
category: "Rust学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[Rust 系统编程实战](/blog/rust-roadmap/) · 阶段 3（实战）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/rust)。

## 一、先看一个会出事的场景

凌晨两点，一个跑了半年的日志聚合任务被 OOMKilled，退出码 137。它每天读一遍 Nginx 访问日志，按 path 汇总请求数与总耗时；代码一行没改，只是那天的日志从 8 万行长到 210 万行。定位到中间一行：先把每行解析成 Entry 收进 Vec，再 filter，再 sort。每个 Entry 里的 path 是一份独立分配的 String，210 万行光字符串就吃掉几百 MB，后面两次 collect 各自再复制一遍指针。而业务真正需要的，只是几百个 path 的聚合值。

第二个场景是编译不过。想在遍历时删掉超时记录，写成 `for e in &entries` 里再 `entries.remove(i)`，borrow checker 直接拒绝：`error[E0502]: cannot borrow entries as mutable because it is also borrowed as immutable`。改成先收集下标再删能过，但凭空多一遍遍历和一次分配。

第三个场景不报错、只是贵：`filter` 和 `map` 的顺序写反，先把每行格式化成昂贵的结构，再 filter 掉百分之九十九的行。程序完全正确，CPU 多烧三倍。

还有一类是 panic：`map(|l| parse(l).unwrap())` 遇到一行被截断的日志直接炸掉，前面几分钟的聚合结果全丢。把 map 换成 filter_map 只要改一个词，但前提是你知道迭代器可以这样组合、且知道它为什么不会提前执行。

## 二、原理：它到底怎么运作

迭代器协议只有一个必需方法 `fn next(&mut self) -> Option<Self::Item>`，外加一个关联类型 `type Item`；实现者只要写这两样，其余全是从它们派生出来的默认方法。map、filter、fold 就是这些默认方法，返回的仍然是实现了 Iterator 的结构体：map 返回 Map，filter 返回 Filter，一层套一层。这解释了两件事。

第一，链式调用不产生中间集合，`iter().map(f).filter(g)` 全程没有 Vec；第二，只构造链而不接消费器，一次 next 都不会执行，这就是惰性求值。真正驱动链条的是消费器：collect、sum、count、fold、for_each，以及 for 循环本身。`for x in v` 会被展开成 `let mut it = IntoIterator::into_iter(v);` 加一个 `while let Some(x) = it.next()` 的循环。

所谓零成本抽象，机制是单态化：每个泛型实例被编译成具体代码，map 加闭包最终被内联成一个循环，优化后的机器码与手写 for 几乎相同。代价是编译期代码膨胀；一旦换成 `Box<dyn Iterator>` 或 `dyn Fn`，调用变成间接跳转，成本就真实存在了。

闭包编译后是一个匿名结构体，捕获的变量就是它的字段，它实现哪个 trait 由「怎么用这些字段」决定：只读实现 Fn，需要可变借用实现 FnMut，把捕获的值移动出去（drop、into_iter、按值返回）实现 FnOnce。三者的关系是 Fn 继承 FnMut 继承 FnOnce，所以要求 FnMut 的函数也能接收 Fn 闭包，反过来不行。

`move` 关键字只改变捕获方式，让捕获一律按值发生，它不决定 trait。把一个 String move 进闭包后只读它的长度，闭包照样是 Fn，可以调用任意多次；反过来，闭包就算没写 move，只要把捕获的 String 返回出去，它就是 FnOnce。判断依据永远是「闭包体对捕获值做了什么」，不是关键字。

最后一个机制是 collect 的目标类型决定行为。它的签名是 `fn collect<B: FromIterator<Self::Item>>(self) -> B`，所以必须有人告诉编译器 B 是什么，写 `let v: Vec<_> = ...collect()` 或 `.collect::<Vec<_>>()`。Result 也实现了 FromIterator，于是 map 出 Result 之后 collect 会在第一个 Err 处短路，这比先收集 Vec 再检查优雅得多。

## 三、代码逐行

完整程序在 code 字段里，用 `cargo run --quiet` 直接跑，不依赖任何第三方 crate。下面挑出决定正确性与可读性的几行。

```rust
struct Lines<'a> { rest: &'a str }
```

**第 1 行**：手写迭代器的状态只有一个游标。用 `&'a str` 而不是 String，是因为切分不需要新内存，返回的子串直接指向原始输入；代价是整个迭代器的生命周期被输入绑死。生命周期参数必须写在结构体上，否则编译器不知道这个引用活多久。

```rust
let rest = self.rest;
self.rest = &rest[i + 1..];
Some(rest[..i].trim_end_matches('\r'))
```

**第 2 行**：先把 `&'a str` 拷出来再切片。直接从 `&mut self` 里借字段返回，编译器只能给出与 self 同寿命的引用，函数返回后它就失效了，这是手写迭代器最常见的生命周期报错。

**第 3 行**：先移动游标、再返回切片。顺序反了也不会错，但一旦中间要再读 rest，就容易写出越界。这里返回的是 `&'a str`，从头到尾零分配。

**第 4 行**：CRLF 换行符在 Windows 日志里很常见，不裁掉的话每次解析的最后一个字段都会带一个回车，`parse::<u16>()` 直接失败。

```rust
None => { self.rest = ""; Some(rest) }
```

**第 5 行**：最后一行往往没有换行符。走 Some 分支返回剩余内容时必须把 rest 置空，否则下一次 next 又返回同一行，`.collect()` 直接死循环把内存吃光。这个空串判断是手写迭代器最容易漏的边界。

```rust
let _method = parts.next()?;
let path = parts.next()?.to_string();
let status = parts.next()?.parse::<u16>().ok()?;
```

**第 6 行**：`?` 在 Option 上也能用，作用是把 None 直接变成提前返回。用 `_method` 而不是 `_` 是为了保留字段位置、同时告诉读者这里确实消费了一个字段；漏掉它，后面每个 `next()` 都拿到错误的列。

**第 7 行**：`parse::<u16>().ok()?` 把 Result 转成 Option 再短路：格式错误、缺字段、空行全部走同一条路被丢弃，不需要写三层 match。缺点是无法告诉调用方「第几行坏了什么」，需要错误上下文时就得换成 `collect::<Result<Vec<_>, _>>()`。

```rust
let polls = Cell::new(0usize);
let chain = entries.iter().inspect(|_| polls.set(polls.get() + 1));
println!("构造后 polls = {}", polls.get());
let n = chain.count();
```

**第 8 行**：用 Cell 记录 next 被调用的次数，因为 inspect 的闭包只借用 polls 的不可变引用，普通 `let mut n = 0` 会让后面打印时和闭包的可变借用冲突。这段代码证明了惰性：构造完是 0，调 count 之后才是 6。

```rust
fn slow<'a>(entries: &'a [Entry], min_ms: u64) -> impl Iterator<Item = &'a Entry> + 'a
```

**第 9 行**：返回 `impl Iterator` 而不是 Vec，把「要不要收集、什么时候停」的决定权交给调用方。返回类型里的 `+ 'a` 不能省：迭代器内部持有指向 entries 的引用，编译器必须知道它不会活过入参。

```rust
let mut step = 3;
let r = apply_twice(|x| { step += 1; x + step }, 10);
```

**第 10 行**：闭包要改外部的 step，所以它实现的是 FnMut，只借用 `&mut step`；函数签名必须写 `F: FnMut(i32) -> i32` 才收得下。如果签名写 Fn，这里报错；如果闭包写成 `move`，step 被复制进去，外面读到的还是 3，调试时会以为函数没生效。


## 完整示例代码

```rust
// Cargo.toml
// [package]
// name = "iter-closure"
// version = "0.1.0"
// edition = "2021"
//
// [dependencies]
// # 本节只用标准库，不需要任何第三方 crate
//
// 运行：cargo run --quiet

use std::cell::Cell;

#[derive(Debug)]
struct Entry {
    path: String,
    status: u16,
    ms: u64,
}

/// 手写迭代器：按行切分，全程零分配。
struct Lines<'a> {
    rest: &'a str,
}

impl<'a> Iterator for Lines<'a> {
    type Item = &'a str;

    fn next(&mut self) -> Option<&'a str> {
        let rest = self.rest; // 先拷出 &'a str，返回值才不用借用 self
        if rest.is_empty() {
            return None;
        }
        match rest.find('\n') {
            Some(i) => {
                self.rest = &rest[i + 1..];
                Some(rest[..i].trim_end_matches('\r'))
            }
            None => {
                self.rest = "";
                Some(rest) // 最后一行可能没有换行符
            }
        }
    }
}

/// 解析失败、空行、字段不足都返回 None，由 filter_map 丢弃。
fn parse(line: &str) -> Option<Entry> {
    let mut parts = line.split_whitespace();
    let _method = parts.next()?;
    let path = parts.next()?.to_string();
    let status = parts.next()?.parse::<u16>().ok()?;
    let ms = parts.next()?.parse::<u64>().ok()?;
    Some(Entry { path, status, ms })
}

/// 返回迭代器而不是 Vec：由调用方决定什么时候停。
fn slow<'a>(entries: &'a [Entry], min_ms: u64) -> impl Iterator<Item = &'a Entry> + 'a {
    entries.iter().filter(move |e| e.ms >= min_ms)
}

fn apply_twice<F: FnMut(i32) -> i32>(mut f: F, mut x: i32) -> i32 {
    x = f(x);
    f(x)
}

fn consume<F: FnOnce() -> String>(f: F) -> String {
    f()
}

fn main() {
    const RAW: &str = "GET /api/users 200 12\nGET /api/orders 500 320\nPOST /api/pay 201 45\nPOST /api/pay 502 910\nGET /api/search 200 640\nGET /api/pay 404 58\n";

    let entries: Vec<Entry> = Lines { rest: RAW }.filter_map(parse).collect();
    println!("entries = {}", entries.len()); // entries = 6

    // 只构造、不消费：next 一次都不会被调用
    let polls = Cell::new(0usize);
    let chain = entries.iter().inspect(|_| polls.set(polls.get() + 1));
    println!("构造后 polls = {}", polls.get()); // 构造后 polls = 0
    let n = chain.count();
    println!("count 后 polls = {}, n = {}", polls.get(), n); // polls = 6, n = 6

    let total: u64 = entries.iter().map(|e| e.ms).sum();
    let worst = entries.iter().fold(0u64, |acc, e| acc.max(e.ms));
    println!("total_ms = {}, worst_ms = {}", total, worst); // 1985, 910

    let errors: Vec<&Entry> = entries.iter().filter(|e| e.status >= 400).collect();
    println!("errors = {}", errors.len()); // errors = 3

    let slow_paths: Vec<&str> = slow(&entries, 300).map(|e| e.path.as_str()).collect();
    println!("slow_paths = {:?}", slow_paths); // ["/api/orders", "/api/pay", "/api/search"]

    // collect 到 Result：遇到第一个 Err 立即停止
    let parsed: Result<Vec<u16>, _> = ["200", "404", "x", "500"]
        .iter()
        .map(|s| s.parse::<u16>())
        .collect();
    match parsed {
        Ok(v) => println!("parsed = {:?}", v),
        Err(e) => println!("parsed 提前中断: {:?}", e.kind()), // InvalidDigit
    }

    // FnMut：闭包按可变借用捕获 step，所以能改外部变量
    let mut step = 3;
    let r = apply_twice(
        |x| {
            step += 1;
            x + step
        },
        10,
    );
    println!("apply_twice = {}, step = {}", r, step); // 19, 5

    // FnOnce：move 之后 name 的所有权归闭包，只能调用一次
    let name = String::from("inventory");
    let msg = consume(move || format!("处理 {} 完成", name));
    println!("{}", msg); // 处理 inventory 完成

    // 聚合：用 entry API，而不是 collect 出一个中间 Vec
    let mut buckets = std::collections::BTreeMap::new();
    for e in &entries {
        *buckets.entry(e.path.as_str()).or_insert(0usize) += 1;
    }
    for (path, count) in &buckets {
        println!("  {} -> {}", path, count); // /api/orders -> 1 等四行
    }
}
```

## 四、三个常见误区

### 误区一：为了调试方便，先 collect 成 Vec 再处理

现象：一句 `let rows: Vec<Entry> = lines.filter_map(parse).collect();`，后面再 `rows.iter().filter(...)`。
为什么错：collect 那一刻就把全部数据物化了，内存从 O(路径数) 变成 O(行数)，而后续只做聚合时这次分配纯属浪费；更隐蔽的是短路能力消失，`find`、`any`、`take` 本来可以只读前几行，被 collect 一挡就得先读完全部。
正确做法：适配器直接接到消费器上；确实需要多次遍历或随机访问时才 collect，而且优先收集成需要的结果形状（聚合表、Top N），不要收集原始行。

### 误区二：加了 move 的闭包只能调用一次

现象：看到闭包用了外部变量就顺手加 move，然后在两个地方调用，报 `error[E0382]: use of moved value`，于是得出「move 闭包是 FnOnce」的结论。
为什么错：把捕获方式与调用能力混为一谈。move 只说明按值捕获，能不能多次调用取决于闭包体是否消耗了捕获值。捕获一个 String 只读长度，闭包仍是 Fn；捕获一个 Vec 并把它 into_iter 消费掉，才是 FnOnce。
正确做法：需要多次调用就别在闭包里消耗捕获值，读引用、读长度、clone 出副本都行；确实要消耗就在签名上写清 FnOnce，让调用方知道只能消费一次。

### 误区三：一边遍历一边改集合结构

现象：`for e in &mut items` 里 `items.push(...)` 或 `items.remove(i)`，报 E0499、E0502，或者侥幸跑过但结果少了几条。
为什么错：迭代器内部持有指向集合的借用，push 可能触发重新分配让旧指针失效，remove 会让游标跳过紧随其后的元素；borrow checker 拦的正是这种悬垂与逻辑错位。
正确做法：按条件删用 retain，取走一段用 drain，要删多个就先把 key 收集出来再统一处理；只改元素的值用 `iter_mut` 完全安全，改长度不行。

## 五、边界与代价

链式不是越深越好。五行以上、每层都带副作用的链，断点只能打在某一行，中间值看不见；`inspect` 是专门用来插桩的，但插多了比 for 更难读。可读性的临界点大概是「一眼能看出数据形状」，超过就该拆。

collect 依然分配。聚合场景用 fold 或 `entry` API 能把内存压到 O(路径数)；必须保留全部元素时才 collect。另外 `size_hint` 决定 Vec 的预分配量，手写迭代器给它一个准确的上界是免费的优化，给错只影响性能，不影响安全。

闭包里不能直接用 `?`，因为闭包体不是 try 块；要短路得用 `try_fold`、`try_for_each`，或者干脆写 for 循环。需要带标签的 break、continue、提前 return、多段错误上下文时，for 比任何组合子都清楚。把二十行带状态的 for 硬改成 fold 是负优化：读的人要在脑子里执行一遍闭包。

自定义迭代器还有契约要守：`size_hint` 只是提示，`ExactSizeIterator::len` 给错会让依赖它的适配器行为错误，`TrustedLen` 是 unsafe trait，不要为了「更快」去实现它——那是拿安全换几个纳秒。

反例一：解析带引号内换行的 CSV、需要回溯的表达式求值、要同时维护多个状态机的转换，这些用 split 加 filter_map 拼不出来，写 for 加状态变量才是对的。反例二：热路径里为了省类型标注返回 `Box<dyn Iterator<Item = u8>>`，把内联和向量化全部关掉，性能还不如老实写循环。

## 六、动手任务

先把 code 跑起来（`cargo run --quiet`），确认输出与注释一致。然后新增一个函数：

```rust
fn top_paths(log: &str, n: usize) -> Vec<(String, u64)>
```

要求：用 Lines 与 filter_map(parse) 解析；只用一次遍历完成聚合，中途不得 collect 成 `Vec<Entry>`；结果按总耗时降序，耗时相同按 path 字典序升序。

用 code 里的 RAW 调 `top_paths(RAW, 3)`，期望正好是：

```text
[("/api/pay", 1013), ("/api/search", 640), ("/api/orders", 320)]
```

再验证两个边界：`top_paths(RAW, 10)` 返回 4 条而不是 panic；在 RAW 末尾追加一行没有换行符的记录（例如 `GET /api/ping 200 5`）后，用 `Lines { rest: RAW }.count()` 断言总行数是 7，证明最后一行不会重复产出。若你的实现把空行也算成一条，count 会多一，正好用来检验 filter_map 里的解析失败是否被正确丢弃。

## 七、一句话总结

- 适配器只包装、不计算，不接消费器就一次 next 都不会发生。
- 闭包实现 Fn、FnMut 还是 FnOnce 取决于它怎么用捕获值，move 只决定捕获方式。
- collect 的目标类型决定行为，Result 版本在第一个 Err 处短路。
- 聚合优先 fold 与 entry API，不要用 collect 把全量数据物化。
- 需要提前退出、复杂状态或多段错误信息时，for 比链式更清楚。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/rust)
- 🧭 章节导航：[← 上一篇：06 · 并发与工程：Send/Sync 与 cargo 工作区](/blog/posts/rust-roadmap-06-concurrency-and-workspace/) ｜ [路线目录](/blog/rust-roadmap/) ｜ [下一篇：08 · 异步 Rust 与 Tokio：状态机、唤醒与取消 →](/blog/posts/rust-roadmap-08-async-rust-and-tokio/)
