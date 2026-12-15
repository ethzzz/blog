---
title: "04 · 结构体与内存布局：对齐、填充与缓存行"
published: 2026-12-10T11:00:00+08:00
description: "一个采集服务把每条样本写进管道，下游按「同样的结构体定义」读回来。换了一台机器重新编译之后，采到的数值全变成了天文数字：时间戳多了几位，序号永远是零。两边的代码一个字都没改。"
tags: ["C/C++", "进阶", "学习路线"]
category: "C/C++学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[C / C++ 系统与内存实战](/blog/c-roadmap/) · 阶段 2（进阶）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/c)。

## 一、先看一个会出事的场景

一个采集服务把每条样本写进管道，下游按「同样的结构体定义」读回来。换了一台机器重新编译之后，采到的数值全变成了天文数字：时间戳多了几位，序号永远是零。两边的代码一个字都没改。

结构体长这样：

```c
struct Sample {
    uint8_t  kind;    /* 1 字节 */
    uint32_t dev_id;  /* 4 字节 */
    uint8_t  flags;   /* 1 字节 */
    uint64_t ts;      /* 8 字节 */
};
```

字段加起来 1 + 4 + 1 + 8 = 14，可 `sizeof(struct Sample)` 是 24。中间多出来的 10 个字节不是垃圾，是编译器按对齐要求插进去的填充（padding）。如果下游按「14 字节紧凑排列」去解析——比如那份协议文档是另一个人手写的——每个字段的起点都错了，读出来当然全是乱码。这个错误不报错、不崩溃，只让数据静默变形，排查时最费时间。

第二个场景更隐蔽。一个结构体里放着两个被两个线程分别更新的计数器：

```c
struct Counters {
    uint64_t hits;    /* 线程 A 只写它 */
    uint64_t misses;  /* 线程 B 只写它 */
};
```

两个线程没有任何数据竞争，逻辑上完全独立，压测时吞吐却只有单线程的六成。因为这两个字段落在同一条 64 字节缓存行里：线程 A 写 hits 会让线程 B 手里的整行缓存失效，反过来也一样，这行缓存就在两颗核之间来回搬，每次写都变成一次总线事务。这叫伪共享（false sharing），是内存布局问题，不是锁的问题，加多少把锁都没用。

第三类事故发生在读代码的时候：`sizeof` 被当成字段之和去算缓冲区长度、算数组步长、算序列化偏移。这类 bug 的共同点是写的时候看着完全正确，错在编译器在你没写的地方做了事。

## 二、原理：地址必须是某个数的倍数

对齐只需要一句话说清：**一个对象的地址必须是它对齐值的整数倍**。`uint32_t` 的对齐值是 4，地址只能是 0、4、8、12……；`uint64_t` 是 8。编译器在结构体里排字段时必须保证每个字段的偏移满足它自己的对齐要求，于是在字段之间插入若干字节填充。结构体整体的对齐值等于最大成员的对齐值，`sizeof` 再向上取整到这个值的倍数。两条规则合起来，就解释了 14 变成 24。

为什么非这样不可？因为内存不是按字节搬的，是按字和缓存行搬的。CPU 读一个 4 字节整数，最省事的是从 4 的倍数地址一次取走；地址不对齐就要跨两个对齐单元，取两次再拼起来，慢，而且在 ARM 上可能直接触发异常。编译器用空间换这个确定性，代价就是填充。

由此可以推出几个能直接用的结论。

1. 结构体大小 = 最后一个字段结束的位置向上取整到对齐值，所以字段顺序会影响大小。
2. 把对齐值大的字段排前面、小的排后面，填充最少。上面那个结构体改成 `uint64_t ts; uint32_t dev_id; uint8_t kind; uint8_t flags;` 就只要 16 字节。
3. `offsetof(struct S, field)` 给的是字节偏移，`sizeof` 给的是整体大小，两者都不是字段之和。
4. 填充字节的内容是**未指定的**：`malloc` 出来是脏的，`memcpy` 会连填充一起复制，逐字段赋值不会碰填充。所以「同样的值、不同的填充」是完全正常的状态。

再说缓存行。x86-64 和主流 ARM 的缓存行是 64 字节，缓存一致性协议以行为单位授权写入。同一行里只要两个核各写各的字节，这行就在两个核之间来回迁移，谁写谁把对方踢掉，这就是伪共享。对策是把两个热字段用 `_Alignas(64)` 顶到不同行，或者干脆拆成两个结构体；代价是内存占用成倍增加，所以只在真正的热点上做。

