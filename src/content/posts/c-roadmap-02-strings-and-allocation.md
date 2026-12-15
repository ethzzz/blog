---
title: "02 · 字符串与内存管理：从 \\0 约定到所有权"
published: 2026-12-10T10:00:00+08:00
description: "四个现象：结构体的用户名字段被写爆、把 snprintf 的返回值当成写入长度、strncpy 不留结尾、用 sizeof 算字符串长度。"
tags: ["C/C++", "入门", "学习路线"]
category: "C/C++学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[C / C++ 系统与内存实战](/blog/c-roadmap/) · 阶段 1（入门）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/c)。

## 一、先看一个会出事的场景

四个现象：结构体的用户名字段被写爆、把 `snprintf` 的返回值当成写入长度、`strncpy` 不留结尾、用 `sizeof` 算字符串长度。

场景一，最经典的一类越界。结构体里 `char name[16]` 存用户名，注册接口不做长度校验：

```c
struct User {
    char name[16];
    int  is_admin;      /* 0 普通用户，1 管理员 */
};
struct User u = {0};
strcpy(u.name, argv[1]);   /* argv[1] 有 20 个字符 */
```

多出来的字节按内存布局覆盖后面的字段，攻击者构造一个 19 字符的用户名就能把 `is_admin` 写成非零。这类 bug 在本地测试时往往不崩，因为多写的几个字节只是盖住了相邻的填充或另一个字段，数据悄悄变了，直到某天权限判断出现一个「不该有权限的账号」。开 `-fsanitize=address` 会立刻报 `stack-buffer-overflow`，并指出越界的字节数。

场景二，把返回值用错：

```c
char buf[8];
int n = snprintf(buf, sizeof buf, "%s", "0123456789");
buf[n] = '\0';    /* n 是 10，buf 只有 8 字节 */
```

`snprintf` 返回的是「假如缓冲区足够大，本应写入多少个字符」，不是实际写入数。这一行 `buf[n]` 直接越界写，还会破坏 `buf` 后面的栈数据。正确的判断是：`n < 0` 表示编码错误，`(size_t)n >= sizeof buf` 表示结果被截断。

场景三，`strncpy` 不是安全版 `strcpy`：

```c
char dst[4];
strncpy(dst, "abcdef", sizeof dst);
printf("%s", dst);   /* dst 里没有结尾符，printf 会一直往后读 */
```

源串长度大于等于 n 时，`strncpy` 既不补结尾符也不报错。它原本是为「定长字段清零填充」设计的：源串短于 n 时把剩余字节全填 0，适合写进磁盘的定长记录，但不适合当普通字符串用。所以它只适合「定长记录」，不适合「字符串」——名字里带 `str` 并不代表它能安全处理任意字符串。

场景四，长度算错。`strlen("abc")` 是 3，`sizeof "abc"` 是 4，因为字面量包含结尾的 `\0`；对 `char *p` 求 `sizeof` 得到的是指针宽度，对 `char arr[100]` 求 `sizeof` 得到的是容量 100。三种「长度」混用，就会出现「复制了 8 个字节却以为复制了整串」这种事故。这些问题的共同点是：编译器一律不拦，运行时也未必当场报错，边界被踩坏之后往往以「数据变了」而不是「程序崩了」的形式出现。

## 二、原理：它到底怎么运作

C 没有字符串类型，只有「以 `\0` 结尾的 `char` 数组」这个约定。所有 `str` 开头的函数都靠它工作：`strlen` 从指针开始逐字节找第一个 0，复杂度 O(n)，所以循环里反复调用 `strlen` 会退化成 O(n²)；`strcpy` 逐字节复制到遇到 0 为止，它根本不知道目标缓冲区多大；`strcat` 每次都要先扫到目标末尾，在循环里拼 n 段就是 O(n²)。

`std::string` 与 `char *` 是两套模型。`std::string` 自己管缓冲区、长度、容量：拷贝是深拷贝，析构自动释放，`c_str()` 返回的指针在下一次修改后可能失效。多数实现还有短字符串优化（SSO），把十几个字符以内的内容直接存在对象内部，不额外分配堆内存，所以小字符串的构造析构很便宜。如果确实要自己管一个会增长的字符串，标准做法是把「长度」和「容量」分成两个字段：长度是当前字符数，容量是已分配的字节数；追加前先判断 `len + need + 1 > cap`，不够就按翻倍或 1.5 倍扩容，扩容失败时保持原对象不变。把这两件事分开，才能做到「追加失败不影响已有内容」，也才能在调试时一眼看出是哪一步算错了。

合理的分层是：需要拼接、查找、切片时用 `std::string` 或 `std::vector<char>`；必须交给 C API（系统调用、第三方库、网络协议）时，用 `c_str()` 拿只读视图，并把长度一起传过去。手写缓冲区只在三种情况下有必要：不能动态分配（嵌入式、实时）、需要避免分配（热路径）、要写二进制格式。

