---
title: "08 · 性能：缓存友好与移动语义"
published: 2026-12-10T13:00:00+08:00
description: "同一份报表导出逻辑，三万行数据。第一版用 std::vector<Row>，耗时 35 毫秒；同事 A 看到链表插入是 O(1)，换成 std::list<Row>，耗时变成 620 毫秒，慢了十七倍，而数据量、算法、输出一个字都…"
tags: ["C/C++", "实战", "学习路线"]
category: "C/C++学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[C / C++ 系统与内存实战](/blog/c-roadmap/) · 阶段 3（实战）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/c)。

## 一、先看一个会出事的场景

同一份报表导出逻辑，三万行数据。第一版用 `std::vector<Row>`，耗时 35 毫秒；同事 A 看到链表插入是 O(1)，换成 `std::list<Row>`，耗时变成 620 毫秒，慢了十七倍，而数据量、算法、输出一个字都没改。同事 B 在 `return rows;` 前面加了 `std::move(rows)` 想避免拷贝，结果基准里移动次数从 0 变成 1，编译器还给了个 pessimizing-move 的警告。

还有一类更隐蔽：结构体数组按行存（AoS），每个元素几十字节，遍历时只读其中一个字段，性能却比预期差三倍。因为你每次只用到 4 字节，缓存行剩下的六十字节全被浪费了。

这些都不是算法复杂度问题。它们的复杂度一模一样，差的是**数据在内存里怎么放，以及编译器能不能省掉一次构造**。这一节讲两件事：缓存友好的数据布局，和移动语义到底移动了什么。

## 二、原理：它到底怎么运作

先给数量级（x86-64，具体值随 CPU 变）：L1 命中约 4 个周期，L2 约 12 个周期，L3 约 40 个周期，主存约 200 到 300 个周期。CPU 每次从主存取的不是一个变量，而是一整条缓存行，64 字节。所以访问一个 int 的真实成本，取决于它旁边的六十字节有没有被一起用上。

顺序访问之所以快，不只是因为连续，而是因为硬件预取器能识别步长，提前把后面的行搬进来，访问延迟被重叠掉了。链表的每个节点是一次独立的 malloc，地址由分配器决定，遍历时每次取 next 都要等一次完整的主存延迟，而且无法预取，这叫指针追逐（pointer chasing）。节点越多、元素越小，链表越吃亏。

`std::vector` 是三个字段：指针、size、capacity，元素连续存放；push_back 在容量满时按倍数扩容，均摊 O(1)。它的遍历是一条直线，缓存行利用率接近百分之百。这就是为什么绝大多数场景下 vector 比 list 快，即使理论复杂度更差。

再补一个容易忽略的算术。假设 Row 是 96 字节，遍历时只读其中的 id 字段（4 字节）。每次取一条记录要搬 64 字节的缓存行，实际只用到 4 字节，利用率不到百分之七；L1 只有几十 KB，几万条记录一路刷过去，几乎每次都在等主存。把热字段单独拆成一个数组（SoA），同样一次缓存行能装十六个 id，这就是三倍差距的来源。

再说移动语义。先纠正一个说法：`std::move(x)` **不移动任何东西**，它等价于把表达式转成右值（xvalue），让重载决议去选移动构造或移动赋值。真正搬东西的是移动构造：对 vector 来说就是把三个字段拷过去、把源置空，O(1)，完全不碰元素。

RVO 和 NRVO 是另一条线。C++17 起，用纯右值初始化对象时复制消除是**强制**的：`return Buffer(1024);` 或者用函数返回值初始化变量，那个临时对象直接构造在目标存储上，即使拷贝构造有副作用也不会被调用。NRVO 指返回具名局部变量时的消除，标准允许但不强制，主流编译器在 -O1 以上都会做。关键点在这里：`return std::move(local);` 把 local 变成 xvalue，**NRVO 的前提（操作数是具名变量）就不成立了**，于是退化成一次移动构造。这就是加了 move 反而多一次移动的全部原因。它不会慢很多，因为移动是 O(1)，但它是纯负收益。

实际代码里移动语义最常见的落点是容器操作：`v.push_back(s)` 拷贝一份，`v.push_back(std::move(s))` 把 s 的堆缓冲交出去；`emplace_back(args...)` 更进一步，直接在 vector 的存储上构造，连临时对象都不产生。三者的差别在 string、vector 这类持有堆内存的元素上是数量级的，对 int 没有意义。

## 三、代码逐行

```bash
c++ -std=c++17 -O2 -DNDEBUG c08_demo.cpp -o c08_demo
c++ -std=c++17 -O0 c08_demo.cpp -o c08_demo_dbg
```