最后是 union 和位域这两个省空间的工具。union 的所有成员共享同一块内存，大小取最大成员再按对齐取整；用一个成员写、用另一个成员读叫类型双关（type punning）。C 标准把它归为实现定义，C++ 里除少数例外是未定义行为。想按位看一个浮点数，正确做法是 `memcpy` 到一个整数再打印，C++20 起可以用 `std::bit_cast`。位域的布局——谁占高位、能不能跨存储单元、`int` 位域有没有符号——同样是实现定义的，它只适合同一个编译器编出来的同一份代码内部使用，绝不能当协议字段。

## 三、代码逐行

同样四个字段，只改顺序，大小差 8 字节：

```c
struct Bad  { uint8_t a; uint32_t b; uint8_t c; uint64_t d; };  /* sizeof = 24 */
struct Good { uint64_t d; uint32_t b; uint8_t a; uint8_t c; };  /* sizeof = 16 */

/* 下面两行在编译期就能验证，谁改坏了布局就编不过 */
_Static_assert(offsetof(struct Bad, d) == 16, "Bad 里 d 的偏移变了");
_Static_assert(sizeof(struct Good) == 16, "Good 必须是 16 字节");
```

1. `struct Bad` 的字段顺序就是内存顺序。`a` 占偏移 0 的 1 字节，`b` 要求 4 对齐，所以 a 后面补 3 字节，b 落在偏移 4。
2. `c` 落在偏移 8，接下来 `d` 要求 8 对齐，只能从 16 开始，中间又补 7 字节。于是 1+3+4+1+7+8 = 24。那 10 个填充字节一个字段都没装。
3. `struct Good` 字段一个没少，只是把 `d` 提到最前：`d` 在 0，`b` 在 8，`a` 在 12，`c` 在 13，用到 14 字节，再向上取整到 8 的倍数得到 16。省下的 8 字节就是白捡的。
4. `offsetof(struct Bad, d)` 的结果是 16 而不是 1+4+1=6，差的正好是填充。写序列化代码时用 `offsetof` 算偏移，比手数字段宽度可靠。
5. `_Static_assert` 把「布局长什么样」变成编译期契约。删掉它，字段顺序被人调换也不会报警，只会在某天解析二进制时出错；留着它，改动当场编不过。C++17 里写成 `static_assert(..., "...")`。
6. 如果加上 `#pragma pack(push, 1)`，`sizeof` 会变成 14，`d` 的偏移变成 6。省了 10 字节，代价是每次读写 `d` 都可能跨缓存行，在要求对齐的架构上直接 fault。
7. `#pragma pack(pop)` 必须和 push 配对。只写 push 不写 pop，后面所有结构体都被压紧，bug 出现在离现场很远的地方。
8. 取地址也有约束：位域不能取地址，`&s.bitfield` 编不过；`pack(1)` 结构体里的字段取地址拿到的是未对齐指针，传给要求对齐的函数是隐患。


## 完整示例代码

