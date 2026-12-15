---
title: "10 · 未定义行为与可移植性：编译器为什么敢删掉你的检查"
published: 2026-12-10T14:00:00+08:00
description: "某次迭代把一个有序数组的二分查找从测试环境搬到线上，数据量变大之后，服务在凌晨开始随机崩溃。代码本身只有一行值得怀疑："
tags: ["C/C++", "精通", "学习路线"]
category: "C/C++学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[C / C++ 系统与内存实战](/blog/c-roadmap/) · 阶段 4（精通）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/c)。

## 一、先看一个会出事的场景

某次迭代把一个有序数组的二分查找从测试环境搬到线上，数据量变大之后，服务在凌晨开始随机崩溃。代码本身只有一行值得怀疑：

```c
int mid = (lo + hi) / 2;   /* lo、hi 都接近 INT_MAX 时，lo + hi 已经溢出 */
```

开发者第一反应是「溢出了大不了回绕成负数，最多查错一次」。但这里的 `lo + hi` 是有符号加法，结果超出 `int` 范围属于未定义行为（undefined behavior，下文简称 UB），编译器没有义务按补码回绕。在 `-O2` 下它可以把溢出后的值当作不存在，把 `mid` 的符号推断成「必定非负」，进而删掉下面对负下标的检查，最后 `a[mid]` 落在一段完全无关的内存上。于是现象不是「查不到」，而是段错误。

第二段代码更能说明问题：

```c
int deref(int *p) {
    int v = *p;          /* 这里已经解引用 */
    return p ? v : 0;    /* 于是编译器推断 p 一定非空 */
}
```

编译器看到 `*p` 时就已经假定 `p` 不为空——否则程序在上一行就已经是 UB，而 UB 之后的任何代码都没有意义。所以它把三元表达式折叠成 `return v;`。调用方传 `NULL` 时不再得到 0，而是直接崩。这个崩溃不是编译器「优化错了」，而是标准允许它这么做。

第三个现象是「检查被吃掉」：

```c
if (x + 1 < x) {  /* 想检测有符号溢出 */
    puts("overflow");
}
```

用 `cc -O2` 编译，整段分支经常直接消失，因为「`x + 1` 溢出」被假定不会发生，于是 `x + 1 < x` 恒假。加 `-Wall` 有时会提示这个比较恒为假，但很多时候你只看到行为变了。

这三件事的共同点：Debug 构建对、Release 构建错；本机对、CI 错；加一行 `printf` 就「好了」。因为它们依赖的不是代码，而是这次编译时优化器做出的选择。

## 二、原理：它到底怎么运作

标准对 UB 的措辞是「no requirements」：一旦执行到，整个程序的行为都不再有保证，包括 UB 之前已经打印出来的输出。注意它和另外两个概念的区别。实现定义行为（implementation-defined）有确定的合法结果集合，只是由实现选一个并写进文档，例如 `char` 是否有符号、`int` 多少位；未指定行为（unspecified）也不唯一，但仍在合法集合内，例如函数实参的求值顺序。UB 是第三个档次：不在合法集合里，结果随便。

优化器之所以敢动手，是因为它在中间表示上给运算打了标记。LLVM 把「不会溢出」的加法标成 `nsw`（no signed wrap）、把「不会越界」的指针运算标成 `inbounds`。有了这些标记，它就能做代数变换：把 `x + 1 > x` 化简为真，把循环归纳变量改写成闭式，把「不可能发生」的检查分支判定为不可达并整段删除。这不是编译器在钻空子，而是 C 和 C++ 的性能模型本身：语言把「不产生 UB」的责任交给程序员，换来优化器不必为每种边界都保留运行时检查。

最高频的来源就那么几类：有符号整数溢出；数组越界或指针算术越出同一数组对象（`p + 1` 最多只能指到数组尾后一位）；读取未初始化的自动变量（值不确定，读它就是 UB，`unsigned char` 有一点点豁免）；严格别名违规，用 `float *` 去读一个 `int` 对象；解引用空指针或已释放的指针；有符号左移溢出、除以零；以及同一表达式中对同一对象多次写而没有序列点。

