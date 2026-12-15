---
title: "08 · 异步 Rust 与 Tokio：状态机、唤醒与取消"
published: 2026-12-11T13:00:00+08:00
description: "一个网关服务，QPS 200 时 P99 是 12ms，压到 800 时 P99 飙到 4 秒，CPU 却只有 15%。日志里没有任何报错，只有 Tokio 的 worker 线程全部停在一个同步 HTTP 客户端的 read 上…"
tags: ["Rust", "实战", "学习路线"]
category: "Rust学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[Rust 系统编程实战](/blog/rust-roadmap/) · 阶段 3（实战）· 预计 48 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/rust)。

## 一、先看一个会出事的场景

一个网关服务，QPS 200 时 P99 是 12ms，压到 800 时 P99 飙到 4 秒，CPU 却只有 15%。日志里没有任何报错，只有 Tokio 的 worker 线程全部停在一个同步 HTTP 客户端的 read 上。原因很朴素：async fn 里调了阻塞 API，比如 `std::thread::sleep`、`reqwest::blocking`、`std::fs::read`。Tokio 默认 worker 数等于 CPU 核数，8 核机器上只要有 8 个请求同时阻塞，整个 runtime 就没人 poll 新任务，队列越堆越长：CPU 空着，延迟爆炸。

第二个错误发生在编译期：`error[E0277]: future cannot be sent between threads safely`，note 指向 `tokio::spawn` 那一行。原因通常是 future 里持有一个 Rc，或者一个 `std::sync::MutexGuard` 跨过了 .await。编译器在替 runtime 检查一件运行时才致命的事。

第三个是逻辑错误：写了 `let fut = fetch(url);` 却忘了 .await。编译只给一条 unused implementer of Future that must be used 警告，运行日志显示函数进去了、后面的请求一个都没发出去。异步的惰性让「忘记 await」变成一个沉默的 bug。

第四个是超时之后的副作用：用 timeout 包住「创建订单」，3 秒超时返回 504，但下游在第 4 秒把订单建好了。用户看到失败、重试、又建一单。timeout 只是不再等，它从不通知对端取消。

## 二、原理：它到底怎么运作

async fn 不是协程魔法，它被编译成一个实现了 Future 的状态机。每个 .await 都是一个可能返回 Pending 的挂起点，跨挂起点还要用的局部变量被存进状态机的字段里，所以一个 async 块的 `size_of_val` 常常是几十到几百字节。

Future 的接口只有一个方法：`poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output>`。Ready 表示算完了，Pending 表示现在没好、等我唤醒你。async/await 展开后就是「在 loop 里 poll，遇到 Pending 就交还控制权」的驱动循环。

关键在谁来 poll。Future 自己不会跑，必须有执行器反复 poll，Tokio 的 runtime 就是执行器。叶子 future（定时器、socket 读写）在返回 Pending 之前把 `cx.waker()` 注册到 epoll 或时间轮上，事件到达时调用 wake，把任务重新放回队列。所以 poll 里绝不能阻塞：你一阻塞，这个 worker 上排队的任务全部停摆，而 runtime 并不知道你在偷懒。

惰性是 async 与普通函数最大的区别：async fn 调用只构造状态机，函数体一行都没执行，第一次 poll 才开始。忘记 await 的 future 在语句结束时被 drop，等于从未运行。这也是为什么「调用一个 async 函数」不产生任何副作用：日志、请求、写库全都不会发生。

Tokio 默认的多线程 runtime 有 N 个 worker，N 等于 CPU 核数，每个 worker 有自己的本地队列，空闲时从别人的队列偷任务，这叫 work stealing。`tokio::spawn` 要求 future 是 Send + 'static：它可能被任意 worker 在任意时刻 poll，生命周期也必须超过当前栈帧。要共享数据用 Arc，不要借用局部变量。

取消也用同一套机制：Rust 的异步取消就是 drop future，没有「取消信号」这回事。drop 之后状态机里的局部变量按正常规则析构，但已经发出的网络请求、已经写入一半的事务不会自动回滚。这就是取消安全要单独讨论的原因，也是超时和 select! 最容易踩的坑。

## 三、代码逐行