1. `explicit Buffer(std::size_t n) : data(n, 7) {}` —— 成员在初始化列表里直接构造，不是先默认构造再赋值；explicit 挡住 `Buffer b = 1024;` 这种隐式转换。
2. `Buffer(Buffer &&o) noexcept : data(std::move(o.data)) { ++moves; }` —— 移动构造偷走 vector 的堆指针。noexcept 不是装饰：vector 扩容时，只有当元素的移动构造声明了 noexcept，它才会用移动；否则为了保证强异常安全（扩容失败要能回滚），它宁可退回复制。
3. `Buffer make_nrvo(void) { Buffer b(1024); return b; }` —— 返回具名局部变量，主流编译器都会让 NRVO 生效，拷贝零次、移动零次。这三行是什么都不做的最优写法。
4. `Buffer make_move(void) { Buffer b(1024); return std::move(b); }` —— 同一份代码只多了 std::move，NRVO 失效，发生一次移动。基准里 moves=1 就是它贡献的。
5. `Buffer make_prvalue(void) { return Buffer(1024); }` —— C++17 强制消除，零次移动；这条在 -O0 下也成立，因为它由语言规则保证，不靠优化器。
6. `for (const auto &v : s) acc += v;` —— 对 vector 是顺序读，对 list 是逐节点追指针；const& 避免元素拷贝，泛型代码里是硬要求（对 int 无所谓，对 Row 就是几万次拷贝）。
7. 计时只包住 `sum()`，不包 `std::list` 的构造 —— 二十万个节点的构造本身就是二十万次分配，算进去你测到的是分配器而不是遍历。测量必须只包含要比较的那一段。


## 完整示例代码

```cpp
// c08_demo.cpp — 移动语义计数 + vector/list 遍历对比（C++17）
// 构建：
//   c++ -std=c++17 -O2 -DNDEBUG c08_demo.cpp -o c08_demo
//   c++ -std=c++17 -O0 c08_demo.cpp -o c08_demo_dbg
// 运行：./c08_demo
// 预期（GCC、Clang、MSVC 在 -O0 下也会做 NRVO；标准不强制，若你的编译器不做则 copies=1）：
//   copies=0 moves=1
//   sizes=1024 1024 1024
//   耗时随机器变化，vector 通常比 list 快 5 到 15 倍；ratio 那一行会浮动
#include <chrono>
#include <cstddef>
#include <cstdio>
#include <list>
#include <utility>
#include <vector>

struct Buffer {
    static int copies;
    static int moves;

    std::vector<int> data;

    explicit Buffer(std::size_t n) : data(n, 7) {}
    Buffer(const Buffer &o) : data(o.data) { ++copies; }
    Buffer(Buffer &&o) noexcept : data(std::move(o.data)) { ++moves; }
    Buffer &operator=(const Buffer &) = default;
    Buffer &operator=(Buffer &&) noexcept = default;
};

int Buffer::copies = 0;
int Buffer::moves  = 0;

Buffer make_nrvo(void) { Buffer b(1024); return b; }             // NRVO：0 拷贝 0 移动
Buffer make_move(void) { Buffer b(1024); return std::move(b); }  // 禁用 NRVO：1 次移动
Buffer make_prvalue(void) { return Buffer(1024); }               // C++17 强制消除：0 次

template <class Seq>
long long sum(const Seq &s)
{
    long long acc = 0;
    for (const auto &v : s) {
        acc += v;
    }
    return acc;
}

int main(void)
{
    Buffer a = make_nrvo();
    Buffer b = make_move();
    Buffer c = make_prvalue();
    std::printf("copies=%d moves=%d\n", Buffer::copies, Buffer::moves);
    std::printf("sizes=%zu %zu %zu\n", a.data.size(), b.data.size(), c.data.size());

    constexpr std::size_t N = 200000;
    std::vector<int> vec(N);
    for (std::size_t i = 0; i < N; ++i) {
        vec[i] = static_cast<int>(i);
    }
    std::list<int> lst(vec.begin(), vec.end());  // 计时之外：20 万次节点分配

    const auto t0 = std::chrono::steady_clock::now();
    volatile long long s1 = sum(vec);            // volatile：防止整个循环被优化掉
    const auto t1 = std::chrono::steady_clock::now();
    volatile long long s2 = sum(lst);
    const auto t2 = std::chrono::steady_clock::now();

    auto us = [](std::chrono::steady_clock::duration d) {
        return std::chrono::duration<double, std::micro>(d).count();
    };
    std::printf("vector: %.1f us (sum=%lld)\n", us(t1 - t0), static_cast<long long>(s1));
    std::printf("list:   %.1f us (sum=%lld)\n", us(t2 - t1), static_cast<long long>(s2));
    std::printf("ratio:  %.1fx\n", us(t2 - t1) / us(t1 - t0));
    return 0;
}
```

## 四、三个常见误区

### 误区一：std::move 会把对象搬走

现象：`auto s = std::move(str);` 之后继续用 str，有时正常、有时得到空串。

为什么错：move 只做类型转换，真正的搬运在移动构造或移动赋值里。搬完之后源对象处于有效但未指定（valid but unspecified）状态，标准不保证它是空的，只保证可以安全析构和重新赋值。对 const 对象 move 得到的是 const 右值引用，重载决议仍然选拷贝构造，于是静默退化成拷贝。