还有一类不是 UB、但同样会让人算错的东西：整型提升与常规算术转换。`int` 和 `unsigned` 混算时 `int` 会被转成 `unsigned`，所以 `-1 < 1u` 是假，`for (int i = 0; i < v.size(); ++i)` 里 `i` 与无符号的 `size()` 比较时负值会变成巨大的正数。这些规则定义良好，只是反直觉，和 UB 要分开记：前者可以靠 `-Wsign-compare` 提前发现，后者必须靠工具在运行时抓。

把 UB 变成可见错误的手段是 Sanitizer。`-fsanitize=undefined` 会在可能出问题的运算前插入检查，命中时打印 `runtime error: signed integer overflow: 2147483647 + 1 cannot be represented in type 'int'` 并以非零码退出；`-fsanitize=address` 负责越界、use-after-free 与重复释放。再配合 `-Wall -Wextra -Wconversion`，大部分低级错误在编译期就能拦下。前提是这些路径真的被执行过：Sanitizer 不是静态证明，它只检查跑到的代码。

## 三、代码逐行

下面这个文件把四类常见的边界都写成「先判断、再运算」的形式，可以直接用 `cc -std=c11 -O2 -Wall -Wextra -fsanitize=undefined` 编译运行。

```c
/* ub.c —— 编译：cc -std=c11 -O2 -Wall -Wextra -fsanitize=undefined ub.c -o ub */
#include <limits.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

/* 1. 饱和加法：先判边界，绝不执行会溢出的加法 */
static int sat_add(int a, int b)
{
    if (b > 0 && a > INT_MAX - b) return INT_MAX;
    if (b < 0 && a < INT_MIN - b) return INT_MIN;
    return a + b;
}

/* 2. 无符号回绕是定义良好的，正好用来做哈希 */
static uint32_t fnv1a(const char *s)
{
    uint32_t h = 2166136261u;
    for (; *s; ++s) {
        h ^= (unsigned char)*s;
        h *= 16777619u;
    }
    return h;
}

/* 3. 用 memcpy 观察对象表示，而不是 *(uint32_t *)&f */
static uint32_t bits_of(float f)
{
    uint32_t u;
    memcpy(&u, &f, sizeof u);
    return u;
}

/* 4. 位移前先检查位宽 */
static uint32_t mask_low(unsigned n)
{
    if (n >= 32) return UINT32_MAX;
    return (1u << n) - 1u;
}

int main(void)
{
    printf("%d %d %d\n", sat_add(INT_MAX, 1), sat_add(INT_MIN, -1), sat_add(2, 3));
    printf("%08x\n", (unsigned)fnv1a("notelab"));
    printf("%08x\n", (unsigned)bits_of(1.0f));
    printf("%08x %08x\n", (unsigned)mask_low(8), (unsigned)mask_low(40));
    return 0;
}
/* 输出：
   2147483647 -2147483648 5
   066f762c
   3f800000
   000000ff ffffffff */
```

第一行 `if (b > 0 && a > INT_MAX - b)`：先按 `b` 的符号分方向，再判断边界。所有参与运算的值都在可表示范围内，`INT_MAX - b` 不会溢出。如果写成 `if (a + b > INT_MAX)`，检查和被检查的是同一次加法，检查本身就已经是 UB，工具都抓不到「意图」。

第二行 `return a + b;` 只有在两个分支都没触发时才执行，此时加法数学上一定不溢出。这个顺序不能反：先算后查是无效的，先查后算才成立。

`h *= 16777619u;` 依赖的是无符号整数的模运算：溢出按 2 的 32 次方回绕，标准明确保证，FNV 哈希的正确性就建立在这条保证上。把 `h` 换成 `int`，同样的代码就是 UB，`-O2` 下结果可能与 `-O0` 不同。

`h ^= (unsigned char)*s;` 里的强制转换不能省。`char` 在 x86 Linux 上是有符号的，遇到大于等于 0x80 的字节会符号扩展成负数，异或进 `uint32_t` 后得到不同的哈希值。同一份 UTF-8 数据在 x86 与 ARM 上算出两个哈希，是典型的可移植性事故。

