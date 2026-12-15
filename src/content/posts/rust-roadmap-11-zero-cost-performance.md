---
title: "11 · 性能与零成本抽象"
published: 2026-12-11T14:30:00+08:00
description: "一个处理日志的函数，重构前是手写循环，重构后换成迭代器链。功能一致、代码更短、review 全票通过，压测的 P99 却从 12ms 涨到 48ms。"
tags: ["Rust", "精通", "学习路线"]
category: "Rust学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[Rust 系统编程实战](/blog/rust-roadmap/) · 阶段 4（精通）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/rust)。

## 一、先看一个会出事的场景

一个处理日志的函数，重构前是手写循环，重构后换成迭代器链。功能一致、代码更短、review 全票通过，压测的 P99 却从 12ms 涨到 48ms。

```rust
// 重构前：lines 是 &[String]
let mut out = Vec::new();
for line in lines {
    if line.starts_with("ERR") {
        out.push(line.to_ascii_uppercase());
    }
}

// 重构后
let out: Vec<String> = lines.iter()
    .filter(|l| l.starts_with("ERR"))
    .map(|l| l.to_ascii_uppercase())
    .collect();
```

看起来只是换了写法，实际同时改了三件事：`lines` 的签名从 `&[String]` 变成了 `Vec<String>`，每次调用整段 clone；`filter` 让 `size_hint` 失去精确上界，`collect` 没法一次分配，`Vec` 从零容量开始按翻倍扩容；`to_ascii_uppercase` 每次都要新分配一个 `String`，这一条重构前后都有，只是被前两条放大了。

第二个现象：有人为了性能把热路径上的函数全部标上 `#[inline(always)]`，二进制从 8MB 涨到 26MB，P99 反而变差。指令缓存被撑爆，每个调用点都展开了一份副本。

第三个现象更常见：同一个函数在 `cargo run`（debug）下比手写循环慢三十倍，于是「迭代器性能不行」的结论被写进了技术方案。实际上 debug 构建不内联，迭代器那一串 `next()` 是真的函数调用；`--release` 下它们会消失得干干净净。

三件事指向同一个结论：Rust 的性能来自编译器的几个具体变换——单态化、内联、LLVM 的循环与别名优化——它们有明确的生效条件，也有明确的代价。不理解条件，就会把「零成本抽象」当成「自动更快」。

## 二、原理：它到底怎么运作

零成本抽象的定义是：抽象的运行时开销不应该超过手写等价代码。它不是「没有成本」，而是「成本已经被编译期付掉了」。

单态化（monomorphization）：泛型函数在编译期按每个具体类型参数各生成一份机器码。`fn max<T: Ord>(a: T, b: T)` 被 `i32` 和 `&str` 各调用一次，就产生两个函数。这就是泛型没有运行时开销的原因——它根本没有「运行时类型」。代价是代码量按实例数线性增长：编译时间变长、二进制变大、指令缓存压力变大。`Vec<T>` 装十种类型就是十份代码，`serde` 为每个派生类型生成的实现同理。

动态分发是另一头：`&dyn Trait` 只有一份代码，调用时通过虚表间接跳转。代价是每次调用一次间接跳转（通常无法内联，从而挡住后面的所有优化），外加一个胖指针——数据指针加虚表指针，16 字节。选哪个不是风格问题，是「类型数量 × 调用次数」的算术：类型多、单次调用用 `dyn`；类型少、调用密用泛型。

内联：`#[inline]` 是给 LLVM 的建议，不是命令。跨 crate 调用时它才真正必要——默认情况下非泛型函数在别的 crate 里只有签名，看不到函数体，也就无法内联；标了 `#[inline]` 会把函数体放进 crate 元数据，下游才展开得动。`#[inline(always)]` 是强建议，会覆盖 LLVM 的成本模型；用错地方的典型后果是指令缓存失效和编译变慢。几行、无循环的小函数标 `#[inline]` 合理；大函数、递归函数、被上百个调用点调用的函数标 `always` 基本是负收益。

分配：`Vec::new()` 之后连续 `push` 的扩容策略是「至少翻倍」，推入 n 个元素大约有 log2(n) 次重新分配加拷贝。知道最终大小就用 `Vec::with_capacity(n)`；不知道时可以依赖 `size_hint`，`collect` 能从 `ExactSizeIterator` 直接拿到容量。`filter`、`flat_map` 会破坏上界的精确性，只能退回保守估计。字符串拼接同理，固定几段就用 `String::with_capacity` 一次到位。