```c
/* c-04：对齐、填充、位域与布局验证（C11）
 *
 * 编译运行：
 *   cc -std=c11 -Wall -Wextra -O2 c04.c -o c04 && ./c04
 * 说明：下面的尺寸基于 x86-64 / wasm32 的 LP64 与 ILP32 布局，
 *       只用到固定宽度整数，不含指针，所以两种平台结果一致。
 */
#include <stdalign.h>   /* alignof 宏；_Alignas 是 C11 关键字 */
#include <stddef.h>     /* offsetof */
#include <stdint.h>
#include <stdio.h>
#include <string.h>     /* memset / memcmp / memcpy */

/* 1) 直觉写法：小字段夹在大字段中间，填充最多 */
struct BadOrder {
    uint8_t  ver;
    uint32_t seq;
    uint8_t  flags;
    uint64_t ts;
};

/* 2) 按对齐值从大到小排：同样四个字段，少 8 字节 */
struct GoodOrder {
    uint64_t ts;
    uint32_t seq;
    uint8_t  ver;
    uint8_t  flags;
};

/* 3) 去掉填充：省空间，但字段未对齐 */
#pragma pack(push, 1)
struct Packed {
    uint8_t  ver;
    uint32_t seq;
    uint8_t  flags;
    uint64_t ts;
};
#pragma pack(pop)

/* 4) 缓存行隔离：两个热字段各占一条 64 字节缓存行，避免伪共享 */
struct PaddedCounters {
    _Alignas(64) uint64_t hits;
    _Alignas(64) uint64_t misses;
};

/* 5) 联合体：所有成员共享首地址，大小取最大成员 */
union Word {
    uint64_t u64;
    uint32_t u32[2];
    uint8_t  bytes[8];
};

/* 6) 编译期契约：布局一旦被改，编译就失败，而不是等线上解析错 */
_Static_assert(offsetof(struct BadOrder, seq) == 4, "seq 偏移变了，别动字段顺序");
_Static_assert(offsetof(struct BadOrder, ts) == 16, "ts 偏移变了，填充规则也变了");
_Static_assert(sizeof(struct GoodOrder) == 16, "GoodOrder 应当只占 16 字节");
_Static_assert(sizeof(struct Packed) == 14, "pack(1) 之后应当没有填充");
_Static_assert(sizeof(struct PaddedCounters) == 128, "两个字段各占一行");

/* 打印一个结构体的布局：字段名、偏移、大小 */
#define SHOW_FIELD(T, f) \
    printf("  %-6s offset=%-3zu size=%zu\n", #f, offsetof(T, f), sizeof(((T *)0)->f))

int main(void) {
    printf("BadOrder  sizeof=%zu align=%zu\n",
           sizeof(struct BadOrder), alignof(struct BadOrder));
    SHOW_FIELD(struct BadOrder, ver);
    SHOW_FIELD(struct BadOrder, seq);
    SHOW_FIELD(struct BadOrder, flags);
    SHOW_FIELD(struct BadOrder, ts);

    printf("GoodOrder sizeof=%zu align=%zu\n",
           sizeof(struct GoodOrder), alignof(struct GoodOrder));
    SHOW_FIELD(struct GoodOrder, ts);
    SHOW_FIELD(struct GoodOrder, seq);

    printf("Packed    sizeof=%zu align=%zu\n",
           sizeof(struct Packed), alignof(struct Packed));
    SHOW_FIELD(struct Packed, ts);       /* 偏移 6：未对齐 */

    printf("PaddedCounters sizeof=%zu（每字段独占 64 字节）\n",
           sizeof(struct PaddedCounters));

    /* 7) 填充字节：字段全等，memcmp 仍然不等 */
    struct BadOrder a, b;
    memset(&a, 0xAA, sizeof a);          /* 故意把填充写成 0xAA */
    memset(&b, 0x00, sizeof b);
    a.ver = b.ver = 1;
    a.seq = b.seq = 2;
    a.flags = b.flags = 3;
    a.ts = b.ts = 4;
    printf("字段全等 memcmp!=0 -> %d\n", memcmp(&a, &b, sizeof a) != 0);

    /* 8) 整体 memcpy 会连填充一起复制，所以两边填充相同时 memcmp 才为 0 */
    memcpy(&b, &a, sizeof a);
    printf("memcpy 之后 memcmp -> %d\n", memcmp(&a, &b, sizeof a));

    /* 9) 联合体：写 u64、读字节，结果依赖字节序 */
    union Word w;
    w.u64 = 0x0102030405060708ULL;
    printf("word bytes =");
    for (size_t i = 0; i < sizeof w.bytes; i++) {
        printf(" %02x", (unsigned)w.bytes[i]);
    }
    printf("（小端机器上是 08 07 06 05 04 03 02 01）\n");

    /* 10) 位域：只在本机内部使用，不要取地址、不要假设二进制形态 */
    struct Flags {
        unsigned ready : 1;
        unsigned mode  : 3;
        unsigned retry : 4;
    } fl = {0};
    fl.ready = 1;
    fl.mode  = 5;
    fl.retry = 9;
    printf("flags sizeof=%zu ready=%u mode=%u retry=%u\n",
           sizeof(struct Flags), fl.ready, fl.mode, fl.retry);
    return 0;
}
```

## 四、三个常见误区

### 误区一：`sizeof(struct)` 就是字段大小之和

现象：按 14 字节申请缓冲区，往里 `memcpy` 一个 24 字节的结构体，堆被写坏。原因：填充不属于任何字段，但确实占空间，`sizeof` 报的是含填充的总大小。正确做法是永远用 `sizeof` 而不是自己加，需要紧凑布局时显式重排字段，并用 `_Static_assert` 锁住结果。

### 误区二：用 `memcmp` 判断两个结构体「相等」，或者直接 `fwrite` 结构体当协议

