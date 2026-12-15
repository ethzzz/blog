---
title: "07 · 内存 bug 排查：段错误与内存泄漏"
published: 2026-12-10T12:30:00+08:00
description: "凌晨两点，一个跑了六小时的数据服务挂掉，日志最后一行是普通得不能再普通的统计输出，再往后什么都没有。运维从 core_pattern 指定的目录翻出 core 文件，用 gdb 打开："
tags: ["C/C++", "实战", "学习路线"]
category: "C/C++学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[C / C++ 系统与内存实战](/blog/c-roadmap/) · 阶段 3（实战）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/c)。

## 一、先看一个会出事的场景

凌晨两点，一个跑了六小时的数据服务挂掉，日志最后一行是普通得不能再普通的统计输出，再往后什么都没有。运维从 core_pattern 指定的目录翻出 core 文件，用 gdb 打开：

```text
(gdb) bt
#0  __strlen_avx2 () at ../sysdeps/x86_64/multiarch/strlen-avx2.S:65
#1  0x000055d3c1a2f4e1 in report_item (it=0x55d3c2e0a2a0) at item.c:88
#2  0x000055d3c1a2f6b2 in main () at item.c:131
```

第 88 行是 `printf("%s\n", it->name)`，而 `it->name` 指向的堆块在十分钟前就被 `free` 了。崩溃现场和肇事现场隔了十万八千里，这行代码单看没有任何毛病。

再看两个同族症状：批量导入任务里偶发 `free(): double free detected in tcache 2`，进程直接 abort；另一个服务 RSS 每小时涨 8 MB，重启就归零，跑三天把 2 GB 吃光，被 OOM killer 干掉。

三个现象分别是释放后使用（use-after-free）、重复释放（double free）、内存泄漏。它们的共同点不是某个函数写错了，而是**出错的地点和症状出现的地点不在一起**。内存就是这样一种资源：你对它的错误操作不会当场被抓住，只会在一段不确定的时间之后，以另一个函数的名义崩掉。

所以内存 bug 的排查不是更仔细地读代码，而是换一种运行方式，让错误在发生的那一行立刻暴露。这就是 Sanitizer 存在的全部理由。

## 二、原理：它到底怎么运作

先把段错误这三个字拆开。CPU 访问一个虚拟地址时，MMU 查页表：没有映射、或者权限不符（比如往只读页写），就产生页错误；内核的缺页处理程序如果发现这个地址不属于该进程的合法映射，无法修复，于是向进程投递 SIGSEGV。进程默认动作是终止，并按 core_pattern 落 core。所以**段错误的本质是这个地址现在不可访问，不是这个指针等于 NULL**。已释放又归还给内核的页、越界到未映射区域的地址、被写坏的函数返回地址，都会走到同一个信号，gdb 的栈顶可能停在 strlen、memcpy 甚至 malloc 内部。

再理解堆管理器。glibc 的 malloc 在每个用户块前面放一块头部，记录大小和状态；free 做的事情是把块挂回对应的 bin（tcache、fastbin、smallbin），**不清零用户数据，也不修改你手里的指针**。这意味着 free 之后立刻读，内容往往还在，程序看着正常；等这块被重新分配给别人，你读到的就是别人的数据；如果这块被合并、被交还给内核，同一个地址可能整页不可访问，于是段错误。UAF 的随机性完全来自这里：你读到什么，取决于这十分钟里分配器做了什么。

ASan（AddressSanitizer）把这个窗口关掉。它在编译期给每次内存访问插桩：先查影子内存（shadow memory，1 字节影子对应 8 字节用户内存）里这段地址是否可访问，不可访问就立刻报错退出。分配时在用户块两侧放红区（redzone），越界一字节就踩红区；free 时块不立即归还，而是进入隔离区（quarantine），过一段时间才真正复用，于是 UAF 在 free 之后的下一次访问就必现。代价是内存约翻倍、运行时间约两倍、必须重新编译，换来的是准确的出错地址和行号。

