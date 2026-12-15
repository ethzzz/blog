---
title: "05 · 编译、链接与头文件：从预处理到符号解析"
published: 2026-12-10T11:30:00+08:00
description: "三个报错，几乎每个 C/C++ 项目都会撞上一次："
tags: ["C/C++", "进阶", "学习路线"]
category: "C/C++学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[C / C++ 系统与内存实战](/blog/c-roadmap/) · 阶段 2（进阶）· 预计 48 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/c)。

## 一、先看一个会出事的场景

三个报错，几乎每个 C/C++ 项目都会撞上一次：

```text
undefined reference to `stats_avg'
multiple definition of `g_retries'
```

第一个通常发生在「代码明明写了」的时候：函数定义在 `stats.c` 里，`main.c` 也 `#include` 了 `stats.h`，编译每个文件都没问题，一到链接就找不到。第二个相反，每个文件都能单独编过，连起来链接器说同一个符号有两份定义。

还有一类事故根本不报错。有人改了 `config.h` 里结构体的字段，`make` 只重编了改动过的那个 `.c`，另一个 `.o` 还是旧的。两个翻译单元对同一个结构体的 `sizeof` 理解不同：一个按 24 字节写，一个按 16 字节读，越界写进了相邻对象。程序跑了一周才在某个偶发路径上崩，栈里全是对的代码。

这三件事指向同一条流水线：预处理、编译、汇编、链接。前三个阶段以「一个 `.c` 文件」为单位，彼此不知道对方存在；只有链接器才把一堆 `.o` 拼成一个程序。搞不清这条线，就会在错误的地方找 bug——改代码改一下午，其实只是链接命令里少了一个 `.o`。

## 二、原理：四个阶段与一张符号表

先说流水线，每一步都有确定的产物，这是排查的抓手。

1. **预处理**（`cc -E`，产物 `.i`）：处理以 `#` 开头的行。`#include` 是纯文本插入——把头文件内容原样倒进来；`#define` 做记号替换；`#if` 决定哪段留下；注释被删掉。所以「头文件里放实现」意味着每个包含它的 `.c` 都要重新编译这段实现。
2. **编译**（`cc -S`，产物 `.s`）：一个 `.c` 加上它包含的所有头文件，构成一个翻译单元（translation unit）。这一步做语法分析、类型检查、优化，生成汇编。绝大多数你会看到的报错在这一步。
3. **汇编**（`cc -c`，产物 `.o`）：把汇编翻成机器码，同时生成两张表——符号表（这个文件定义了哪些符号、引用了哪些还没定义的符号）和重定位表（哪些指令里的地址要等链接时填）。
4. **链接**（产物可执行文件或 `.so`）：把多个 `.o` 和库合并，给每个符号分配最终地址，解析引用，填重定位。`undefined reference` 和 `multiple definition` 都发生在这一步。

理解符号表，两类链接错误就都清楚了。`nm c05.o` 里，`T` 表示已定义的全局代码，`t` 表示 `static` 的内部链接代码，`D`/`B` 是已初始化/未初始化的全局数据，`U` 是「本文件引用了但没定义」的符号。`U` 找不到人认领就是 `undefined reference`；同一个全局符号在两个 `.o` 里都是 `T`/`D`/`B`，就是 `multiple definition`。

再说声明与定义的区别，这是头文件该放什么的全部依据。声明是「我保证有这么个东西」——`extern int g_retries;`、函数原型，不分配存储；定义是「它就在这里」——带初始化的全局变量、函数体，分配存储并生成符号。头文件会被多个翻译单元包含，所以头文件里只能放：类型定义、宏、`extern` 声明、`inline` 函数、模板。C 与 C++ 的单一定义规则都要求：一个具有外部链接的对象或函数，整个程序里只能有一份定义。

`inline` 是这条规则的一个例外，值得单独说。C++ 里 `inline` 函数允许多个翻译单元各有一份完全相同的定义，链接器负责合并成一份；所以小函数写在头文件里必须加 `inline`，否则就是 `multiple definition`。C 里的规则更绕：`inline` 既建议内联，也改变链接语义——C99 规定一个 `inline` 定义不产生外部定义，如果所有用到它的翻译单元都只见到 `inline` 版本而没有 `extern` 定义，链接时就是 `undefined reference`。所以 C 头文件里的标准写法是 `static inline`：每个翻译单元各生成一份内部副本，链接器根本不管它。