`snprintf` 的契约值得背下来：返回「需要的长度，不含结尾符」；返回值大于等于 cap 说明被截断；cap 大于 0 时最多写 cap-1 个字符再补结尾符；cap 为 0 时什么都不写。这让你可以用两段式写法——先用 0 长度问需要多长，再分配，再写一次——彻底避免猜缓冲区大小。这也是为什么现代代码倾向「先算长度再分配」，而不是「分配一个够大的再祈祷」。`strcpy` 与 `strcat` 之所以危险，就是因为它们只有「复制到 0 为止」这一个终止条件，完全没有容量概念；而 `memcpy` 显式要求长度，责任清清楚楚，性能通常也更好，代价是结尾符要由调用方自己负责。

手动内存管理有三条规则。第一，谁分配谁释放，`malloc` 的返回值必须由同一层的 `free` 收尾；第二，一块内存同一时刻只能有一个所有者，其他人只持有借用指针，并且不能在所有者释放后继续使用；第三，所有失败路径都要清理，C 里通常用 `goto cleanup` 把释放集中到函数末尾，C++ 里靠析构函数自动完成。

泄漏与重复释放的定位思路：泄漏看「分配点与释放点是否配对」，ASan 的 LeakSanitizer 会在进程退出时打印未释放内存的分配栈；重复释放看 glibc 的 `free(): double free detected` 报错，再用 `-g` 编译拿到行号；越界读写靠 ASan 的 redzone 精确到字节。这些工具都要求带 `-g` 编译，否则只能看到一串地址。

## 三、代码逐行

完整源码见本节代码区，核心是「拼接时把长度算准、错误路径返回 NULL、调用方负责释放」。关键行逐个看：

- `size_t na = strlen(a), nb = strlen(b);`：两个长度各算一次，后面复用；如果写进循环条件，每次迭代都会重扫整串。
- `if (na > SIZE_MAX - nb - 1) return NULL;`：`na + nb + 1` 是无符号运算，溢出会回绕成一个很小的值，`malloc` 成功但后面的 `memcpy` 写出界，这是「堆溢出」最常见的来源。
- `char *out = malloc(na + nb + 1);`：加 1 是给结尾符，少加 1 就是 off-by-one，写满时正好越界一个字节，只有 ASan 才抓得到。
- `memcpy(out, a, na);`：只拷贝 na 个字节，不带 a 的结尾符，因为后面还会接着写。
- `memcpy(out + na, b, nb + 1);`：把 b 连结尾符一起搬过来，省掉单独补结尾的那一行，也不容易忘。
- `return snprintf(buf, cap, "%s/%s", dir, file);`：把「需要多长」原样交给调用方，调用方据此决定扩容还是接受截断。
- `const char *lit = "abc"; char arr[] = "abc";`：`sizeof lit` 是指针宽度，`sizeof arr` 是 4；同一个字面量，初始化指针和初始化数组得到的类型完全不同。
- `if (out == NULL) return NULL;`：分配失败时直接返回，让调用方决定重试还是报错；库函数最忌讳在这里 `exit`，它没有权力结束整个进程。
- `free(s); s = NULL;`：释放后立刻置空，是为了让后面误用时至少稳定地崩，而不是安静地读到别人的数据；真正的所有权仍然要靠接口约定。


## 完整示例代码

```c
/* c-02.c —— C 字符串：结尾符约定、边界与手动所有权
 * 编译：gcc -std=c11 -Wall -Wextra -g -fsanitize=address c-02.c -o c-02
 *   或：clang -std=c11 -Wall -Wextra -g -fsanitize=address c-02.c -o c-02
 */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* 拼接 a + b：成功返回新字符串（调用方 free），失败返回 NULL */
static char *str_join(const char *a, const char *b)
{
    size_t na = strlen(a);
    size_t nb = strlen(b);
    if (na > SIZE_MAX - nb - 1) return NULL;   /* na + nb + 1 溢出 */
    char *out = malloc(na + nb + 1);           /* +1 给结尾符 */
    if (out == NULL) return NULL;
    memcpy(out, a, na);                        /* 不含结尾符 */
    memcpy(out + na, b, nb + 1);               /* 连结尾符一起拷 */
    return out;
}

/* 返回需要的长度（不含结尾符）；cap 不足时截断写入 */
static int format_path(char *buf, size_t cap, const char *dir, const char *file)
{
    return snprintf(buf, cap, "%s/%s", dir, file);
}

int main(void)
{
    char name[16];
    int n = snprintf(name, sizeof name, "%s", "a-very-long-user-name");
    printf("n=%d cap=%zu name=[%s] len=%zu\n", n, sizeof name, name, strlen(name));
    /* n=21 cap=16 name=[a-very-long-us] len=15：截断但一定以结尾符收尾 */

    char *s = str_join("hello, ", "world");
    if (s == NULL) return 1;
    printf("s=[%s] len=%zu\n", s, strlen(s));       /* s=[hello, world] len=12 */
    free(s);
    s = NULL;

    char small[6];
    int need = format_path(small, sizeof small, "/var/log", "app.log");
    printf("need=%d small=[%s]\n", need, small);     /* need=16 small=[/var/] */

    char big[32];
    need = format_path(big, sizeof big, "/var/log", "app.log");
    printf("need=%d big=[%s]\n", need, big);         /* need=16 big=[/var/log/app.log] */

    const char *lit = "abc";
    char arr[] = "abc";
    printf("sizeof lit=%zu sizeof arr=%zu strlen(arr)=%zu\n",
           sizeof lit, sizeof arr, strlen(arr));     /* 64 位：8 4 3 */
    return 0;
}
```