泄漏的判据要说清楚：不是代码里有没有 free，而是从根集合（栈、全局变量、寄存器）出发，还有没有一条可达路径能到这个块。LeakSanitizer 在进程退出时做一次可达性扫描，报 Direct leak 与 Indirect leak。由此推出它的边界：全局缓存里越攒越多的对象因为从全局变量可达，它不报泄漏；不退出的常驻服务，它也等不到扫描时机。这两点后面还会回来。

最后是 core dump。内核在致命信号时把整个地址空间写到磁盘，gdb 用可执行文件加 core 还原现场。前提是可执行文件和 core 必须来自同一次构建，并且带 `-g`，否则你只有地址没有行号。优化构建下内联和指令重排会让行号漂移，这不是 gdb 的错。

## 三、代码逐行

完整程序在 `code` 里，两个构建命令的差别就是本节的全部：

```bash
cc -std=c11 -g -O1 -fsanitize=address,undefined -fno-omit-frame-pointer c07_demo.c -o c07_asan
cc -std=c11 -g -O0 c07_demo.c -o c07_plain
```

1. `item *grown = realloc(c->data, cap * sizeof *grown);` —— 用 `sizeof *grown` 而不是 `sizeof(item)`，以后换元素类型不会静默算错。更关键的是不能写 `c->data = realloc(c->data, ...)`：realloc 失败返回 NULL 时，原块地址就永久丢了，这是最经典的泄漏写法。
2. `char *copy = malloc(n + 1);` —— 加一是给结尾的 `\0`。少写这个 1，`memcpy` 就会在堆上多写一字节，ASan 报 heap-buffer-overflow；而普通构建里这一字节很可能落在分配器的对齐填充里，跑一年都不崩，这才是它危险的地方。分配后必须判空，否则下一步就是往 NULL 写。
3. `static const char *cart_last_name(const cart *c)` —— 返回内部指针，签名里没有任何信息告诉调用者这个指针的生命周期跟着 cart 走。注释里的 borrowed 不是装饰：调用方一旦把它存下来、过一会儿再用，就是 UAF。要么返回拷贝并写明调用者负责 free，要么让调用方把缓冲区传进来。
4. `item last = c->data[--c->len];` —— 先把 len 减一再取，取到的永远是最后一个有效元素。若写成先取 `c->data[c->len - 1]` 再自减，功能一样，但空 cart 时下标会下溢成 SIZE_MAX，变成越界读。函数开头那句 `if (c->len == 0) return;` 是这条不变量的守卫。
5. `free(last.name);` —— 先取出结构体副本再释放，因为 name 指向的堆块需要单独释放。只减 len 而不 free 就是泄漏；free 完还继续读 `last.name` 就是 UAF。这两条边界正好卡在同一行上。
6. `const char *name = cart_last_name(&c);` 加 `cart_drop_last(&c);` 加 `printf` 三行，构成完整肇事链。ASan 在 printf 内部读红区时报告 heap-use-after-free，栈里能看到 printf 和 main，并额外打印这块内存第几行被 free、第几行被分配的两段栈，直接给出肇事点和分配点。
7. `free(c.data);` —— 只释放了数组本体。每个 item 的 name 都是独立分配，一个都没释放，所以进程正常退出时 LSan 会报两条 Direct leak，每条带分配点栈。正确的收尾是先遍历 free 每个 name，再 free 数组本体；顺序反过来，那些 name 指针就随数组一起没了。
8. 返回 0 之前不释放也不算错，进程退出时操作系统会回收全部地址空间。但库代码和长生命周期服务没有退出这个时机，必须自己还。

预期结果：plain 版很可能打印一行 `last was pear` 并正常退出，退出码 0，什么错都看不出来；ASan 版会打印一份报告并以退出码 1 结束。这个反差就是本节的核心：**同样的代码，普通构建判它无罪**。


