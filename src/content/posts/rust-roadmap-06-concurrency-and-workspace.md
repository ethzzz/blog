---
title: "06 · 并发与工程：Send/Sync 与 cargo 工作区"
published: 2026-12-11T12:00:00+08:00
description: "一个日志统计服务，起 8 个线程分片统计关键词。第一版这样写：let mut counts = HashMap::new();，然后在循环里 thread::spawn(|| { for w in chunk { *counts.…"
tags: ["Rust", "进阶", "学习路线"]
category: "Rust学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[Rust 系统编程实战](/blog/rust-roadmap/) · 阶段 2（进阶）· 预计 50 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/rust)。

## 一、先看一个会出事的场景

一个日志统计服务，起 8 个线程分片统计关键词。第一版这样写：`let mut counts = HashMap::new();`，然后在循环里 `thread::spawn(|| { for w in chunk { *counts.entry(w).or_insert(0) += 1; } })`。两个错误一起来：闭包借用了 `counts` 和 `chunk`，而 `spawn` 要求 `'static`，报 `closure may outlive the current function, but it borrows counts`；给闭包加 `move` 只是把 `HashMap` 整体移进第一个线程，后面无法再用；想共享要换 `Arc`，而 `Arc<HashMap>` 仍不能并发写，因为 `HashMap` 不是 `Sync`。

第二版改成 `Arc<Mutex<HashMap>>`，能编译了，但线上偶发卡死。锁的作用域写成了 `if let Some(v) = map.lock().unwrap().get("error") { ... map.lock().unwrap().insert(...) }`：第一把锁的 guard 在 `if let` 的临时值里，活到整个 `if let` 块结束；块内第二次 `lock()` 在同一线程上等自己释放，永久阻塞。std 的 `Mutex` 不可重入，也没有超时。

第三版换成 `Rc<RefCell<HashMap>>`（因为「Arc 太啰嗦」），编译立刻报 `Rc<RefCell<...>> cannot be sent between threads safely`，并提示 `Rc` 没有实现 `Send`。

第四个坑来自工程层：仓库拆成三个 crate 后，每个 crate 各自写 `serde = "1.0.190"`、`tokio = "1.28"`，CI 里出现两份 `tokio`，二进制变大；某个 crate 打开了 `tokio/full`，导致所有成员都编译全量 feature，构建时间翻倍。并发和工程问题经常一起出现，因为它们都关于边界：数据的边界、线程的边界、crate 的边界。

## 二、原理：它到底怎么运作

先看 `thread::spawn` 的签名：它要求闭包 `F: FnOnce() -> T + Send + 'static`，返回值 `T: Send + 'static`。`'static` 意味着闭包不能借用栈上的局部变量，必须 `move` 拿走所有权；`Send` 意味着捕获的值能安全转移到新线程。想借用局部变量，用 `std::thread::scope`（Rust 1.63 起稳定）：它保证所有线程在作用域结束前 join，因此可以安全借用。

`Send` 和 `Sync` 是自动 trait，编译器根据字段自动推导：`Send` 表示所有权可以转移到另一个线程，`String`、`Vec<T>`、`HashMap` 都是 `Send`，`Rc<T>` 不是，因为引用计数不是原子的；`Sync` 表示 `&T` 可以被多个线程同时持有，`Mutex<T>` 在 `T: Send` 时是 `Sync`，`Cell<T>`、`RefCell<T>` 是 `Send` 但不是 `Sync`，因为内部可变性没有同步。推论：`Arc<T>` 是 `Send + Sync` 当且仅当 `T: Send + Sync`；`&T` 是 `Send` 当且仅当 `T: Sync`。

这两个约束由编译器检查，不是文档建议：跨线程传 `Rc` 会在编译期被拦下，这是 Rust 并发安全的主要来源。但 `Send`/`Sync` 只保证没有数据竞争，不保证没有逻辑竞争：两个线程各自加锁、各自读-改-写，仍然可能丢更新，那要靠事务、原子操作或单线程聚合。

共享内存的另一种选择是消息传递。`std::sync::mpsc` 提供多生产者单消费者通道：`Sender<T>` 可 clone，`Receiver<T>` 不可 clone；`send` 在无界通道上不会阻塞（有内存无限增长的风险），`sync_channel(n)` 有界，队列满时 `send` 阻塞，形成背压。当所有 `Sender` 都被 drop，`Receiver` 的迭代结束——这也是主线程要在发完之后 `drop(tx)` 的原因，否则 `for msg in rx` 永远不退出。