## 四、三个常见误区

### 误区一：以为 `sizeof` 能算出字符串长度

`sizeof arr` 是数组容量（含结尾符），`sizeof p` 是指针宽度，只有 `strlen` 才是当前字符数。三者混用会写出「缓冲区明明够大却截断」或「以为复制了整串其实只复制了 8 字节」这类代码，而且都不会报错。

### 误区二：以为 `snprintf` 返回实际写入的字符数

返回值是「本应写入」的长度，可能大于 cap。把它当下标写 `buf[n]` 就是越界；把它当成功长度去切分日志，会静默丢掉真正的尾部。判断截断只能写 `(size_t)n >= cap`，判断失败只能写 `n < 0`。

### 误区三：以为 `strncpy` 是安全版 `strcpy`

它不保证结尾符，也不报告任何错误，本质是「定长字段复制」。要安全拼接用 `snprintf`；要定长复制，复制完自己补 `buf[cap - 1] = '\0'`。C11 的 `strcpy_s` 在附录 K 里，很多平台（包括 glibc 默认配置）不实现，跨平台代码不要依赖。判断标准很朴素：函数签名里没有长度参数，它就不可能安全地写目标缓冲区；遇到这种函数，要么换掉它，要么自己先把容量算清楚再调用。

## 五、边界与代价

`std::string` 的代价：超过 SSO 阈值后要一次堆分配；按值传参会复制整块字符数据；`c_str()` 的生命周期绑在对象上，对象被移动或修改后指针失效。`snprintf` 的代价：格式串解析比 `memcpy` 慢一个数量级，热路径上大量拼接应该预分配缓冲区再手写拷贝。

手写缓冲区不是原罪，问题在于「没有边界信息」。任何接受 `char *` 的接口都必须同时接受长度，否则就是留了一个溢出点给下一个人。反例：为了「省掉 `std::string` 的开销」，在日志热路径用固定 256 字节的栈缓冲区拼路径，结果长路径被无声截断，排查线上问题时最关键的那段信息正好丢了。这种场景应该用可增长缓冲区，或者把日志拆成分段写入。还有一类隐性代价是参数顺序：`snprintf` 的格式串和实参在编译器眼里是两个独立列表，类型检查只能做到有限程度；当一条拼接语句里有四个以上参数时，把 `dir` 和 `file` 传反非常常见，而两者类型相同，编译器不会提醒，只有测试能发现。

## 六、动手任务

实现 `int path_join(char *buf, size_t cap, const char *dir, const char *name)`：用 `snprintf` 拼出 `dir/name`，返回需要的长度（不含结尾符）。用三个用例验证：cap=32 时返回 16、`buf` 为 `/var/log/app.log`；cap=6 时返回 16、`buf` 为 `/var/`；cap=1 时返回 16、`buf` 为空串。再开 ASan 跑一遍，确认三种情况都没有越界。最后补一个边界用例：cap 恰好等于 17（16 个字符加结尾符）时，返回值仍是 16，但不属于截断——这一格最容易被 `>=` 和 `>` 写错，专门测它。

## 七、一句话总结

- C 字符串是「`char` 数组 + 结尾符」的约定，长度必须自己带着走。
- `strlen` 是 O(n)，`sizeof` 是容量，`snprintf` 返回的是「本应写入」的长度。
- `strncpy` 不保证结尾，`strcpy` 与 `strcat` 不知道边界，跨平台用 `snprintf`。
- 手动管理的三条规则：谁分配谁释放、单一所有者、失败路径也清理。
- `std::string` 与 `std::vector` 把这三条规则变成了类型系统的默认行为。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/c)
- 🧭 章节导航：[← 上一篇：01 · 指针与内存：地址、类型与所有权](/blog/posts/c-roadmap-01-pointers-and-memory/) ｜ [路线目录](/blog/c-roadmap/) ｜ [下一篇：03 · C++ 的 RAII：为什么 C++ 能少犯内存错 →](/blog/posts/c-roadmap-03-cpp-raii/)