正确做法：把 move 当成我承诺不再需要这个值的标记，只在确实要交出所有权时写；不要在 return 局部变量时写，不要对 const 对象写。

### 误区二：链表插入 O(1)，所以数据量大时更快

现象：把 vector 换成 list，插入没见快多少，遍历慢了十几倍。

为什么错：插入 O(1) 的前提是你**已经持有插入位置的迭代器**；按值查找仍然是 O(n)。而且每个节点一次分配（分配器还可能加锁）、内存不连续、缓存行利用率低。元素越大、插入删除越少，list 越亏。

正确做法：默认选 vector；需要按 key 查找用 unordered_map（哈希）或 map（有序）；只有元素很大、频繁在中间插入删除、并且已经持有迭代器这三条同时成立，才考虑 list。

### 误区三：跑一次 chrono 就是基准测试

现象：同一份代码跑两次，一次 35 毫秒一次 90 毫秒，于是认定这次改动让性能退化了。

为什么错：单次测量混入了 CPU 频率调节、缓存冷热、其他进程和首次缺页。第一次跑必然更慢，因为页还没映射、指令缓存还没热、分配器还没长起来。

正确做法：固定 `-O2 -DNDEBUG`，至少预热一轮，重复五到十次取中位数或最小值；用 perf stat 看 cycles、cache-misses、branch-misses，确认变化来自缓存而不是噪声；对比时只改一个变量。

还有一个更隐蔽的版本：编译器可能把整个求和循环优化掉，或者把多次调用合并，于是你测到的是空循环。基准代码里要有真实副作用（累加到 volatile、或者把结果输出），并确认反汇编里那段循环仍然存在。

## 五、边界与代价

- 优化顺序不能颠倒：先算法与数据结构，再内存布局，最后才是指令级微调。把平方复杂度改成 n log n 的收益，远大于把 35 毫秒压到 30 毫秒。
- 缓存友好的布局（AoS 拆成 SoA、分块处理）会明显牺牲可读性和接口的自然度：`struct { x[], y[] }` 让取一个点变成两次索引，封装边界要重画。只在 perf 证明的热点路径上做。
- 移动语义不是免费的午餐：每个移动构造都要维护，移动后对象处于未指定状态，容易被误用；对小对象（几个 int）移动和拷贝成本一样，写它纯属增加维护面。优先 Rule of 0，让成员自己管好自己，编译器生成的版本通常就是对的。
- 对象池和自定义分配器适合大量同尺寸、生命周期一致的对象；不适合变长对象，也不适合长短期混杂，因为池会被长期对象卡住，内存无法归还给系统。它还会让 Sanitizer 的调用栈变难读。
- 还有一条纪律：没有 profile 数据就不动手。先跑 perf record 看热点落在哪个函数，再决定是换容器、改布局还是减少分配；凭直觉改布局，最常见的结局是把可读性换掉、性能却没动。
- 反例：给一个只有三个 int 的配置结构体写移动构造；给每秒调用两次的函数做 SoA 重构；为了减少拷贝给所有返回加 std::move。这三件事都只增加复杂度。

## 六、动手任务

1. 编译两份（-O2 与 -O0），各跑五次，记录 copies、moves 和两个耗时。`make_prvalue` 那一行由语言规则保证零移动，任何优化级别都一样；NRVO 只是标准允许而非强制，记录它在你所用编译器上的实际行为。
2. 把 `make_nrvo` 改成 `return std::move(b);`，重新编译，观察 moves 是否变成 2。再加 `-Wpessimizing-move`（GCC、Clang 支持）看编译器是否直接警告。
3. 把 N 从二十万改成两百万，重跑，记录 vector 与 list 的耗时比值。在 Linux 上用 `perf stat -e cache-misses,cycles ./c08_demo` 对比两者的 cache-misses；Windows 上没有 perf，改看耗时趋势。
4. 把 `std::list<int>` 换成 `std::deque<int>`，解释为什么耗时回到和 vector 同一量级（分段连续，块内仍可预取）。

## 七、一句话总结

- 复杂度相同不等于速度相同：缓存行 64 字节，顺序访问能预取，链表只能一次次等主存。
- 默认用 vector；list 只在元素大、中间增删频繁、且已持迭代器时才有理由。
- std::move 只是类型转换，不搬运数据；搬运发生在移动构造里。
- `return std::move(local)` 会禁用 NRVO，是纯负收益；直接 `return local;`。
- 性能结论必须来自预热、多次测量和硬件计数器，单次 chrono 只能当噪声。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/c)
- 🧭 章节导航：[← 上一篇：07 · 内存 bug 排查：段错误与内存泄漏](/blog/posts/c-roadmap-07-memory-bug-debugging/) ｜ [路线目录](/blog/c-roadmap/) ｜ [下一篇：09 · 工程化：CMake、测试与跨平台 →](/blog/posts/c-roadmap-09-cmake-and-testing/)
