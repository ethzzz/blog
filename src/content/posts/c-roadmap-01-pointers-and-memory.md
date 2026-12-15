---
title: "01 · 指针与内存：地址、类型与所有权"
published: 2026-12-10T09:30:00+08:00
description: "三个真实现象：释放后继续用、把指针当数组、把局部数组的地址带出函数。"
tags: ["C/C++", "入门", "学习路线"]
category: "C/C++学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[C / C++ 系统与内存实战](/blog/c-roadmap/) · 阶段 1（入门）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/c)。

## 一、先看一个会出事的场景

三个真实现象：释放后继续用、把指针当数组、把局部数组的地址带出函数。

第一个是释放后继续读。有人在代码里写了这段，本地跑十次十次都对，于是认为「free 之后还能读」：

```c
int *p = malloc(sizeof(int));
*p = 7;
free(p);
printf("%d\n", *p);   /* 开发机上稳定打印 7，线上偶尔是垃圾值 */
```

实际情况是：`free` 只是把这块内存还给分配器，既不清零内容，也不改变 `p` 的值。下一次 `malloc` 很可能立刻把同一块内存拿走，再读就是另一个对象的数据；如果构建时加了 `-fsanitize=address`，这一行会直接报 `heap-use-after-free` 并以非零码退出。上线后的表现是「偶发脏数据」，而不是稳定崩溃，因为它取决于分配器的内部状态，换个编译器、换台机器就换一个结果，这种故障最难复现。

第二个是把指针当数组。函数签名里写着 `int a[]`，看起来像数组，实际上它只是一个指针：

```c
void fill(int a[]) {
    for (size_t i = 0; i < sizeof(a) / sizeof(a[0]); ++i) a[i] = 0;
}
```

调用方传的是 `int buf[100]`，函数里 `sizeof(a)` 却是 8（64 位下的指针大小），循环要么一次都不执行，要么只清零一个元素。编译器不会报错，因为语法完全合法；长度信息在实参变成形参的那一刻就丢了，这件事只能由写代码的人负责补回来。

第三个是返回局部数组的地址。`buf` 在栈上，函数返回时栈帧被回收，调用方拿到的是一个悬垂指针：

```c
char *name(void) {
    char buf[32];
    strcpy(buf, "note");
    return buf;          /* 编译器通常给一条 warning，但不阻止你 */
}
```

它可能在被覆盖前碰巧还是 `note`，也可能在下一次调用 `printf` 之后变成别的字符串。`-Wreturn-local-addr` 能抓住直接返回的情况，但如果地址先赋给一个指针变量再返回，很多编译器就看不出来了。

这三个现象对应本课三件事：指针是「地址 + 类型」，类型决定解引用读几个字节、加一前进多少字节；对象的生命周期由它所在的存储区决定，而不是由指向它的指针决定；所有权必须由显式约定来管理，C 语言不提供任何自动机制。

## 二、原理：它到底怎么运作

指针的值是一个地址，指针的类型决定两件事：解引用时按几个字节解释，以及 `p + 1` 前进多少字节。`int *p` 的 `p + 1` 前进 `sizeof(int)`，`char *p` 的 `p + 1` 前进 1。这解释了为什么把 `int *` 转成 `char *` 逐字节遍历是合法的（对象表示可以按 `unsigned char` 访问），而把 `char *` 强转成 `int *` 再解引用，在地址没有满足 `int` 对齐要求时就是未定义行为——可能慢，可能崩，也可能在 ARM 上直接触发总线错误。

数组和指针的关系只有一条：数组名在大多数表达式里退化成指向首元素的指针，但数组本身是对象，`sizeof` 作用在数组名上得到整个数组的字节数，`&arr` 的类型是「指向整个数组的指针」。退化发生在按值传给形参的那一刻，所以函数里拿不到长度，必须另传一个 `size_t n`。C 没有「数组引用」，C++ 才有 `int (&a)[100]` 这种能把长度保留到函数里的写法。

存储区决定生命周期。栈上的对象在离开作用域时自动结束，成本是几条指令，栈通常只有几 MB，递归太深就会栈溢出；堆上的对象从 `malloc` 或 `new` 成功那一刻开始，到 `free` 或 `delete` 才结束，中间跨多少函数都有效，上限由系统和 `ulimit` 决定；静态区（全局变量、`static` 局部变量、字符串字面量）在程序启动时就有，到进程结束才消失。字符串字面量还有额外限制：修改它是未定义行为，所以正确写法是 `const char *s = "abc";`，而不是用 `char *` 接住它再去改。

分配和释放必须配对，形式也要匹配：`malloc` 配 `free`，`new` 配 `delete`，`new[]` 配 `delete[]`。混用的后果不是编译错误，而是堆的元数据被破坏，可能当场崩，也可能在几次分配之后崩在完全无关的位置。C 的 `malloc` 返回 `void *`，在 C 里可以隐式转换，在 C++ 里必须显式转换；失败时返回 `NULL`，所以每次分配都要判断，不判断就解引用是确定的段错误。