工程侧的核心是 workspace：一个根 `Cargo.toml` 加若干成员 crate，成员共享同一个 `Cargo.lock`、同一个 `target/` 目录、同一套依赖解析结果。`[workspace.dependencies]` 写一次版本，成员用 `serde.workspace = true` 继承；`[workspace.package]` 可以共享 `edition`、`license`、`version`。它解决的是「同一个依赖在多个 crate 里版本漂移」的问题，也让 `cargo build --workspace`、`cargo test -p core` 有明确作用域。

feature 是 workspace 里最容易被误解的部分。Cargo 的 feature 是加法的：只要依赖图里有一个地方打开了 `serde/derive`，整个构建里 `serde` 就带 `derive`。resolver v2（2021 edition 的包默认，workspace 根建议显式声明）把构建依赖、开发依赖、目标平台特定依赖的 feature 分开计算，但普通依赖仍然全局合并。结果是：某个成员为了测试打开了 `reqwest/blocking`，生产二进制里也会带上它。库应提供细粒度 feature，默认 feature 不要塞重依赖。

依赖版本上，`Cargo.lock` 锁定解析结果，`Cargo.toml` 写 semver 范围。二进制项目必须提交 `Cargo.lock`；库项目为了 CI 可复现也建议提交。`cargo tree -d` 能看到同一 crate 的多个版本，`cargo tree -e features` 能看出某个 feature 是谁打开的——排查「为什么二进制里有 tokio 全量」时，这两个命令比猜快得多。

## 三、代码逐行

先看共享状态与锁的作用域：

```rust
let shared: Arc<Mutex<BTreeMap<String, usize>>> =
    Arc::new(Mutex::new(BTreeMap::new()));
...
{
    let mut guard = shared.lock().expect("锁被毒化");
    for (word, count) in &local {
        *guard.entry(word.clone()).or_insert(0) += count;
    }
}
```

- `Arc<Mutex<BTreeMap<...>>>`：`Arc` 让多个线程各持一份所有权（引用计数是原子的），`Mutex` 让写操作互斥。只写 `Arc` 不够，它只解决「谁负责释放」，不解决「同时写」；只写 `Mutex` 也不够，因为 `Mutex` 不能被 move 进多个闭包。两者组合才满足 `Send + Sync`。
- `Arc::clone(&shared)` 而不是 `shared.clone()`：语义一样，但显式写 `Arc::clone` 让读代码的人一眼看出「克隆的是指针，不是里面的 map」。如果类型以后从 `Arc` 换成别的，`Arc::clone` 会立刻编译失败，而 `.clone()` 可能悄悄克隆整份数据。
- `shared.lock().expect("锁被毒化")`：`lock()` 返回 `LockResult<MutexGuard>`；只有持锁线程 panic 才会「中毒」，此时 `expect` 直接 panic。`expect` 比 `unwrap` 多一句原因，日志里能看出是中毒而不是别的错误。若业务能容忍中毒后的数据，可以用 `unwrap_or_else(|e| e.into_inner())` 取回内部值，但要先确认不变量没有被破坏。
- 外层 `{ ... }` 花括号：`guard` 在块结束时 drop，锁立即释放。去掉这层花括号，`guard` 会活到闭包结束，后面的 `tx.send` 也在锁内，其他线程排队时间变长；更糟的是如果后面还要 `lock()`，直接死锁。锁的作用域应该「刚好包住共享写」，这也是很多团队禁止持锁做 I/O 或发消息的原因。
- `*guard.entry(word.clone()).or_insert(0) += count`：`entry` 只在缺失时插入，避免「先查再插」的两次哈希；`word.clone()` 是因为 `word` 是 `&String`，map 需要拥有 key。`or_insert(0)` 返回 `&mut usize`，解引用后 `+=` 就地更新。如果写成 `guard.insert(word.clone(), count)`，相同单词的后一次会覆盖前一次，统计结果偏小——这是并发统计里最常见的逻辑错误之一，编译器不会提醒。
- `thread::spawn(move || { ... })`：`move` 把 `shared`、`tx`、`local_words` 的所有权移进闭包，满足 `'static`。代价是每个线程一份 `local_words` 克隆；如果数据很大，应该用 `Arc<[String]>` 或 `thread::scope` 借用切片，避免为每个线程复制。
- `drop(tx)`：主线程手里的 `Sender` 必须在收集结果前 drop，否则 `rx.iter()` 永远不会结束。这是 mpsc 最容易忘的一行；如果忘了，程序不报错，只是主线程永远阻塞在 `recv` 上。
- `handle.join().expect("工作线程 panic")`：`join()` 返回 `Result<T, Box<dyn Any + Send>>`，线程 panic 时是 `Err`。这里用 `expect` 把 panic 传播到主线程；生产代码里通常记录日志并继续，或者让整个进程退出，取决于「部分失败是否可接受」。