`memcpy(&u, &f, sizeof u);` 是标准认可的「按字节观察对象表示」的通道，也是唯一能安全做类型双关的写法。现代编译器会把它优化成一条寄存器移动，成本为零；而 `*(uint32_t *)&f` 违反严格别名规则，`-O2` 下可能读到过期值。

`if (n >= 32) return UINT32_MAX;` 挡的是移位位数不小于类型宽度，`1u << 32` 是 UB，在 x86 上硬件会把移位量按 32 取模得到一个看似合理的 1，在 ARM 上则可能得到 0，这种「两台机器结果不同」最难查。

最后一行 `printf("%08x", (unsigned)fnv1a(...))`：`%x` 要求的是 `unsigned int`，`uint32_t` 在多数平台正好是它，显式转换是为了在任何平台上都不依赖默认实参提升的细节，属于花零成本买确定性。


## 完整示例代码

```c
/* ub.c —— 未定义行为与可移植性：先判边界，再运算
 * 编译：cc -std=c11 -O2 -Wall -Wextra -fsanitize=undefined,address ub.c -o ub
 *   或：clang -std=c11 -O2 -Wall -Wextra -fsanitize=undefined,address ub.c -o ub
 * 去掉 -fsanitize 即为发布构建；加 -DNDEBUG 也不影响本文件的正确性。
 */
#include <limits.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

/* 饱和加法：任何时刻都不执行会溢出的加法 */
static int sat_add(int a, int b)
{
    if (b > 0 && a > INT_MAX - b) return INT_MAX;   /* 正溢出边界 */
    if (b < 0 && a < INT_MIN - b) return INT_MIN;   /* 负溢出边界 */
    return a + b;                                   /* 到这里数学上一定可表示 */
}

/* FNV-1a 32 位：依赖无符号乘法的模 2^32 回绕（标准保证） */
static uint32_t fnv1a(const char *s)
{
    uint32_t h = 2166136261u;
    for (; *s; ++s) {
        h ^= (unsigned char)*s;   /* 不转 unsigned char 会符号扩展，跨平台结果不同 */
        h *= 16777619u;           /* 换成 int 就是 UB */
    }
    return h;
}

/* 按字节观察 float 的对象表示：memcpy 是标准认可的通道 */
static uint32_t bits_of(float f)
{
    uint32_t u;
    memcpy(&u, &f, sizeof u);    /* 优化后就是一条寄存器移动 */
    return u;
}

/* 低位掩码：移位位数必须先检查，1u << 32 是 UB */
static uint32_t mask_low(unsigned n)
{
    if (n >= 32) return UINT32_MAX;
    return (1u << n) - 1u;
}

/* 无符号版本的「加一并检测回绕」，用于对比：这里回绕是合法行为 */
static unsigned uadd_wrap(unsigned a, unsigned b)
{
    return a + b;                /* 模 2^32，可以放心依赖 */
}

int main(void)
{
    printf("sat: %d %d %d\n",
           sat_add(INT_MAX, 1),        /* 2147483647 */
           sat_add(INT_MIN, -1),       /* -2147483648 */
           sat_add(2, 3));             /* 5 */

    printf("fnv1a(notelab)=%08x\n", (unsigned)fnv1a("notelab"));   /* 066f762c */
    printf("bits(1.0f)=%08x\n", (unsigned)bits_of(1.0f));          /* 3f800000 */

    printf("mask(8)=%08x mask(40)=%08x\n",
           (unsigned)mask_low(8),      /* 000000ff */
           (unsigned)mask_low(40));    /* ffffffff */

    printf("wrap=%u\n", uadd_wrap(UINT_MAX, 1u));                  /* 0 */
    return 0;
}
```

## 四、三个常见误区

### 误区一：本机跑通了，说明代码是对的