`const` 在指针声明里有三种位置，读法是「从标识符出发、先看右边再看左边」：`const int *p` 是「指向 const int 的指针」，`*p` 不能改、`p` 可以改；`int *const p` 是「const 指针，指向 int」，`p` 不能改、`*p` 可以改；`const int *const p` 两者都不能改。函数参数里最常见的是第一种，含义是「我只读你的数据，不会写回去」。

传值、传指针、传引用解决的是不同问题。传值复制一份，函数内改不到外面；传指针传的是地址，函数内能改到外面，但指针可能为 `NULL`，而且调用方和被调用方必须约定谁负责释放；C++ 的引用是别名，不能为空、不能重新绑定，语义最干净。C 没有引用，所以输出参数只能靠指针，并且要用返回值或注释说明它是否可能为空。

空指针、野指针、悬垂指针是三种不同的东西，报错表现也各不相同。空指针是值等于 `NULL` 的指针，解引用它通常是确定的崩溃（地址接近 0），所以「解引用前判空」是能验证的好习惯。野指针是未初始化的指针，它的值是一个随机地址，可能在栈上碰巧指向一块可写内存，于是错误要过很久才暴露；把指针一律初始化成 `NULL`，再配合 `-Wuninitialized`，是成本最低的防线。悬垂指针则曾经合法、后来失效，比如 `free` 之后没有置空，或者指向已返回函数的栈帧；它最难查，因为地址看起来完全正常，读写都不会立刻报错，只有在分配器把这块内存复用之后才以「数据莫名变了」的形式出现。

## 三、代码逐行

下面是一个完整的 C11 程序，把堆上的向量、栈上的数组、只读借用和释放后置空放进同一个文件。编译命令是 `gcc -std=c11 -Wall -Wextra -g c-01.c -o c-01`，或 `clang -std=c11 -Wall -Wextra -g c-01.c -o c-01`。完整源码见本节代码区，关键行逐个看：

- `v->data = malloc(n * sizeof *v->data)`：写 `sizeof *v->data` 而不是 `sizeof(int)`，以后把 `int` 换成 `double`，这一行不用跟着改；但 `n * sizeof` 本身可能溢出，生产代码要先判断 `n > SIZE_MAX / sizeof *v->data`。
- `if (v->data == NULL) return -1;`：`malloc` 失败返回空指针，不判断就解引用是确定的段错误；返回 -1 把「是退出还是重试」的决定权交给调用方，而不是在库函数里 `exit`。
- `v->len = n;`：长度只在分配成功之后写入，避免出现「指针非空但长度是垃圾值」的半初始化状态，这种状态在错误处理路径上特别容易漏。
- `free(v->data); v->data = NULL; v->len = 0;`：置空防的是同一个结构体被释放两次，`free(NULL)` 是合法的空操作；它防不了另一个指针还指着同一块内存，那需要所有权约定。
- `static int sum(const int *xs, size_t n)`：`const` 声明「不写调用方的内存」，长度单独传，因为 `xs` 已经退化成指针，`sizeof` 拿不到元素个数。
- `sizeof stack_arr / sizeof stack_arr[0]`：这里的 `stack_arr` 还没退化，能算出 5；同一个表达式搬进函数就是 bug，这是本课最容易踩的一处。
- `IntVec v = {0};`：聚合初始化把 `data` 置 NULL、`len` 置 0；如果写 `IntVec v;` 再在错误路径上提前返回，`free` 一个未初始化的指针就是未定义行为。


## 完整示例代码

```c
/* c-01.c —— 指针与内存：堆、栈、借用与释放
 * 编译：gcc -std=c11 -Wall -Wextra -g c-01.c -o c-01
 *   或：clang -std=c11 -Wall -Wextra -g c-01.c -o c-01
 * 可选：追加 -fsanitize=address 观察越界与 use-after-free
 */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

typedef struct {
    int   *data;
    size_t len;
} IntVec;

/* 成功返回 0，失败返回 -1；调用方负责 vec_free */
static int vec_init(IntVec *v, size_t n)
{
    if (n > SIZE_MAX / sizeof *v->data) return -1;   /* 乘法溢出保护 */
    v->data = malloc(n * sizeof *v->data);
    if (v->data == NULL) return -1;                  /* 失败必须判空 */
    v->len = n;                                      /* 成功后才写长度 */
    for (size_t i = 0; i < n; ++i) v->data[i] = (int)(i * i);
    return 0;
}

static void vec_free(IntVec *v)
{
    free(v->data);      /* free(NULL) 是合法的空操作 */
    v->data = NULL;     /* 置空只防本结构体二次释放 */
    v->len  = 0;
}

/* 只读借用：const 说明不写调用方的内存 */
static int sum(const int *xs, size_t n)
{
    int total = 0;
    for (size_t i = 0; i < n; ++i) total += xs[i];
    return total;
}

int main(void)
{
    IntVec v = {0};                     /* 聚合初始化：data=NULL, len=0 */
    if (vec_init(&v, 5) != 0) {
        fprintf(stderr, "vec_init failed\n");
        return 1;
    }
    printf("len=%zu sum=%d\n", v.len, sum(v.data, v.len));   /* len=5 sum=30 */

    int stack_arr[5] = {1, 2, 3, 4, 5};
    printf("elems=%zu bytes=%zu\n",
           sizeof stack_arr / sizeof stack_arr[0],          /* 5 */
           sizeof stack_arr);                               /* 20（int 4 字节时） */

    const int *p = stack_arr;           /* *p 只读，p 本身可以改 */
    p += 2;                             /* 前进 2 * sizeof(int) 字节 */
    printf("p[0]=%d p[1]=%d\n", p[0], p[1]);                 /* p[0]=3 p[1]=4 */

    int *const fixed = stack_arr;       /* fixed 不能改指向，*fixed 可以改 */
    fixed[0] = 100;
    printf("stack_arr[0]=%d\n", stack_arr[0]);               /* 100 */

    vec_free(&v);
    printf("after free: len=%zu null=%d\n", v.len, v.data == NULL); /* 0 1 */
    return 0;
}
```