完整程序在 code 字段里，`cargo run --quiet` 直接跑，只需要 tokio 一个依赖。下面挑出把机制暴露出来的几行。

```rust
struct YieldNow(bool);
impl Future for YieldNow {
    type Output = ();
    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<()> { ... }
}
```

**第 1 行**：手写一个 Future，是为了看清 async 被展开后的样子。它只有一个 bool 字段：第一次 poll 返回 Pending 并唤醒自己，第二次返回 Ready。async fn 展开出来的状态机就是这个东西的复杂版本，字段换成了跨 await 的局部变量，分支换成了每个挂起点。

**第 2 行**：`self.0 = true` 能直接写，是因为 bool 让结构体自动满足 Unpin，`Pin<&mut Self>` 于是可以 DerefMut 到 `&mut Self`。字段一旦不满足 Unpin（比如内含 PhantomPinned），就得写 unsafe 的投影，这也是异步代码里 unsafe 最常见的来源。

**第 3 行**：`cx.waker().wake_by_ref()` 是 Pending 的配套动作。返回 Pending 却不注册唤醒，任务就永远躺在队列外，runtime 不会忙等、也不会重试，程序表现为「卡住但 CPU 空闲」。`wake_by_ref` 借用 Waker 而不是消耗它，适合在循环里反复唤醒。

```rust
let fut = job("lazy", 10);
println!("构造完 future，还没 await");
drop(fut);
```

**第 4 行**：这一行只构造状态机，job 的函数体一行都没跑。所以下面 drop 它时，函数体里的 Probe 从未被构造，也就不会打印 drop 日志。判断「某段异步代码有没有执行」不能看它是否被调用，要看它是否被 poll。

```rust
struct Probe(&'static str);
impl Drop for Probe { fn drop(&mut self) { println!("[drop] {}", self.0); } }
```

**第 5 行**：用一个带 Drop 的探针证明取消真的发生了。超时那一刻，job 的 future 被 drop，`_probe` 随状态机析构，打印 `[drop] slow`。日志顺序（先 drop 再打印超时）就是这个机制的直接证据。

```rust
let (b, c) = tokio::join!(job("B", 50), job("C", 80));
```

**第 6 行**：join! 在同一个任务里交替 poll 两个 future，总耗时约 80ms 而不是 130ms。它证明并发不等于多线程：两个 future 可以跑在同一个线程上，只要它们在等 IO。真正的并行要靠 spawn 到多核，或者 spawn_blocking。

```rust
match timeout(Duration::from_millis(40), job("slow", 200)).await { ... }
```

**第 7 行**：timeout 内部就是 select 一个定时器与业务 future，定时器先就绪就 drop 业务 future 并返回 Err。它不发送任何信号，对端该做完的还是会做完。要真正取消，得靠协议层的幂等键、或者对端支持取消令牌。

```rust
let handle = tokio::spawn(async { job("spawned", 20).await });
```

**第 8 行**：spawn 要求 Send + 'static，返回 JoinHandle。任务里的 panic 不会传播到主任务，而是在 `handle.await` 处变成一个 JoinError，所以必须 `expect` 或处理掉，否则错误被静默吞掉。这也是「后台任务失败了但日志干净」的常见原因。

```rust
let sum = tokio::task::spawn_blocking(|| (1u64..=1_000_000).sum::<u64>()).await?;
```

**第 9 行**：CPU 密集或阻塞 IO 交给 spawn_blocking，它跑在独立的阻塞线程池里（默认上限 512），worker 不会被占住。写成普通闭包而不是 async 块，是因为它本来就不是异步操作；在 async 块里 sleep 反而还是阻塞。


## 完整示例代码