最后是库和编译选项。静态库 `.a` 是一堆 `.o` 的归档，链接器按命令行顺序扫描，只把「当前还有未定义符号能用到」的成员拉进来——所以 `-lstats` 必须写在用到它的 `.o` 后面，顺序反了就找不到。动态库 `.so` 不参与链接期的代码拷贝，只记录依赖，运行时由动态链接器加载；它的符号默认全部导出，工程上通常用 `-fvisibility=hidden` 加显式导出宏来控制 ABI 表面。选项方面：`-O2` 开优化（内联、向量化、把变量放进寄存器），`-g` 生成调试信息，`-Wall -Wextra` 打开常用警告，`-std=c11`/`-std=c++17` 固定语言版本，`-fsanitize=address,undefined` 在运行时抓越界和未定义行为，`-MMD -MP` 让 Makefile 自动记录「这个 `.o` 依赖哪些头文件」。

## 三、代码逐行

三个文件，是理解链接最小的完整例子：

```c
/* stats.h —— 只放声明、类型、inline，绝不放定义 */
#ifndef STATS_H
#define STATS_H
typedef struct { unsigned count; long long sum; } Stats;
extern int g_verbose;                                  /* 声明：不分配存储 */
static inline long long stats_avg(const Stats *s) {     /* 每个 TU 一份内部副本 */
    return s->count ? s->sum / (long long)s->count : 0;
}
#endif

/* stats.c —— 定义只在这一个地方出现 */
#include "stats.h"
int g_verbose = 0;                                      /* 定义：分配存储 */

/* main.c */
#include "stats.h"
int main(void) { Stats s = {0, 0}; return (int)stats_avg(&s); }
```

1. `#ifndef STATS_H / #define STATS_H / #endif` 是头文件保护。它防的是「同一个翻译单元里被包含两次」——A 包含 B，B 又包含 A 这种环形包含。它**不防**跨翻译单元的重复定义，那是 `extern` 的职责。
2. `extern int g_verbose;` 是声明。编译器知道「有这么个 int，别处有」，于是允许你读写它，但不在这里分配存储，`.o` 里只留一个 `U g_verbose`。
3. `int g_verbose = 0;` 是定义，只出现在 `stats.c` 里。如果把这一行挪进头文件，两个 `.c` 各编译出一份定义（零初始化通常落在 `B` 段，`nm` 里显示 `B`），链接器立刻报 `multiple definition`。
4. `static inline` 是 C 头文件放小函数的标准写法：`static` 给内部链接，`inline` 建议内联。去掉 `static` 只留 `inline`，在 C99 下可能得到 `undefined reference to stats_avg`——这是很多人第一次踩的坑。
5. `typedef struct {...} Stats;` 放在头文件里是对的：类型定义不产生符号，多个翻译单元各有一份相同的类型声明是允许的。
6. 改 `Stats` 的字段而不重编 `stats.c`，`main.c` 里的 `sizeof(Stats)` 和 `stats_avg` 里的偏移就会不一致。编译器不会报错，因为两个翻译单元各自都是自洽的——这就是「头文件依赖必须被构建系统跟踪」的原因。
7. 链接命令里 `stats.o` 漏了，或者 `-lstats` 写在了 `main.o` 前面，报的都是 `undefined reference to stats_avg`，而不是「库没找到」。


## 完整示例代码