## 完整示例代码

```c
/* c07_demo.c — 购物车的三处内存 bug：UAF、越界隐患、泄漏
 * 构建（Linux / macOS，clang 或 gcc）：
 *   cc -std=c11 -g -O1 -fsanitize=address,undefined -fno-omit-frame-pointer c07_demo.c -o c07_asan
 *   cc -std=c11 -g -O0 c07_demo.c -o c07_plain
 * 运行：
 *   ./c07_plain   # 很可能打印 "last was pear" 并以 0 退出：看不出问题
 *   ./c07_asan    # 打印 heap-use-after-free 报告，退出码 1
 * Windows 下用 clang（MSVC 的 ASan 支持有限）：
 *   clang -std=c11 -g -O1 -fsanitize=address c07_demo.c -o c07_asan.exe
 */
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    char *name;
    int   weight;
} item;

typedef struct {
    item  *data;
    size_t len;
    size_t cap;
} cart;

static int cart_push(cart *c, const char *name, int weight)
{
    if (c->len == c->cap) {
        size_t cap = c->cap ? c->cap * 2 : 4;
        item *grown = realloc(c->data, cap * sizeof *grown);
        if (!grown) {
            return -1;                       /* 失败时 c->data 仍有效，不会泄漏 */
        }
        c->data = grown;
        c->cap  = cap;
    }

    size_t n = strlen(name);
    char *copy = malloc(n + 1);              /* +1 给结尾的 '\0'，漏了就多写一字节 */
    if (!copy) {
        return -1;
    }
    memcpy(copy, name, n + 1);

    c->data[c->len].name   = copy;
    c->data[c->len].weight = weight;
    c->len++;
    return 0;
}

/* 返回内部指针（borrowed）：生命周期跟着 cart，调用方不得保存、不得 free */
static const char *cart_last_name(const cart *c)
{
    return c->len ? c->data[c->len - 1].name : NULL;
}

static void cart_drop_last(cart *c)
{
    if (c->len == 0) {
        return;                              /* 没有这行，--c->len 会下溢成 SIZE_MAX */
    }
    item last = c->data[--c->len];
    printf("drop %s (%d g)\n", last.name, last.weight);
    free(last.name);
}

int main(void)
{
    cart c = {0};
    if (cart_push(&c, "apple", 120) != 0 || cart_push(&c, "pear", 200) != 0) {
        free(c.data);
        return 1;
    }

    const char *name = cart_last_name(&c);   /* 借到 pear 那块堆内存的地址 */
    cart_drop_last(&c);                      /* 这里把它 free 了 */
    printf("last was %s\n", name);           /* UAF：ASan 在 strlen 内部报错 */

    free(c.data);                            /* 只释放数组本体，name 全部泄漏 */
    return 0;
}
```

## 四、三个常见误区

### 误区一：段错误就是空指针，加个 if 判断就好

现象：崩溃栈停在 strlen，你回头给指针加上 `if (p != NULL)`，崩溃照旧。

为什么错：判空只挡住地址 0。UAF 的地址非 0、野指针的地址非 0、越界地址也非 0，它们都不可访问。判空解决的是指针没初始化，解决不了指针指向的东西已经没了。

正确做法：用 ASan 或 core 加 gdb 找出地址的来源，问这块内存的生命周期由谁负责、在哪个点结束，而不是给每个指针套 if。

### 误区二：free 之后把指针置 NULL 就安全了

现象：`free(p); p = NULL;` 写得很规范，线上仍然 double free 或 UAF。

为什么错：置空只改了一个变量。堆块可能还有别的别名：`q = p`、结构体里的副本、回调里捕获的指针，它们仍然是原地址；`p = NULL` 也拦不住通过 q 的第二次 free。置空的价值是让本指针误用时立刻崩在 NULL 上，而不是延后崩在别处，仅此而已。