## 完整示例代码

```rust
use std::collections::BTreeMap;
use std::sync::{mpsc, Arc, Mutex};
use std::thread;

fn main() {
    let text = "rust makes concurrency safe rust makes systems fast rust";
    let words: Vec<String> = text.split_whitespace().map(str::to_string).collect();

    // 共享计数：Arc 负责多所有者，Mutex 负责互斥写。
    let shared: Arc<Mutex<BTreeMap<String, usize>>> =
        Arc::new(Mutex::new(BTreeMap::new()));
    let (tx, rx) = mpsc::channel::<(usize, BTreeMap<String, usize>)>();

    let mut handles = Vec::new();
    for (idx, chunk) in words.chunks(2).enumerate() {
        let shared = Arc::clone(&shared);
        let tx = tx.clone();
        let local_words = chunk.to_vec();
        handles.push(thread::spawn(move || {
            let mut local: BTreeMap<String, usize> = BTreeMap::new();
            for word in &local_words {
                *local.entry(word.clone()).or_insert(0) += 1;
            }

            // 锁只包住真正写共享状态的那几行，guard 在块尾自动 drop。
            {
                let mut guard = shared.lock().expect("锁被毒化");
                for (word, count) in &local {
                    *guard.entry(word.clone()).or_insert(0) += count;
                }
            }

            // 把本线程的局部结果发回主线程，便于观察分片。
            tx.send((idx, local)).expect("主线程已退出");
        }));
    }

    drop(tx); // 关闭最后一个发送端，rx 的 for 才会结束

    let mut results: Vec<(usize, BTreeMap<String, usize>)> = rx.iter().collect();
    results.sort_by_key(|(idx, _)| *idx);
    for (idx, local) in results {
        println!("线程 {idx} 局部计数：{:?}", local);
    }

    for handle in handles {
        handle.join().expect("工作线程 panic");
    }

    let totals = shared.lock().expect("锁被毒化");
    println!("总计：{:?}", *totals);
}
```

## 四、三个常见误区

### 误区一：用了 `Arc` 就不会有数据竞争

现象：把 `Rc<RefCell<T>>` 换成 `Arc<RefCell<T>>`，以为「原子引用计数」解决了并发问题，编译报 `RefCell<T> cannot be shared between threads safely`（`RefCell` 不是 `Sync`）。或者用 `Arc<Mutex<T>>` 后，在锁外先读一次、再进锁写一次，丢更新。为什么错：`Arc` 只保证引用计数的增减是原子的，不保证它指向的数据被安全访问；`Sync` 要求「`&T` 跨线程安全」，而 `RefCell` 的借用计数是普通整数，两个线程同时 `borrow_mut` 会得到两个可变引用，正是数据竞争。正确做法：共享可变状态用 `Arc<Mutex<T>>` 或 `Arc<RwLock<T>>`，读多写少用 `RwLock`，简单计数用 `AtomicUsize`；读-改-写必须在同一个锁作用域内完成。

### 误区二：锁会自动释放，`if let` 里的临时 guard 没问题

现象：`if let Some(v) = map.lock().unwrap().get("k") { ... }`，块内再次 `lock()` 导致死锁；或者 `let v = map.lock().unwrap().get("k").cloned();` 之后拿着 `v`，却以为锁还保护着数据。为什么错：`MutexGuard` 是 RAII，drop 时释放；但临时值的生命周期到语句或块结束，`if let` 的 scrutinee 临时值会活到整个 `if let` 块结束（Rust 2021 的行为），所以块内再锁就是同一线程自锁。`get` 返回的引用生命周期绑定在 guard 上，guard 一 drop 引用也不能再用。正确做法：先 `let value = { let g = map.lock().unwrap(); g.get("k").cloned() };`，把需要的数据克隆出锁作用域再处理；换成 `parking_lot::Mutex` 也不能解决自锁。

### 误区三：workspace 只是把 crate 放一个目录，依赖还是各写各的

现象：workspace 里三个成员分别写 `serde = "1.0.190"`、`serde = "1.0.200"`，以为 Cargo 会统一；构建时出现两个 serde 版本，trait 不兼容（`expected serde::Serialize, found serde::Serialize`）。为什么错：workspace 共享锁文件和解析结果，但每个成员 `Cargo.toml` 里的版本要求仍各自生效；范围有交集时 Cargo 通常选一个满足所有约束的版本，范围不交叠时就会并存。另外 feature 全局求并集，一个成员打开的重 feature 会传染给所有成员。正确做法：在 `[workspace.dependencies]` 写唯一版本，成员用 `serde.workspace = true`；用 `cargo tree -d` 和 `cargo tree -e features` 定期检查重复与 feature 来源。