现象：两份配置字段完全一样，`memcmp` 却不等于 0；跨机器传结构体，对端解出来是乱的。原因：填充字节的内容是未指定的，从网络或文件读进来的填充更是任意值；而且字节序、`long` 的宽度、位域布局都随平台变。正确做法是逐字段比较，或者写一对 `encode`/`decode` 函数，把每个字段按固定宽度写进字节缓冲区。

### 误区三：位域能省空间，正好拿来当协议字段

现象：本机测出来 3 字节的包头，换编译器后字段全串位。原因：位域的分配单位、位序、能否跨单元都是实现定义的，标准只保证「同一个实现内部自洽」。正确做法是协议里用固定宽度整数加手写的移位掩码，或者干脆每字段一字节；位域只用于本机内部的状态标记，并且不要对它取地址、不要假设它的二进制形态。

## 五、边界与代价

对齐是拿空间换速度，所以它的代价首先就是内存。一个含 `char` 和 `double` 的小结构体可能膨胀一倍；十万个这样的对象放在数组里，多出来的就是几 MB 和更差的缓存命中率。字段重排几乎总是免费的优化，但 `#pragma pack(1)` 不是：它把代价从内存转移到每次访存，热路径上可能慢一倍以上，原子操作和 SIMD 指令还要求对齐，未对齐可能直接崩溃。

伪共享的对策同样有代价。给每个线程的计数器加 `_Alignas(64)`，十万个计数器就要 6.4MB，而紧凑排列只要 0.8MB；如果这些计数器不常写，加对齐纯属浪费缓存。判断标准是「是否高频写、是否多核同时写」，两个都成立才值得。

反例：一个只在启动时读一次的历史配置文件，有人为了「省内存」把它 `pack(1)`，然后再逐字段访问。省下的是几十字节，付出的是每次读都跨缓存行，还埋下了换架构就崩的隐患。这种场景的正确做法是读进字节缓冲区后逐字段 `memcpy` 到对齐的结构体里，让「紧凑的线格式」和「好用的内存格式」各自独立。

还有一处容易被忽略：`union` 的类型双关在开启严格别名优化（`-O2` 默认带 `-fstrict-aliasing`）时，编译器可以假设两个不同类型的指针不指向同一块内存，从而把你的「双关读法」优化掉。用 `memcpy` 或者 `std::bit_cast` 才是能过优化的写法。

## 六、动手任务

给下面这个结构体做一次布局优化，并证明优化有效：

```c
struct Event {
    uint8_t  type;
    uint64_t timestamp;
    uint16_t code;
    uint8_t  flags;
    uint32_t user_id;
    uint8_t  source;
};
```

要求与验收：

1. 打印每个字段的 `offsetof` 和 `sizeof(struct Event)`，记下优化前的数字（应当是 32：`type` 后补 7 字节、`flags` 后补 1 字节、`source` 后补 7 字节）。
2. 只调整字段顺序，不增删字段、不改类型，把 `sizeof` 压到 24，并把新的偏移写进 `_Static_assert`。
3. 用 `#pragma pack(push, 1)` 再造一个紧凑版本，打印它的 `sizeof`（应当是 17）和每个字段偏移，说明为什么不能把它直接用于高频读写。
4. 写一对 `event_encode` / `event_decode`，把结构体写成 17 字节的大端字节流再读回来，断言每个字段相等。这一步会逼你处理字节序，也是跨平台传输唯一靠谱的做法。

## 七、一句话总结

- 字段偏移必须是其对齐值的倍数，结构体大小向上取整到最大成员的对齐值，所以 `sizeof` 不是字段之和。
- 按对齐值从大到小排字段，通常能白捡 20%–50% 的空间，并用 `_Static_assert` 锁住布局。
- 填充字节内容未指定，`memcmp` 和 `fwrite` 整块结构体都不是可靠的比较或传输手段。
- `#pragma pack(1)` 省空间但制造未对齐访问，热路径、原子操作、跨架构场景都不要用。
- 缓存行是 64 字节，两个核写同一行的不同字段就是伪共享，对策是对齐隔离，代价是内存。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/c)
- 🧭 章节导航：[← 上一篇：03 · C++ 的 RAII：为什么 C++ 能少犯内存错](/blog/posts/c-roadmap-03-cpp-raii/) ｜ [路线目录](/blog/c-roadmap/) ｜ [下一篇：05 · 编译、链接与头文件：从预处理到符号解析 →](/blog/posts/c-roadmap-05-compile-link-and-headers/)
