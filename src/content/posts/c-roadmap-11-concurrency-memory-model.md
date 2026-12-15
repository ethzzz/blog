---
title: "11 · 并发与内存模型：数据竞争、原子操作与可见性"
published: 2026-12-10T14:30:00+08:00
description: "一个统计任务开了四个线程，每个线程把同一个全局计数器加一百万次，跑完之后打印出来是 3812447，不是 4000000。差的那十几万次不是「少算了」，而是被覆盖掉了：++counter 在机器层面是三条指令——把值从内存读到寄存…"
tags: ["C/C++", "精通", "学习路线"]
category: "C/C++学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[C / C++ 系统与内存实战](/blog/c-roadmap/) · 阶段 4（精通）· 预计 50 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/c)。

## 一、先看一个会出事的场景

一个统计任务开了四个线程，每个线程把同一个全局计数器加一百万次，跑完之后打印出来是 3812447，不是 4000000。差的那十几万次不是「少算了」，而是被覆盖掉了：`++counter` 在机器层面是三条指令——把值从内存读到寄存器、寄存器加一、写回内存。两个线程可能同时读到 100，各自算出 101，再先后写回 101，两次更新只留下一次。更糟的是，因为 `counter` 不是 `std::atomic`，编译器完全可以把整个循环的累加提到寄存器里，只在最后写回一次，结果只剩一百万。

第二类现象更隐蔽。一个线程这样发布数据：

```cpp
cfg.port = 8080;     /* 普通写 */
cfg.ready = true;    /* 普通写，另一个线程轮询它 */
```

读线程等到 `ready == true` 再去读 `port`，偶尔拿到 0。因为这两次普通写之间没有同步关系，CPU 可以把 `ready` 先写出去、把 `port` 留在 store buffer 里；读线程看到 `ready` 为真时，`port` 可能还是旧值。有人试过加 `volatile`，发现只是让编译器不再把变量放进寄存器，问题照旧——`volatile` 不建立任何跨线程的先后关系。

这两件事指向同一个结论：多线程下「代码按顺序执行」这件事，只有在你显式建立了先后关系之后才成立。

## 二、原理：它到底怎么运作

先给定义：两个线程访问同一个内存位置，至少有一个是写，并且这两个访问之间没有 happens-before 关系，就叫数据竞争（data race）。从 C++11 起，数据竞争是未定义行为，和上一节的越界、溢出属于同一档——不是「读到旧值」这么温和，而是优化器可以据此做任何事。

happens-before 只有两个来源。第一个是同一线程内的 sequenced-before，也就是程序顺序。第二个是跨线程的 synchronizes-with：对一个 `std::atomic` 做 release 写，另一个线程对同一对象做 acquire 读并读到了这个值；mutex 的 unlock 与随后的 lock；`std::thread` 构造完成与子线程开始执行、子线程结束与 `join` 返回；条件变量的 notify 与 wait 返回（借助 mutex 传递）。只要这条链建立起来，写方在 release 之前的全部写，对读方在 acquire 之后都可见。

要区分三件事：原子性、可见性、顺序。`std::atomic` 的默认内存序是 `seq_cst`，三者都保证，代价是全局单一总序，编译器不能随意重排。`relaxed` 只保证「不会读到写了一半的值」以及「同一个原子对象在所有线程眼里有唯一一致的修改顺序」，不建立任何跨变量的先后关系，也不能用来发布数据。

四档内存序的实用分工：`relaxed` 给纯计数、统计、序号发号；`release` 给写方的最后一步发布，`acquire` 给读方的第一步获取，两者配对就是发布-订阅；`acq_rel` 给 `fetch_add`、`exchange` 这类读改写操作；`seq_cst` 是默认值，不确定时就用它，正确性优先于那一点点性能。

mutex 是最省心的同步原语：lock 与 unlock 天然建立 happens-before，临界区里的普通读写全部受保护。用 `std::lock_guard` 或 `std::unique_lock` 把解锁交给析构，异常路径也不会漏解锁；需要中途解锁、或者配合条件变量时必须用 `unique_lock`。临界区只放真正需要互斥的部分，绝不要在持锁时调用来源不明的回调——回调里可能再次加同一把非递归锁，直接死锁。