## 五、边界与代价

共享内存不是默认答案。锁的代价不只是加锁解锁的几十纳秒，还有争用时的线程切换、持锁期间无法并行、以及死锁的排查成本。粒度太粗（一把大锁包住整个请求）等于把并发退化成串行；粒度太细（每个字段一把锁）容易死锁、难以维护。经验法则是：锁保护的是「不变量」，不是「变量」；一个锁对应一组必须一起变化的数据，临界区里只做内存操作。

消息传递也有代价：`mpsc` 无界通道在消费慢时会无限增长内存；有界通道会把压力反压给生产者，可能阻塞整个线程。消息需要 `Send + 'static`，大对象传递要么 move（生产者失去所有权）要么克隆（成本）。另外 mpsc 是单消费者，多消费者需要 `crossbeam-channel` 或自己分片。

`Send`/`Sync` 是编译期约束，会给 API 设计带来连锁反应：一个持有 `Rc` 的结构体不能跨线程，想跨线程就得换成 `Arc`；一个 `async fn` 里跨 `.await` 持有 `std::sync::MutexGuard`，future 就不是 `Send`，`tokio::spawn` 会拒绝。解决方式不是加 `unsafe impl Send`，而是缩短 guard 的作用域（用块包起来，或者改用 `tokio::sync::Mutex`）。

workspace 的代价是耦合：所有成员共享依赖解析，升级一个依赖可能同时影响所有 crate；CI 默认构建全部成员，时间变长；发布时每个 crate 仍要单独 `cargo publish`，path 依赖必须同时写 `version`，否则 `cargo publish` 会直接拒绝。反例场景：两个几乎不相关的工具，只是碰巧放在一个仓库，硬塞进一个 workspace 会让它们的依赖互相牵制；这种情况用两个独立 workspace 更清晰。

还有一个误判：多线程一定更快。任务总量很小时（比如统计十个单词），线程创建和 join 的开销远大于计算；CPU 密集且可分片才值得并行，I/O 密集应该用异步而不是「一线程一请求」。

## 六、动手任务

在示例代码上完成三处改动，15–20 分钟：

1. 把 `words.chunks(2)` 改成 `words.chunks(4)`，用 `Instant::now()` 记录开始和结束并打印总耗时；再把分片改成整块（相当于单线程），比较两次耗时，解释为什么小数据下多线程可能更慢。
2. 把 `mpsc::channel()` 换成 `mpsc::sync_channel(1)`，在每个线程 `send` 前 `thread::sleep(Duration::from_millis(50))`，观察主线程收集结果时的阻塞行为；再改回无界通道，说明「背压」在这段代码里由谁承担。
3. 故意制造一次中毒：在某个线程持锁时 `panic!("boom")`，主线程 `lock().expect(...)` 会 panic；改成 `unwrap_or_else(|e| e.into_inner())` 恢复，并打印 `e` 的类型，确认恢复后数据仍然可用（可能不完整）。

预期：第 1 步在分片数从 3 降到 1 时，如果单词总数只有十几个，耗时差异在毫秒级、甚至单线程更快；第 3 步会看到 `PoisonError`，恢复后 `totals` 里缺少那个 panic 线程写入的部分——这正是「中毒只是标记，不是回滚」。

## 七、一句话总结

- `spawn` 要 `Send + 'static`，借用局部变量用 `thread::scope`，跨线程共享用 `Arc`，互斥用 `Mutex`。
- `Send` 管所有权转移，`Sync` 管 `&T` 共享；`Arc` 只解决所有权，不解决竞争。
- 锁的作用域刚好包住临界区，guard 的 drop 就是解锁；同一线程重复加锁必死锁。
- 通道用「所有 Sender drop 后迭代结束」收尾，有界通道才有背压。
- workspace 共享锁文件与解析结果，依赖版本和 feature 要统一管理，feature 是全局并集。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/rust)
- 🧭 章节导航：[← 上一篇：05 · 错误处理：Result、? 与错误链](/blog/posts/rust-roadmap-05-error-handling-result/) ｜ [路线目录](/blog/rust-roadmap/) ｜ [下一篇：07 · 迭代器与闭包：把循环写成可组合的管道 →](/blog/posts/rust-roadmap-07-iterators-and-closures/)