现象：同一份代码在开发机上跑一年没事，换 CI 的编译器或开 `-O2` 就出错。为什么错：你验证的是「这一版编译器这一次的选择」，不是标准。UB 的实现自由度大到可以今天删分支、明天生成陷阱指令。正确做法是把 Sanitizer 构建加进 CI，并且在不同优化级别下各跑一次测试。

### 误区二：UB 只在执行到那一行时才发作

现象：有人认为「只要输入不会触发溢出，那个溢出分支就是死代码，无所谓」。为什么错：优化器会基于「UB 不会发生」重写它上游的代码，可能把循环改成无限循环、把后面的检查删掉，甚至让 UB 之前的输出都不出现。正确做法是把 UB 当成「整段函数都不可信」来处理，而不是「那一行有问题」。

### 误区三：全局加 `-fwrapv -fno-strict-aliasing` 就安全了

现象：团队为了「稳定」在构建脚本里全局关掉这两类优化。为什么错：这相当于换了一门语言方言，只对当前编译器成立，代价是循环归纳变量优化、别名优化等一整类优化失效；更关键的是它掩盖了真正的问题——你依然不知道哪一行会溢出，只是让它安静地回绕。正确做法是在输入边界处显式检查，只在确有需要的翻译单元上局部关闭优化。

## 五、边界与代价

Sanitizer 不是免费的：ASan 通常让程序慢 2 倍左右、内存占用翻倍甚至更多，UBSan 便宜一些但同样插入分支，两者都不该进发布构建。它们还只覆盖执行到的路径，一次「Sanitizer 全绿」的测试不能证明没有 UB，只能证明这批用例没踩到。

严格别名优化在数值计算里收益明显，全局关掉会让一部分热循环失去向量化机会，具体幅度依代码而定，但不该作为默认选项。反过来，逐元素做饱和检查也有成本：分支可预测时几乎免费，在每帧百万次的内层循环里则会明显拖慢。合适的做法是外层校验一次长度与范围，内层走不检查的快路径。

反例：给一个启动时读一次配置的函数加满边界检查完全没问题，但如果在一个向量加法内核里逐元素判断 `INT_MAX`，性能会塌，而正确做法是调用方在进入内核前一次性验证长度与取值范围。判断标准是「这段代码被调用多少次」和「坏数据从哪来」，而不是「检查越多越安全」。

## 六、动手任务

写一个可移植的乘法溢出检测 `int mul_overflow(int a, int b, int *out)`：不允许真正执行 `a * b`，可表示时写入结果并返回 0，否则返回 -1。要求不用 `__builtin_mul_overflow`，只用 `INT_MAX / INT_MIN` 与符号判断实现。

用这张表验证：`(2,3)` 得到 `0:6`，`(INT_MAX,2)` 得到 `-1`，`(INT_MIN,-1)` 得到 `-1`，`(0,INT_MIN)` 得到 `0:0`，`(-7,6)` 得到 `0:-42`。再写一个对照版本，函数体直接 `*out = a * b; return 0;`，用 `-fsanitize=undefined` 编译，确认它在 `(INT_MAX,2)` 上打印 `runtime error: signed integer overflow` 并以非零码退出。两个版本行为一致才算做对；把你的 `mul_overflow` 也接上 Sanitizer 跑一遍，确认零报告。

## 七、一句话总结

- UB 不是「结果不可预测」，而是标准不给任何保证，优化器可以据此删掉整段代码。
- 有符号溢出、越界、未初始化读、严格别名是四个最高频来源；无符号回绕是合法的，别一起禁。
- 检查必须在运算之前，先算后查等于没查。
- `-fwrapv` 是改语言语义的止痛药，边界检查才是解法。
- Sanitizer 把隐形 UB 变成可复现的报错，但它只检查跑到的路径。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/c)
- 🧭 章节导航：[← 上一篇：09 · 工程化：CMake、测试与跨平台](/blog/posts/c-roadmap-09-cmake-and-testing/) ｜ [路线目录](/blog/c-roadmap/) ｜ [下一篇：11 · 并发与内存模型：数据竞争、原子操作与可见性 →](/blog/posts/c-roadmap-11-concurrency-memory-model/)