条件变量有三个必须记住的点。第一，它必须配谓词：`wait(lk, pred)` 展开后就是 `while (!pred()) wait(lk);`，因为标准允许虚假唤醒，而且通知可能发生在你进入 wait 之前。第二，通知最好放在解锁之后，否则被唤醒的线程醒来第一件事是抢一把你还持有的锁，白等一轮。第三，`notify_one` 在没有等待者时是一次空操作，所以「先通知、后改状态」会让等待者永久睡下去。

default 情况下还有一种看不见的争用：两个线程各自写自己的变量，但这两个变量落在同一条 64 字节的 cache line 上，每次写都会让对方的缓存行失效，缓存一致性流量随核数上升，扩展性直接归零，这叫伪共享（false sharing）。把一个结构体 `alignas(64)`，或者给每个线程的计数器加填充，就能让它们各占一行。

死锁的四个必要条件——互斥、持有并等待、不可剥夺、循环等待——破坏任意一个即可。工程上最省事的是破坏循环等待：全局约定加锁顺序，或者用 C++17 的 `std::scoped_lock` 一次锁住多个互斥量，它内部用避免死锁的算法。

## 三、代码逐行

下面这个程序把三件事放在一起：relaxed 计数、mutex 加条件变量的有界队列、以及用对齐消除伪共享。用 `g++ -std=c++17 -O2 -pthread` 编译。

```cpp
#include <atomic>
#include <condition_variable>
#include <cstddef>
#include <cstdio>
#include <mutex>
#include <queue>
#include <thread>
#include <vector>

static std::atomic<long> g_ops{0};

class BoundedQueue {
public:
    explicit BoundedQueue(std::size_t cap) : cap_(cap) {}
    void push(int v) {
        std::unique_lock<std::mutex> lk(m_);
        not_full_.wait(lk, [this] { return q_.size() < cap_ || closed_; });
        if (closed_) return;
        q_.push(v);
        lk.unlock();
        not_empty_.notify_one();
    }
    bool pop(int &out) {
        std::unique_lock<std::mutex> lk(m_);
        not_empty_.wait(lk, [this] { return !q_.empty() || closed_; });
        if (q_.empty()) return false;
        out = q_.front();
        q_.pop();
        lk.unlock();
        not_full_.notify_one();
        return true;
    }
    void close() {
        { std::lock_guard<std::mutex> lk(m_); closed_ = true; }
        not_empty_.notify_all();
        not_full_.notify_all();
    }
private:
    std::mutex m_;
    std::condition_variable not_empty_, not_full_;
    std::queue<int> q_;
    std::size_t cap_;
    bool closed_ = false;
};

struct alignas(64) PaddedCounter { std::atomic<long> v{0}; };
```

`g_ops.fetch_add(1, std::memory_order_relaxed)`：这里只要「不丢更新」，不需要把别的写一起发布，所以用 relaxed。它在 x86 上编译成一条 `lock add`，比 `seq_cst` 需要的完整屏障便宜；换成 `seq_cst` 结果同样正确，只是多付了屏障的钱。

`not_full_.wait(lk, [this] { return q_.size() < cap_ || closed_; })`：谓词版本，被唤醒后先检查条件再决定是否继续睡。`lk` 在等待期间被原子地释放，返回前重新加锁——这就是为什么必须传 `unique_lock` 而不是 `lock_guard`。

`if (closed_) return;` 关闭之后 push 直接丢弃，避免往一个再也不会被消费的队列里塞数据；这一行和上面的 `|| closed_` 配合，保证 close 时所有阻塞的 push 都能退出。

`lk.unlock(); not_empty_.notify_one();` 先解锁再通知。如果持锁通知，被唤醒的消费者会立刻在 `lk` 上阻塞，等于白唤醒一次，高竞争下这部分开销很可观。

`if (q_.empty()) return false;` 被唤醒不等于有数据：`close()` 也会唤醒所有等待者，而队列可能是空的。这一行是「唤醒是提示，条件才是事实」的落地。

`struct alignas(64) PaddedCounter`：把对齐拉到 cache line 大小，两个计数器就不会共享同一条缓存行。去掉 `alignas(64)`，两个线程的写会互相使对方的行失效，性能可能差几倍，但结果依然正确——这类问题只能靠测量发现。


## 完整示例代码