```rust
// Cargo.toml
// [package]
// name = "async-tokio"
// version = "0.1.0"
// edition = "2021"
//
// [dependencies]
// tokio = { version = "1", features = ["full"] }
//
// 运行：cargo run --quiet

use std::future::Future;
use std::pin::Pin;
use std::task::{Context, Poll};
use std::time::Duration;

use tokio::time::{sleep, timeout};

/// 手工实现的 Future：第一次 poll 返回 Pending 并唤醒自己，第二次返回 Ready。
struct YieldNow(bool);

impl Future for YieldNow {
    type Output = ();

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<()> {
        if self.0 {
            Poll::Ready(())
        } else {
            self.0 = true;
            cx.waker().wake_by_ref();
            Poll::Pending
        }
    }
}

/// 析构探针：用来证明 future 被 drop（取消）了。
struct Probe(&'static str);

impl Drop for Probe {
    fn drop(&mut self) {
        println!("[drop] {}", self.0);
    }
}

async fn job(name: &'static str, ms: u64) -> &'static str {
    let _probe = Probe(name);
    sleep(Duration::from_millis(ms)).await;
    println!("[done] {name}");
    name
}

#[tokio::main]
async fn main() {
    // 1) 惰性：构造 future 不执行函数体
    let fut = job("lazy", 10);
    println!("构造完 future，还没 await");
    drop(fut); // 函数体从未开始，Probe 也不会被构造

    // 2) 第一次 await 才开始跑：先 [done] A，再 [drop] A
    println!("A = {}", job("A", 30).await);

    // 3) join! 在同一任务里并发，总耗时接近较慢的那个
    let t0 = std::time::Instant::now();
    let (b, c) = tokio::join!(job("B", 50), job("C", 80));
    println!("join: {b} + {c}，用时约 {} ms", t0.elapsed().as_millis());

    // 4) timeout 只是不再等：内部 future 被 drop，Probe 跟着析构
    let t1 = std::time::Instant::now();
    match timeout(Duration::from_millis(40), job("slow", 200)).await {
        Ok(v) => println!("完成 {v}"),
        Err(_) => println!("超时，用时约 {} ms", t1.elapsed().as_millis()),
    }

    // 5) spawn：要求 Send + 'static，panic 会变成 JoinError
    let handle = tokio::spawn(async { job("spawned", 20).await });
    println!("主任务没有等 spawn");
    println!("spawn 结果 = {}", handle.await.expect("任务 panic"));

    // 6) 阻塞或 CPU 密集：进专用线程池，不占 worker
    let sum = tokio::task::spawn_blocking(|| (1u64..=1_000_000).sum::<u64>())
        .await
        .expect("阻塞任务 panic");
    println!("sum = {sum}"); // 500000500000

    // 7) 手写 Future 同样被 runtime 驱动
    YieldNow(false).await;
    println!("YieldNow 完成");
}
```

## 四、三个常见误区

### 误区一：调用 async 函数就等于开始执行

现象：`send_email(user).await;` 被写成 `send_email(user);`，编译只给 warning，测试环境看起来一切正常，线上邮件一封没发。
为什么错：async fn 返回的是一个惰性状态机，不 poll 就不执行。它和 Promise 不一样：JS 的 Promise 在构造时就开始跑，Rust 的 Future 要等执行器。
正确做法：把 unused_must_use 当错误处理（`RUSTFLAGS="-D warnings"` 或 CI 里加 `-D warnings`）；需要后台跑就显式 `tokio::spawn`，别指望「调用即执行」。

### 误区二：在 async 里做阻塞调用只是「慢一点」

现象：handler 里用 `std::thread::sleep` 做限流、用同步数据库驱动查一次数据，单机压测没问题，一上并发就整体雪崩。
为什么错：阻塞的是 worker 线程，不是当前任务。worker 数量等于核数，被占满之后新任务排不进来，连健康检查都超时；延迟随并发线性恶化，CPU 却闲着。
正确做法：等待用 `tokio::time::sleep`，文件与 CPU 计算用 `spawn_blocking`，数据库与 HTTP 用异步驱动。判断标准很简单：这个调用会不会让线程停下来等。

### 误区三：以为 timeout 或 select! 会通知下游取消

现象：下单接口 3 秒超时返回失败，用户重试，数据库里出现两笔订单；或者 select! 里被放弃的分支其实已经发出了写请求。
为什么错：取消就是 drop 本地 future，它只保证「我不再等了」，不保证对端停下。已经写出去的网络包收不回来，已经 begin 的事务还开着。
正确做法：写操作带幂等键，超时后由对账或补偿逻辑收尾；事务的提交放在不会被打断的位置；select! 里避免把「写了一半」的操作放在可被放弃的分支。

## 五、边界与代价