正确做法：从所有权上解决——一块内存只有一个所有者，函数参数表达借用用 `const T *`，C++ 里用 unique_ptr 表达独占。所有权清楚，就不需要靠置空兜底。

### 误区三：Valgrind 跑过没报错，就认为没有内存问题

现象：CI 里加了 Valgrind 步骤，全绿；上线后依然段错误。

为什么错：memcheck 检查的是非法读写、未初始化读和泄漏，它不检查栈上数组越界，不理解容器语义，而且只在被执行到的路径上有效。更现实的问题是速度：二十到五十倍的减速让人只敢在一两个小用例上跑，覆盖率极低。ASan 快得多，但同样要求那条路径被走到。

正确做法：把 `-fsanitize=address,undefined` 加进 CI 的常规单测构建，让每个 PR 都跑，而不是发布前跑一次；Valgrind 留给装不上 ASan 的环境和需要精确分配栈的疑难案例。这是覆盖率问题，不是工具好坏问题。

## 五、边界与代价

- ASan 不能常开在生产：内存约两倍、CPU 约两倍，隔离区还会额外占用。折中是预发全开、生产按需灰度，或者用 `ASAN_OPTIONS=quarantine_size_mb=32` 压低开销。
- 泄漏检测只发生在进程退出。常驻服务要么周期性调用 `__lsan_do_leak_check()`（需要链接 LSan），要么用 heaptrack、massif 看增长曲线。跑一晚上没报泄漏证明不了什么。
- core 文件可能含密钥、令牌和用户数据。core_pattern 落到共享目录前要想清楚权限；容器里默认可能根本不出 core，因为 ulimit -c 是 0。
- 优化构建下 core 的行号会漂：内联、尾调用、指令重排都会让栈帧指向调用者的下一行。定位时临时用 `-O0 -g` 复现，再回 `-O2` 验证修复。
- 反例：为了零泄漏，在每次 malloc 时把指针登记进一张全局表，退出时统一 free。析构顺序不确定，很容易把已被库释放的块再 free 一次，制造出比泄漏更难查的 double free。进程级资源交给操作系统回收是正确的，不是偷懒。

## 六、动手任务

1. 把 `code` 存成 `c07_demo.c`，用上面两条命令各编一次，分别运行并记录退出码。预期 plain 为 0，ASan 为 1 且报告里有 heap-use-after-free。
2. 把 `cart_drop_last` 里的 `free(last.name)` 注释掉再跑 ASan：UAF 消失，但退出时会多出泄漏报告。把报告里的分配栈抄下来，指出它对应源码第几行。
3. 修三处并让 ASan 全绿：`cart_last_name` 改成返回拷贝并注明调用者 free；`cart_push` 在 malloc 失败时回滚已经写入的 len；补一个 `cart_destroy` 逐个释放 name。
4. 把 `n + 1` 改回 `n`，先用 plain 构建跑，再用 ASan 跑。写下两边结果的差异，并解释为什么 plain 版可能通过。

## 七、一句话总结

- SIGSEGV 是地址不可访问，不是指针为 NULL；判空挡不住 UAF 和越界。
- free 只把块挂回分配器，不清数据也不改指针；UAF 能正常跑只是因为块还没被复用。
- ASan 用红区、影子内存和隔离区把 UAF 与越界变成必现错误，代价是约两倍内存和时间，且必须重新编译。
- 泄漏的判据是从根是否可达，所以全局缓存和常驻服务是它的盲区。
- 修复的验收标准不是这次没崩，而是 ASan 下零错误零泄漏，并有回归用例覆盖那条路径。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/c)
- 🧭 章节导航：[← 上一篇：06 · C++ 模板与 STL 容器：实例化、复杂度与迭代器失效](/blog/posts/c-roadmap-06-templates-and-stl/) ｜ [路线目录](/blog/c-roadmap/) ｜ [下一篇：08 · 性能：缓存友好与移动语义 →](/blog/posts/c-roadmap-08-cache-and-move-semantics/)