还有一层常被忽略的前提：别名信息。Rust 的 `&mut T` 在中间表示里会被标成 noalias，LLVM 因此可以假设这块内存在借用期间没有别的指针访问，从而把循环里重复的读取提到循环外——向量化几乎全靠这一点。反过来，一段代码里出现裸指针、`UnsafeCell` 或者 `Cell`，这个假设立刻不成立，向量化随之退化。很多「同样的算法，换个容器慢一倍」的现象，根源不是容器本身慢，而是编译器拿不到别名信息，只能保守地一次次重新读内存。

测量：人的直觉在性能上基本不可用。Rust 生态的标准做法是 `criterion`——预热、多次采样、给出置信区间，能识别出百分之二级别的差异；再配合 `perf` 或 `cargo flamegraph` 找热点。手写计时时，`std::hint::black_box` 用来阻止优化器把被测代码整个删掉，这是自制 benchmark 最常见的翻车点：结果没人用，循环被判定无副作用，测出来是 0ns。

## 三、代码逐行

下面用标准库写一个能跑的最小测量装置，`cargo run --release` 执行。它替代不了 criterion，但足以说明「差异是怎么量出来的」。

```rust
trait Area {
    fn area(&self) -> f64;
}

fn total_static<T: Area>(items: &[T]) -> f64 {
    items.iter().map(|x| x.area()).sum()
}

fn total_dynamic(items: &[Box<dyn Area>]) -> f64 {
    items.iter().map(|x| x.area()).sum()
}

fn join_reserved(parts: &[&str]) -> String {
    let total: usize = parts.iter().map(|p| p.len()).sum();
    let mut out = String::with_capacity(total);
    for p in parts {
        out.push_str(p);
    }
    out
}

fn bench<F: FnMut() -> u64>(label: &str, n: u64, mut f: F) -> u64 {
    let start = Instant::now();
    let mut acc = 0u64;
    for _ in 0..n {
        acc ^= black_box(f());
    }
    let per = start.elapsed().as_nanos() as u64 / n;
    println!("{label:<20} {per:>8} ns/次   (acc={acc})");
    per
}
```

逐行说明：

`trait Area` 里的 `area(&self) -> f64` 没有泛型参数、也不返回 `Self`，所以对象安全，才轮得到 `dyn Area` 使用。**这是静态分发与动态分发能放在一起对比的前提。**

`fn total_static<T: Area>(items: &[T]) -> f64`：单态化入口。`Rect` 生成一份、`Circle` 生成一份，编译器看得见 `area` 的实现体，可以把它内联进循环。

`fn total_dynamic(items: &[Box<dyn Area>]) -> f64`：只有一份代码。`x.area()` 每次都先取 vtable 再间接调用，内联基本被挡住，后续的向量化也随之失败。

`let total: usize = parts.iter().map(|p| p.len()).sum();`：先算总长，`with_capacity` 才有依据。去掉这行只能保守估计，估小了照样扩容，估大了浪费内存。

`String::with_capacity(total)`：一次分配，之后 64 次 `push_str` 全部落在已有容量里。换成 `String::new()`，64 段「chunk-」共约 384 字节，从 8 起按翻倍走要扩容五六次，每次都重新分配加拷贝。

`black_box(f())`：把结果「假装被外部使用」，阻止 LLVM 判定整段计算无副作用而删除。去掉它，几组测量都可能变成 0ns，看起来快到不可思议。

`start.elapsed().as_nanos() as u64 / n`：计时范围包住整个循环、再除以次数，而不是每次迭代各取一次时间——否则 `Instant::now()` 自身的开销就盖过被测代码。单次读数噪声大，所以要跑上千次取平均。


## 完整示例代码