async 有传染性：一个函数变 async，调用链上所有人都得变，main 也得挂 runtime。Rust 1.75 起 trait 里可以写 async fn，但它不是 dyn 兼容的，想要 `Box<dyn Trait>` 还得用 async-trait 或手写返回 `Pin<Box<dyn Future>>`。

低并发场景用 async 是负收益：一次性 CLI 串行发三个请求、内部工具每分钟跑一次任务，同步代码更短、错误栈更好读。CPU 密集任务也不该塞进 async，rayon 或固定线程池更合适。

runtime 有两种形态：默认的多线程，以及 `#[tokio::main(flavor = "current_thread")]` 的单线程。单线程没有跨线程的 Send 要求、任务切换更便宜，适合 IO 少而逻辑碎的服务；多线程才吃满多核，但要求所有跨 await 的 future 是 Send。选错不会报错，只会在压测时表现为一个核跑满、其余空闲。

tokio 的 feature 也要开对：macros、rt-multi-thread、time、net、signal 各自控制一块 API。只写 `features = ["rt"]` 时 `#[tokio::main]` 与 `TcpListener` 都编译不过，而报错指向你的代码，很容易误判成写法问题。

每个任务都有分配与调度开销，微任务数量巨大时 join! 比 spawn 便宜；调试时栈回溯里看不到「逻辑调用栈」，只有 poll 链，`tokio-console` 这类工具才看得见任务耗时。

取消安全要逐个 API 查：`sleep`、`mpsc::Receiver::recv`、`TcpStream::read` 是取消安全的，drop 就 drop 了；`read_exact`、`write_all` 不是——已经推进的字节不会回退，select! 放弃它们会丢数据。不确定时把有状态的读写放进独立任务，用 channel 通信。

反例一：一个每天跑一次、串行请求三个接口的脚本，套上 `#[tokio::main]` 和 spawn，出错时连是哪一步失败都要翻半天。反例二：把 CPU 密集的图片压缩放进 async handler，再用 spawn_blocking 包一层就以为万事大吉——线程池被打满后，阻塞任务会排队，延迟一样炸。

## 六、动手任务

先 `cargo run --quiet` 跑一遍 code，对照注释确认三件事：构造 future 时没有任何输出；join! 的耗时约 80ms 而不是 130ms；超时那一段先打印 `[drop] slow` 再打印超时。然后做三个改动：

1. 把 timeout 的 40ms 改成 250ms，重新运行，确认 `[done] slow` 出现且不再有 `[drop] slow`。
2. 写一个重试函数 `async fn retry<F, Fut, T, E>(mut op: F, times: u32) -> Result<T, E>`，约束 `F: FnMut(u32) -> Fut`、`Fut: Future<Output = Result<T, E>>`；第 i 次失败后 `sleep(50ms * 2^i)` 再试。用一个「前两次返回 Err、第三次返回 Ok」的闭包验证：总共调用 3 次，总耗时约 150ms。
3. 把 join! 里的 job 换成 `std::thread::sleep`，用 spawn 起 8 个，再起一个打印当前时间的任务，观察它的延迟从毫秒级变成秒级——这就是第一节事故的最小复现。

第 2 步的耗时必须在日志里打出来，不能只靠感觉；150ms 这个数字是把取消、退避、重试三件事钉在一起的证据。

## 七、一句话总结

- async fn 只构造状态机，不 poll 就不执行，忘记 await 等于没写。
- poll 返回 Pending 必须注册唤醒，阻塞 poll 会拖垮整个 worker。
- 取消就是 drop future，它不管对端，写操作要幂等、要补偿。
- 阻塞代码进 spawn_blocking，等待用 tokio 的定时器与异步 IO。
- 低并发、CPU 密集、一次性脚本，用同步代码更划算。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/rust)
- 🧭 章节导航：[← 上一篇：07 · 迭代器与闭包：把循环写成可组合的管道](/blog/posts/rust-roadmap-07-iterators-and-closures/) ｜ [路线目录](/blog/rust-roadmap/) ｜ [下一篇：09 · Web 服务与状态管理：axum、共享状态与优雅关闭 →](/blog/posts/rust-roadmap-09-axum-web-service/)