## 四、三个常见误区

### 误区一：以为 `sizeof` 在哪里都能拿到数组长度

现象是「本机循环 100 次，线上只循环 1 次」。原因是形参 `int a[]` 已经是指针，`sizeof(a)` 就是指针宽度。正确做法是把长度作为参数传进来；C++ 里可以用 `std::span`（C++20）或 `int (&a)[N]` 模板来保留长度，但 C 只有「传长度」这一条路。

### 误区二：以为 `free` 之后指针就安全了

`free` 不会把指针置空，也不会清零内容。二次释放常见报错是 `free(): double free detected in tcache 2`，随后进程 abort；而「释放后读」不会报错，只会读到别人的数据。正确做法是释放后立刻置 `NULL`，并且让一块内存只有一个所有者，其他位置只持有不拥有的借用指针。

### 误区三：把 `const int *p` 读成「p 不能改」

`const` 修饰的是 `*p`，不是 `p`。反过来 `int *const p` 才是 `p` 不能改。判断时从变量名出发：`p` 左边最近的是 `*`，说明它是指针；`const` 在 `*` 左边就约束被指向的值，在 `*` 右边就约束指针本身。函数接口里想要「你不能改我的数据」就用 `const T *`，想要「你不能换掉这个指针」才用 `T *const`。

## 五、边界与代价

指针不是越少越好，也不是越多越好。需要表达「可空的所有权」时用指针；只是借用时参数写成 `const T *` 加长度。代价在于别名：指针让「这块内存现在还有谁在用」变成无法从类型上看出来的问题，一次 `free` 是否正确要看完整条调用链，编译器也没法帮你检查。

工具层面的代价同样要算。`-fsanitize=address` 能把越界和 use-after-free 变成可复现的报错，但程序会慢两倍左右、内存涨几倍，只能用于调试和 CI，不能带进线上。另一个代价是可移植性：指针宽度 4 或 8、`int` 宽度、对齐要求都不保证，把指针值序列化下来存盘或跨进程传递是错的，换个进程地址空间就失效。

反例：项目里用一个全局 `struct Cache *g_cache` 到处传，谁想清理就 `free` 一下，最后没人说得清这块内存归谁，崩溃点永远在离 bug 很远的地方。这种场景应该改成「单一所有者持有对象，其他模块只拿 `const` 借用指针」，或者干脆用值语义、把数据拷贝出去。

## 六、动手任务

实现两个函数：`int *make_squares(size_t n)` 用 `malloc` 分配 n 个 `int`，依次填入 0、1、4、9、16……；`void reverse(int *xs, size_t n)` 原地反转数组。在 `main` 里对 n=5 验证：分配后打印 `0 1 4 9 16`，反转后打印 `16 9 4 1 0`，最后 `free` 并把指针置空。

验收标准：`gcc -std=c11 -Wall -Wextra` 零警告；`n == 0` 时你的实现要明确选择返回 `NULL` 还是可安全 `free` 的指针，并把这个选择写进注释；再用 `-fsanitize=address` 跑一遍，确认没有越界和泄漏。

## 七、一句话总结

- 指针 = 地址 + 类型，类型决定解引用宽度和 `p + 1` 的步长。
- 生命周期由存储区决定，不由指向它的指针决定；`free` 之后指针不变、内容未必清空。
- 数组一旦退化成形参，`sizeof` 就只剩指针宽度，长度必须另传。
- `const` 在 `*` 左边约束值、在 `*` 右边约束指针。
- 所有权要显式：谁分配谁释放，其他人只借用。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/c)
- 🧭 章节导航：[← 返回总览：C / C++ 系统与内存实战总览](/blog/posts/c-roadmap-00-overview/) ｜ [路线目录](/blog/c-roadmap/) ｜ [下一篇：02 · 字符串与内存管理：从 \0 约定到所有权 →](/blog/posts/c-roadmap-02-strings-and-allocation/)