```rust
// src/main.rs —— cargo run --release（Rust 2021，仅标准库）
// 说明：这里的计时只演示「怎么量」，真实基准请用 criterion。
use std::hint::black_box;
use std::time::Instant;

trait Area {
    fn area(&self) -> f64;
}

#[derive(Clone, Copy)]
struct Rect {
    w: f64,
    h: f64,
}

impl Area for Rect {
    fn area(&self) -> f64 {
        self.w * self.h
    }
}

#[derive(Clone, Copy)]
struct Circle {
    r: f64,
}

impl Area for Circle {
    fn area(&self) -> f64 {
        std::f64::consts::PI * self.r * self.r
    }
}

// 静态分发：每个具体类型各生成一份 total_static
fn total_static<T: Area>(items: &[T]) -> f64 {
    items.iter().map(|x| x.area()).sum()
}

// 动态分发：只生成一份，每次 area() 走一次 vtable
fn total_dynamic(items: &[Box<dyn Area>]) -> f64 {
    items.iter().map(|x| x.area()).sum()
}

// 一次分配：先算出总长度再开缓冲区
fn join_reserved(parts: &[&str]) -> String {
    let total: usize = parts.iter().map(|p| p.len()).sum();
    let mut out = String::with_capacity(total);
    for p in parts {
        out.push_str(p);
    }
    out
}

// 反复扩容：容量按翻倍增长，中间有多次重新分配 + 拷贝
fn join_grow(parts: &[&str]) -> String {
    let mut out = String::new();
    for p in parts {
        out.push_str(p);
    }
    out
}

// 跑 n 次取平均；black_box 阻止优化器把整个计算删掉
fn bench<F: FnMut() -> u64>(label: &str, n: u64, mut f: F) -> u64 {
    let start = Instant::now();
    let mut acc = 0u64;
    for _ in 0..n {
        acc ^= black_box(f());
    }
    let per = start.elapsed().as_nanos() as u64 / n;
    println!("{label:<20} {per:>8} ns/次   (acc={acc})");
    per
}

fn main() {
    let data: Vec<u64> = (1..=1000).collect();

    // 1. 迭代器链 vs 手写下标循环：release 下两者应该接近
    bench("iter.sum()", 1000, || data.iter().map(|&x| x * 2).sum::<u64>());
    bench("while + index", 1000, || {
        let mut s = 0u64;
        let mut i = 0;
        while i < data.len() {
            s += data[i] * 2;
            i += 1;
        }
        s
    });

    // 2. 容量预分配：结果相同，分配次数不同
    let parts: Vec<&str> = std::iter::repeat("chunk-").take(64).collect();
    bench("join_grow", 10_000, || join_grow(&parts).len() as u64);
    bench("join_reserved", 10_000, || join_reserved(&parts).len() as u64);

    // 3. 静态分发 vs 动态分发
    let rects = vec![Rect { w: 2.0, h: 3.0 }; 1000];
    bench("total_static", 10_000, || total_static(&rects) as u64);

    let mixed: Vec<Box<dyn Area>> = (0..1000)
        .map(|i| -> Box<dyn Area> {
            if i % 2 == 0 {
                Box::new(Rect { w: 2.0, h: 3.0 })
            } else {
                Box::new(Circle { r: 1.0 })
            }
        })
        .collect();
    bench("total_dynamic", 10_000, || total_dynamic(&mixed) as u64);

    // 4. 分配本身不便宜：clone 一整条 String
    let s = "x".repeat(4096);
    bench("clone 4KiB String", 100_000, || s.clone().len() as u64);
}
```

## 四、三个常见误区

### 误区一：`#[inline(always)]` 是性能开关

现象：把一个模块的函数全标 `always`，期待整体变快。

为什么错：内联的收益是省掉调用开销、让常量传播和循环优化跨过函数边界；代价是代码体积和编译时间。函数体大、调用点多时，收益被指令缓存缺失抵消，实测经常是负的。

正确做法：先什么都不标，看 `perf` 里有没有真实的调用开销；只有跨 crate 的小函数才值得 `#[inline]`，`always` 留给确定在热路径上的极短函数。

### 误区二：迭代器比 for 循环慢

现象：debug 下测出三十倍差距，于是改回手写循环。

为什么错：debug 构建不内联、不做跨函数优化，适配器链在 debug 下真的是层层函数调用；release 下它和手写循环通常生成同一份机器码，差别在百分之一以内。

正确做法：结论只能从 `--release` 的测量里来，并且要用能给出区间的工具，不要拿一次 `Instant::now()` 的读数下判断。