```cpp
// concurrency.cpp —— 数据竞争、mutex + 条件变量、伪共享
// 编译：g++ -std=c++17 -O2 -pthread concurrency.cpp -o concurrency
// 竞争检测：g++ -std=c++17 -O1 -g -fsanitize=thread -pthread concurrency.cpp -o concurrency_tsan
#include <atomic>
#include <condition_variable>
#include <cstddef>
#include <cstdio>
#include <mutex>
#include <queue>
#include <thread>
#include <vector>

// 1. 纯计数：只需要原子性，不需要跨变量顺序，relaxed 足够
static std::atomic<long> g_ops{0};

// 2. 有界阻塞队列：mutex 保护不变式，条件变量只负责通知
class BoundedQueue {
public:
    explicit BoundedQueue(std::size_t cap) : cap_(cap) {}

    void push(int v)
    {
        std::unique_lock<std::mutex> lk(m_);
        // 谓词版 wait：虚假唤醒会重新检查，close 也能把它叫醒
        not_full_.wait(lk, [this] { return q_.size() < cap_ || closed_; });
        if (closed_) return;          // 关闭后静默丢弃
        q_.push(v);
        lk.unlock();                  // 先解锁再通知，避免唤醒后立刻又阻塞
        not_empty_.notify_one();
    }

    bool pop(int &out)
    {
        std::unique_lock<std::mutex> lk(m_);
        not_empty_.wait(lk, [this] { return !q_.empty() || closed_; });
        if (q_.empty()) return false;  // 被唤醒不等于有数据：可能只是 close
        out = q_.front();
        q_.pop();
        lk.unlock();
        not_full_.notify_one();
        return true;
    }

    void close()
    {
        {
            std::lock_guard<std::mutex> lk(m_);   // 缩小锁作用域
            closed_ = true;
        }
        not_empty_.notify_all();      // 叫醒所有消费者
        not_full_.notify_all();       // 也叫醒所有生产者
    }

private:
    std::mutex m_;
    std::condition_variable not_empty_;
    std::condition_variable not_full_;
    std::queue<int> q_;
    std::size_t cap_;
    bool closed_ = false;
};

// 3. 每个计数器独占一条 64 字节 cache line，消除伪共享
struct alignas(64) PaddedCounter {
    std::atomic<long> v{0};
};

constexpr int kThreads = 4;
constexpr int kPerThread = 100000;   /* 文件作用域：无捕获的 lambda 也能直接用 */

int main()
{
    // 四个线程各自 fetch_add：单次操作原子，计数不会丢
    std::vector<std::thread> workers;
    workers.reserve(kThreads);
    for (int t = 0; t < kThreads; ++t) {
        workers.emplace_back([] {
            for (int i = 0; i < kPerThread; ++i)
                g_ops.fetch_add(1, std::memory_order_relaxed);
        });
    }
    for (auto &w : workers) w.join();
    std::printf("ops=%ld\n", g_ops.load(std::memory_order_relaxed));   // ops=400000

    // 生产者-消费者：容量 2，生产 5 个，主线程边生产边消费
    BoundedQueue q(2);
    std::thread producer([&q] {
        for (int i = 1; i <= 5; ++i) q.push(i);
        q.close();
    });

    int sum = 0, n = 0, v = 0;
    while (q.pop(v)) { sum += v; ++n; }
    producer.join();
    std::printf("n=%d sum=%d\n", n, sum);                            // n=5 sum=15

    // 两个被对齐隔开的计数器：正确性一样，扩展性不同
    PaddedCounter c1, c2;
    std::thread t1([&c1] {
        for (int i = 0; i < kPerThread; ++i)
            c1.v.fetch_add(1, std::memory_order_relaxed);
    });
    std::thread t2([&c2] {
        for (int i = 0; i < kPerThread; ++i)
            c2.v.fetch_add(1, std::memory_order_relaxed);
    });
    t1.join();
    t2.join();
    std::printf("c1=%ld c2=%ld\n",
                c1.v.load(std::memory_order_relaxed),
                c2.v.load(std::memory_order_relaxed));                // c1=100000 c2=100000
    return 0;
}
```

## 四、三个常见误区

### 误区一：`volatile` 可以当同步用

现象：给共享标志加 `volatile`，认为「编译器每次都去内存读」就安全了。为什么错：`volatile` 只保证这次访问不被优化掉，既不提供原子性（`long` 在 32 位平台上仍可能撕裂），也不建立 happens-before，CPU 与编译器照样可以重排它周围的普通访问。正确做法是 `std::atomic` 配 acquire/release，或者直接用 mutex。