```c
/* c-05：一个翻译单元里，把「预处理 / 编译 / 汇编 / 链接」四层的痕迹都摆出来
 *
 * 构建与观察（单文件版本，可直接编译运行）：
 *   cc -std=c11 -Wall -Wextra -O0 -g c05.c -o c05 && ./c05
 * 逐阶段看产物：
 *   cc -std=c11 -E c05.c > c05.i    # 预处理：宏已展开、注释已删除、头文件已插入
 *   cc -std=c11 -S c05.c -o c05.s   # 编译：得到汇编
 *   cc -std=c11 -c c05.c -o c05.o   # 汇编：得到可重定位目标文件
 *   nm c05.o                        # 符号表：T 全局代码 / t 内部代码 / D 已初始化数据
 *                                   #         B 未初始化数据 / U 未定义（等链接器补）
 *   cc c05.o -o c05                 # 链接：解析 U，拼出可执行文件
 *
 * 注意：-O2 下 clamp 与 stats_avg 会被内联，nm 里连符号都不剩，
 *       这也是「优化后调试困难」的一个具体表现。
 */
#include <stdint.h>
#include <stdio.h>

/* ---------- 1) 模拟一个 header 的全部内容：类型 + 宏 + extern 声明 + inline ---------- */
#ifndef C05_STATS_H
#define C05_STATS_H   /* 头文件保护：防同一翻译单元内重复展开，防不了跨 TU 重复定义 */

#define STATS_MAX_SAMPLES 8   /* 宏：预处理期替换，没有类型检查，也没有地址 */

typedef struct {              /* 类型定义不产生符号，放头文件是安全的 */
    uint32_t count;
    int64_t  sum;
} Stats;

extern int g_verbose;         /* 声明：只告诉编译器「有这么个对象」，不分配存储 */

static inline int64_t stats_avg(const Stats *s) {   /* static：内部链接，每个 TU 一份 */
    return s->count ? s->sum / (int64_t)s->count : 0;
}
#endif /* C05_STATS_H */

/* ---------- 2) 定义：真正分配存储的地方 ---------- */
int g_verbose = 0;            /* 删掉这行，g_verbose 就只剩 U，链接时报 undefined reference */

/* ---------- 3) static：内部链接，别的 .o 看不到，也不会和别人的同名函数冲突 ---------- */
static int64_t clamp(int64_t v, int64_t lo, int64_t hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

/* ---------- 4) 宏 vs inline 函数：参数求值次数不一样 ---------- */
#define SQUARE(x) ((x) * (x))          /* 不检查类型，参数写几次就求值几次 */

static int64_t square(int64_t x) { return x * x; }   /* 参数只求值一次，有类型 */

static int64_t probe(void) {           /* 用打印把「被调用几次」变成可见事实 */
    printf("[probe]");
    return 3;
}

/* 编译期就能确定的事，别留到运行期：布局和语言版本都可以在这里钉死 */
_Static_assert(sizeof(Stats) == 16, "Stats 的布局变了，跨文件读写会错位");

int main(void) {
    Stats s = {0, 0};
    int i = 0;

    for (i = 0; i < STATS_MAX_SAMPLES; i++) {
        s.count++;
        s.sum += i;
    }
    printf("count=%u sum=%lld avg=%lld\n",
           s.count, (long long)s.sum, (long long)stats_avg(&s));

    printf("SQUARE(probe())=%lld\n", (long long)SQUARE(probe()));  /* [probe][probe]9 */
    printf("square(probe())=%lld\n", (long long)square(probe()));   /* [probe]9 */

    g_verbose = 1;
    if (g_verbose) {
        printf("clamp(-5, 0, 10)=%lld\n", (long long)clamp(-5, 0, 10));
    }

    printf("sizeof(Stats)=%zu\n", sizeof(Stats));
    printf("__STDC_VERSION__=%ld\n", (long)__STDC_VERSION__);  /* -std=c11 下为 201112 */
    return 0;
}
```

## 四、三个常见误区

### 误区一：头文件里写定义，加个 `#pragma once` 就没事了

现象：单个 `.c` 编得过，一加第二个 `.c` 就 `multiple definition of g_retries`。原因：`#pragma once` 和 include guard 只保证「同一个翻译单元里展开一次」，而链接器面对的是多个翻译单元各自的符号，头文件被包含几次就有几份定义。正确做法是头文件只写 `extern` 声明，定义放进唯一一个 `.c`；函数要么加 `inline`（C++）或 `static inline`（C），要么只留声明。

### 误区二：改了头文件，只要代码能编过就不用重编

现象：改了结构体字段、加了枚举值，`make` 只重编了直接改动的 `.c`，运行起来读到错位的数据、`switch` 走到不存在的分支。原因：`.o` 里存的是编译那一刻的布局和常量，头文件变了但 `.o` 没变，链接器照旧把它们拼在一起，两个翻译单元对同一份 ABI 的理解分叉。正确做法是让构建系统跟踪头文件依赖：`-MMD -MP` 生成 `.d` 文件，或者用 CMake 的 `target_sources` 与自动依赖；不确定时 `make clean` 全量重编一次。

### 误区三：把 `undefined reference` 当成语法错误，去改代码

现象：函数明明写了，改来改去还是同样的报错。原因：报错发生在链接阶段，说明「声明有了、定义没被链进来」，和函数体写得对不对无关。正确做法是先 `nm` 看那个符号在哪个 `.o` 里是 `U`、在哪个 `.o` 里是 `T`，再检查三件事：定义所在的目标文件有没有进链接命令、库的顺序对不对、C++ 里被 C 调用的函数有没有加 `extern "C"`（否则名字修饰（name mangling）会让 `stats_avg` 变成 `_Z9stats_avgPK5Stats`，C 那边永远找不到）。

## 五、边界与代价