### 误区三：`clone()` 只是多一次内存拷贝

现象：为了绕开借用检查，在循环里 `item.clone()`，理由是「String 也就几十字节」。

为什么错：一次 clone 是「分配 + 拷贝 + 稍后 drop」，分配要走分配器、可能触发系统调用，drop 还要再碰一次内存。在每秒百万次的路径上，一次 clone 就是百万次分配，比拷贝本身的字节数贵一到两个数量级。

正确做法：先问能不能借——参数改成 `&str`，返回值改成 `Cow<str>`，用 `iter()` 而不是 `into_iter()`。确实需要所有权时再 clone，并且把 clone 挪到循环外。

## 五、边界与代价

第一，微基准不等于生产。缓存命中率、分支预测、输入分布、并发争用，任何一项都能让微基准的结论反转。真要做决策，用生产流量采样回放，或者至少用真实分布的数据。

第二，优化的可读性成本要明码标价。手写 SIMD、`get_unchecked`、预分配加 `set_len`，每一样都在拿可维护性换纳秒。收益不到一成时，这笔交易通常不该做。

第三，单态化会爆炸。一个泛型函数被五十个类型实例化，编译时间和二进制都涨五十份。常见缓解是「泛型外壳 + 非泛型内核」：外层泛型只做类型转换，真正的逻辑放在一个非泛型函数里，由它承担代码量。

第四，编译时间也是成本，而且是最容易被忽略的那一项。单态化、`always` 内联、层层嵌套的泛型，能把一次 `cargo build` 从四十秒拖到六分钟；十个人的团队每天都要把这份开销付一遍，一年下来比几次纳秒级优化值钱得多。判断标准可以很粗暴：如果一次优化让编译时间翻倍、运行时收益却不到百分之五，先不做。

反例场景：一个每天只被调用三次的命令行工具，某个函数耗时 200ns。改成 unsafe 指针算术能省 80ns，一天省下 240ns——而这段代码此后每次改动都要重新论证安全性。这里的正确做法是什么都不做。

## 六、动手任务

下面这个函数有两个可测的瓶颈：

```rust
pub fn build_report(rows: &[String]) -> String {
    let mut out = String::new();
    for r in rows {
        if r.starts_with('#') { continue; }
        out.push_str(&r.to_uppercase());
        out.push('\n');
    }
    out
}
```

任务：

1. 用 `black_box` 加计时（或 criterion）测出 1 万行的基线，记下 ns 数。
2. 只改容量：先算出输出总长，用 `String::with_capacity` 一次分配，再测，记录提升百分比。
3. 再改一次：把 `r.to_uppercase()`（每次分配一个新 `String`）换成直接 `push_str(r)` 之后再统一 `make_ascii_uppercase`，再测。
4. 写一段结论：两次改动各贡献多少，哪一次值得保留、哪一次在真实数据上可能不成立。

注意第 3 步藏着一个陷阱：`to_uppercase` 是 Unicode 感知的，`make_ascii_uppercase` 只处理 ASCII。输入里一旦出现非 ASCII 字符，这就不是优化而是行为变更——先确认数据分布，再决定能不能换。

验收：三次测量用同一个输入、同一台机器、同一个 `--release`；三次读数写在同一个注释块里，并且能解释「为什么第二次提升比第一次大或小」。

## 七、一句话总结

- 零成本抽象的意思是「成本在编译期付掉了」，不是「写了就快」。
- 单态化把泛型变成具体代码，代价是二进制与编译时间；`dyn` 反过来，用一次间接跳转换一份代码。
- `#[inline]` 主要解决跨 crate 的可见性，`#[inline(always)]` 是覆盖编译器判断的强手段，滥用会伤指令缓存。
- 分配是可测的最大单项开销之一，`with_capacity` 与借用往往比任何微优化都有效。
- 结论只能来自 release 下的可重复测量，debug 数据只配用来调试。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/rust)
- 🧭 章节导航：[← 上一篇：10 · unsafe 与 FFI 边界](/blog/posts/rust-roadmap-10-unsafe-and-ffi/) ｜ [路线目录](/blog/rust-roadmap/) ｜ [下一篇：12 · 工程化：workspace、测试与发布 →](/blog/posts/rust-roadmap-12-engineering-and-release/)