### 误区二：变量是 atomic，组合操作就安全了

现象：`if (!inited) { init(); inited = true; }`，其中 `inited` 是 `std::atomic<bool>`，两个线程仍然都执行了 `init()`。为什么错：原子性只作用于单次操作，读和写之间的空隙依然存在，两个线程可以同时读到 false。正确做法是用 `compare_exchange_strong` 做一次原子的「抢占」，或者干脆用 `std::call_once` / 静态局部变量。

### 误区三：内存序只是性能开关，全部 relaxed 最快

现象：把所有原子操作都改成 relaxed，压测通过，线上偶尔读到半初始化的对象。为什么错：relaxed 放弃了跨变量的顺序保证，写方「填好数据再置标志」这个顺序对读方不再成立。正确做法是只在确实不承担同步职责的地方（计数、统计）用 relaxed，发布数据必须 release/acquire 配对。

## 五、边界与代价

原子操作不是免费的。x86 上 acquire/release 基本不产生额外指令，但 `seq_cst` 的 store 需要 `xchg` 或 `mfence`，在热点上能测出差别；ARM 上 acquire/release 才真正体现为专用指令。反过来说，在 x86 上测不出差别，不代表代码在 ARM 服务器上也没问题——不要用「我这台机器上没差」来选内存序。

无锁也不等于更快。CAS 循环在竞争激烈时重试次数暴涨，往往比一把 mutex 慢，还要额外处理 ABA 问题；无锁队列的正确性证明难度远高于加锁版本。合理的默认是「先用锁，测出瓶颈再考虑无锁」，而且要先确认瓶颈真的在锁上。

ThreadSanitizer 的时间开销通常是 5 到 15 倍、内存数倍，只能进 CI 或调试构建；它只报告实际执行到的竞争，没跑到的代码路径依旧沉默；对死锁它依赖锁图分析，只能覆盖一部分模式。所以 TSan 通过是「这批用例没发现竞争」，不是「没有竞争」。

反例：一张启动时初始化、之后只读的配置表，不需要 atomic 也不需要锁。用 `const` 对象、或者「初始化完成后不再修改」的约定就够了；给每次读都套一个 atomic 反而阻碍优化，还会误导后来的维护者以为「这样改就是线程安全的」。不可变（immutable after init）是成本最低的并发策略。

## 六、动手任务

第一步，把开头的丢更新程序补全成可运行版本：四个线程、每个一百万次、普通 `long` 计数器，用 `-O2` 跑，记录一次偏小的结果。第二步，把计数器换成 `std::atomic<long>` 并用 `fetch_add(1, std::memory_order_relaxed)`，跑 20 次确认每次都打印 4000000。

第三步，用 `g++ -std=c++17 -O1 -g -fsanitize=thread -pthread` 编译第一版，运行后记录 TSan 报告的第一行（应为 `WARNING: ThreadSanitizer: data race`）以及它给出的两个栈顶函数名。

第四步，把队列里的 `not_empty_.wait(lk, [this]{ return !q_.empty() || closed_; })` 改成 `if (q_.empty()) not_empty_.wait(lk);`，用 `timeout 5 ./a.out` 运行，观察它是挂起还是提前返回，并解释为什么「谓词」这一层不能省。做完这四步，你应该能不看笔记说清：数据竞争的定义、happens-before 的三条来源、以及 relaxed 为什么不能用来发布数据。

## 七、一句话总结

- 数据竞争是「同一位置、至少一个写、没有 happens-before」，它在 C++11 之后是 UB，不只是读到旧值。
- 原子性、可见性、顺序是三件事；`relaxed` 只给第一件，发布数据必须 release/acquire 配对。
- mutex 的 unlock→lock 天然建立先后关系，RAII 负责异常路径也不漏解锁。
- 条件变量必须配谓词循环，`notify` 是提示、条件才是事实。
- 伪共享不改变正确性，只吞掉扩展性；它和死锁一样，只能靠测量与工具发现。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/c)
- 🧭 章节导航：[← 上一篇：10 · 未定义行为与可移植性：编译器为什么敢删掉你的检查](/blog/posts/c-roadmap-10-undefined-behavior/) ｜ [路线目录](/blog/c-roadmap/) ｜ [下一篇：12 · ABI、二进制兼容与构建系统：换一个动态库为什么就崩 →](/blog/posts/c-roadmap-12-abi-and-binary-compat/)