头文件里放实现能换来「用起来方便」，代价是编译时间随包含次数线性增长。一个被 200 个翻译单元包含的 header-only 库，改一行实现就要重编 200 次；这也是为什么大型 C++ 项目强调「前置声明 + 编译防火墙（pimpl）」。`inline` 也不是越多越好：它会复制代码，函数体大了会让指令缓存命中率下降，反而更慢——只对十几行以内、调用频繁的函数有意义。

优化与调试天然冲突。`-O2` 会把变量放进寄存器、把函数内联掉、重排语句，`gdb` 里就会出现 `optimized out`，断点也会跳行。定位线上问题用 `-O2 -g` 保留符号表（能还原调用栈），本地单步调试用 `-O0 -g` 或 `-Og`，两者不要混着用。

Sanitizer 是开发期工具，不是生产保护。`-fsanitize=address` 会让内存占用和耗时都涨到两三倍，还需要额外的影子内存；把它开在生产构建里，等于用容量换一个本可以在测试阶段发现的问题。同理，`-Werror` 在自有代码上是好习惯，但对第三方头文件要配 `-isystem`（它的警告会被抑制），否则升级一次依赖就编不过。

静态库与动态库的取舍也不是纯技术问题：静态库部署简单、没有运行时找不到 `.so` 的风险，但每个进程各一份代码、修复要重新链接；动态库能共享内存页、能单独升级，代价是 ABI 兼容性、`LD_LIBRARY_PATH` 和符号冲突。反例：把一个内部小工具链接成动态库，只为了「显得工程化」，结果部署时忘了带 `.so`，线上直接 `error while loading shared libraries`。

## 六、动手任务

把上面的三文件例子真正跑一遍，并亲手制造、亲手修好两类链接错误：

1. 建三个文件：`stats.h` 只写 `typedef`、`extern int g_verbose;` 和 `long long stats_avg(const Stats *s);` 的声明；`stats.c` 写 `g_verbose` 的定义和 `stats_avg` 的实现；`main.c` 把 0 到 7 累加进 `Stats` 并打印。`make` 通过后输出 `count=8 sum=28 avg=3`。
2. 在 `stats.h` 里加一行 `int g_retries = 3;`，让 `main.c` 也引用它。记录链接器报的完整错误（应当是 `multiple definition of 'g_retries'`），然后改成 `extern int g_retries;` 并在 `stats.c` 里定义，验证通过。
3. 把 `Makefile` 里的 `stats.o` 从链接命令中删掉，记录 `undefined reference` 的原文；再用 `nm main.o | grep stats` 确认 `stats_avg` 是 `U`，`nm stats.o | grep stats` 确认它是 `T`。验证完把 `stats.o` 加回去。
4. 把 `stats_avg` 改成头文件里的 `static inline` 定义（删掉 `stats.c` 里的实现），用 `-O0` 重新 `make`，对比 `nm main.o`：符号从 `U` 变成 `t`，程序也不再依赖 `stats.o`。这一步就是「C 头文件为什么用 `static inline`」的实证。
5. 给 `CFLAGS` 加上 `-MMD -MP`，在 `Makefile` 里 `-include $(DEPS)`。改一下 `stats.h` 里的字段名，确认 `make` 会重编两个 `.c` 而不是一个。

验收标准：五步都能复现出预期现象，并且能对着 `nm` 的输出解释每个字母的含义。

## 七、一句话总结

- 预处理、编译、汇编都以单个翻译单元为单位，只有链接器知道「还有别的 `.o`」，所以符号问题一律在链接阶段暴露。
- 头文件只放类型、宏、`extern` 声明和 `inline`（C 用 `static inline`），定义放进唯一的 `.c`，这是单一定义规则的直接推论。
- `undefined reference` 查「定义有没有被链进来、库顺序对不对、名字修饰是否一致」，`multiple definition` 查「谁在头文件里写了定义」。
- 头文件依赖必须交给构建系统（`-MMD -MP` 或 CMake），否则改布局不重编就是静默的 ABI 分叉。
- `-O2` 换性能、`-g` 换可调试性、Sanitizer 换问题可见性，三者都有明确代价，别在不该开的场合开。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/c)
- 🧭 章节导航：[← 上一篇：04 · 结构体与内存布局：对齐、填充与缓存行](/blog/posts/c-roadmap-04-struct-layout-and-alignment/) ｜ [路线目录](/blog/c-roadmap/) ｜ [下一篇：06 · C++ 模板与 STL 容器：实例化、复杂度与迭代器失效 →](/blog/posts/c-roadmap-06-templates-and-stl/)
