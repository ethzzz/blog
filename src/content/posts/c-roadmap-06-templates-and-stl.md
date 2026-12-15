---
title: "06 · C++ 模板与 STL 容器：实例化、复杂度与迭代器失效"
published: 2026-12-10T12:00:00+08:00
description: "一个统计服务上线三天，内存曲线一路往上爬，最后被 OOM killer 干掉。代码里没有任何 new，只有一段看起来最普通的查询："
tags: ["C/C++", "进阶", "学习路线"]
category: "C/C++学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[C / C++ 系统与内存实战](/blog/c-roadmap/) · 阶段 2（进阶）· 预计 50 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/c)。

## 一、先看一个会出事的场景

一个统计服务上线三天，内存曲线一路往上爬，最后被 OOM killer 干掉。代码里没有任何 `new`，只有一段看起来最普通的查询：

```cpp
std::unordered_map<std::string, int> cache;
int hits_of(const std::string &key) {
    return cache[key];          /* 只是想读一下 */
}
```

`operator[]` 在 key 不存在时会**插入一个默认值**。于是每来一个没命中过的 key，缓存就多一条 `{key, 0}`；上游传的是带时间戳的 key，几乎每个都不同，缓存无限膨胀。没有人写过「插入」，但每次「读」都在写。

第二个场景更直接，程序偶发崩溃在 `push_back` 附近：

```cpp
for (auto it = v.begin(); it != v.end(); ++it) {
    if (*it % 2 == 1) v.push_back(*it);
}
```

`push_back` 可能触发扩容：重新申请一块更大的内存，把元素搬过去，释放旧内存。此时 `it` 还指着已经释放的旧缓冲区，`*it` 是 use-after-free；`v.end()` 也变了，循环条件本身失效。这类 bug 在数据量小的时候跑一万次都不复现，一上量就崩。

第三个场景是选型错误。有人把 10 万条记录塞进 `std::map` 当查找表，每次请求查一次，P99 从 8ms 涨到 40ms。换成 `std::unordered_map` 之后回到 9ms。同样叫「查找」，一个每次比较字符串、沿树指针跳 17 层，一个算一次哈希直接命中桶。

第四类事故发生在编译期：模板函数写在 `.cpp` 里，调用方 `#include` 了头文件里的声明，编译全过，链接报 `undefined reference to 'int clamp_value<int>(int, int, int)'`。这不是「代码写错了」，而是模板的实例化机制决定的——后面会讲清楚为什么。

## 二、原理：模板是编译期的代码生成规则

模板本身不是代码，是一份「怎么生成代码」的规则。编译器看到 `clamp_value(5, 1, 3)` 时，用 `T = int` 把模板**实例化**成一份真正的函数，再编译它；看到 `clamp_value(2.5, 1.0, 3.0)` 时再实例化一份 `T = double`。这个过程完全发生在编译期，所以：

- 实例化需要看到模板的**完整定义**，只看到声明不够。这就是「模板实现要放头文件」的全部原因，不是什么玄学。
- 每个翻译单元各自实例化，链接器再把重复的弱符号合并成一份。所以模板代码会让编译时间和二进制体积同时膨胀。
- 如果一定要把定义放 `.cpp`，可以用**显式实例化** `template int clamp_value<int>(int, int, int);` 在那个 `.cpp` 里生成一份，并在头文件里用 `extern template` 告诉其他翻译单元「别再自己生成了」。这是减少编译时间的常规手段。

类模板还有特化。**全特化** `template <> struct TypeName<int>` 固定所有参数，只匹配 `int`；**偏特化** `template <typename T> struct TypeName<T *>` 只固定「是指针」这一件事，匹配所有 `T*`。注意函数模板只能全特化，不能偏特化——想对「指针」单独处理，正确做法是写重载，而不是特化。

模板参数替换失败时的规则叫 SFINAE（substitution failure is not an error）：编译器在候选集里替换模板参数，如果某个候选替换失败，只把这个候选移出重载集，而不是让整个编译失败。`std::enable_if` 就是靠这条规则做条件编译的。C++17 的 `if constexpr` 把这件事变得直白：条件为假的分支**根本不会被实例化**，所以分支里可以写只对某些类型合法的代码。C++20 的 concepts 是同一需求的语法层收口，本质仍是「让不满足约束的候选安静退出」。

容器方面，记住三张表就够了。

| 容器 | 底层结构 | 查找 | 插入/删除 | 内存布局 |
| --- | --- | --- | --- | --- |
| `vector` | 连续数组 | 下标 O(1)，查找 O(n) | 尾部均摊 O(1)，中间 O(n) | 连续，缓存最友好 |
| `map` | 红黑树 | O(log n) | O(log n) | 每节点一次堆分配，指针跳转 |
| `unordered_map` | 哈希桶 + 链 | 平均 O(1)，最坏 O(n) | 平均 O(1) | 桶数组 + 节点，仍非连续 |

迭代器失效规则是选型的另一半：`vector` 一旦扩容，所有迭代器、指针、引用全部失效；`erase` 让被删位置及之后的全部失效。`map` 插入不影响已有迭代器，`erase` 只失效被删的那个；`unordered_map` 的插入一般不失效，但一旦触发 rehash，所有迭代器都失效，而**引用和指针仍然有效**（标准明确保证），因为节点本身没有搬家，只是桶数组重排。`list` 只有被删的那个失效。记不住细节时记一句：连续存储的容器，扩容就全废；节点型容器，删谁废谁。

## 三、代码逐行

先看那个会崩的循环，以及修法：

```cpp
std::vector<int> v{1, 2, 3, 4};
for (auto it = v.begin(); it != v.end(); ++it) {   /* 扩容后 it 与 end() 双双失效 */
    if (*it % 2 == 1) v.push_back(*it);
}

std::vector<int> out;                              /* 修法一：先收集，再追加 */
for (int x : v) if (x % 2 == 1) out.push_back(x);
v.insert(v.end(), out.begin(), out.end());

v.erase(std::remove_if(v.begin(), v.end(),         /* 修法二：删除用 erase-remove */
                       [](int x) { return x % 2 == 0; }),
        v.end());
```

1. `for (auto it = v.begin(); ...)` 里的 `it` 是指向缓冲区内部的裸指针包装。`push_back` 触发扩容后，旧缓冲区被 `free`，`it` 变成悬垂迭代器，`*it` 和 `++it` 都是未定义行为。
2. `it != v.end()` 每次循环都会重新取 `end()`，看起来「自适应」，但扩容后 `end()` 指向新缓冲区，`it` 指向旧缓冲区，两个不同对象的指针比较本身就没有意义，循环可能立刻结束，也可能永远不结束。
3. 修法一先遍历、把要追加的元素收进 `out`，遍历结束后再一次性 `insert`。此时没有任何迭代器在使用中，扩容无所谓。
4. 修法二针对删除：在循环里逐个 `erase` 是 O(n²)（每次都要把后面的元素前移）；`std::remove_if` 把所有保留元素前移压实，返回新的逻辑结尾，再 `erase` 一次截断，整体 O(n)。
5. `v.erase(remove_if(...), v.end())` 这一对是固定搭配，只写 `remove_if` 不会改变 `size()`，容器尾部会留下「被移走的空洞」，是另一个经典 bug。
6. `out` 没有 `reserve`，追加过程中会扩容，但这里不持有任何指向它的迭代器，所以安全；如果对性能敏感，`out.reserve(v.size())` 能省掉几次搬家。


## 完整示例代码

```cpp
// c-06：模板实例化、容器复杂度与迭代器失效（C++17）
// 编译：g++ -std=c++17 -Wall -Wextra -O2 c06.cpp -o c06
#include <algorithm>
#include <iostream>
#include <map>
#include <string>
#include <type_traits>
#include <unordered_map>
#include <vector>

// 1) 函数模板：不是函数，是生成函数的规则；T 由调用点推导
template <typename T>
T clamp_value(T v, T lo, T hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

// 2) 类模板：主模板 + 全特化 + 偏特化
template <typename T>
struct TypeName {
    static const char *get() { return "other"; }
};

template <>
struct TypeName<int> {                 // 全特化：T 必须精确是 int
    static const char *get() { return "int"; }
};

template <typename T>
struct TypeName<T *> {                 // 偏特化：只固定「是指针」这一件事
    static const char *get() { return "pointer"; }
};

// 3) if constexpr（C++17）：编译期分支，没走到的分支不会被实例化
template <typename T>
std::string describe(const T &v) {
    if constexpr (std::is_integral<T>::value) {
        return "integral:" + std::to_string(v);
    } else {
        return std::string("other:") + v;   // T 非整数时才实例化这一支
    }
}

int main() {
    // 4) 两次调用生成两份 clamp_value，实例化发生在编译期
    std::cout << clamp_value(5, 1, 3) << ' ' << clamp_value(2.5, 1.0, 3.0) << '\n';

    std::cout << TypeName<int>::get() << ' ' << TypeName<int *>::get() << ' '
              << TypeName<double>::get() << '\n';

    std::cout << describe(42) << ' ' << describe(std::string("abc")) << '\n';

    // 5) vector：连续内存，push_back 超过容量就搬家，之前的指针全部悬空
    std::vector<int> v;
    v.reserve(4);
    for (int i = 0; i < 4; ++i) v.push_back(i);
    const int *p = v.data();
    v.push_back(4);                    // 第 5 个元素触发扩容（4 -> 8）
    std::cout << "size=" << v.size() << " cap=" << v.capacity()
              << " moved=" << (v.data() != p) << '\n';   // moved=1：p 已悬空

    // 6) 先按最终规模 reserve，指针才稳定
    std::vector<int> w;
    w.reserve(8);
    for (int i = 0; i < 5; ++i) w.push_back(i);
    int *q = w.data();
    w.push_back(5);                    // 容量还够，不搬家
    std::cout << "same=" << (w.data() == q) << " cap=" << w.capacity() << '\n';

    // 7) 删除元素用 erase-remove（C++20 起可以直接 std::erase_if）
    w.erase(std::remove_if(w.begin(), w.end(), [](int x) { return x % 2 == 0; }),
            w.end());
    std::cout << "after erase:";
    for (int x : w) std::cout << ' ' << x;
    std::cout << '\n';

    // 8) map 有序、O(log n)；unordered_map 平均 O(1)，rehash 不失效引用
    std::map<std::string, int> ordered;
    std::unordered_map<std::string, int> hashed;
    ordered["a"] = 1;
    hashed["a"] = 1;
    const int &ref = hashed["a"];
    for (int i = 0; i < 1000; ++i) hashed["k" + std::to_string(i)] = i;
    std::cout << "hashed size=" << hashed.size() << " ref_ok=" << (ref == 1) << '\n';

    // 9) operator[] 会插入默认值：查询请用 find / count / contains
    std::cout << "find b: " << (ordered.find("b") == ordered.end() ? "缺" : "有");
    ordered["b"];                      // 悄悄插入 {b, 0}
    std::cout << " 之后 size=" << ordered.size() << '\n';

    // 10) 有序容器才能做范围查询：unordered_map 只有等值查找
    ordered["c"] = 3;
    const auto it = ordered.lower_bound("b");
    std::cout << "lower_bound(b)=" << (it != ordered.end() ? it->first : std::string("none"))
              << '\n';
    return 0;
}
```

## 四、三个常见误区

### 误区一：模板定义放 `.cpp`，头文件只留声明

现象：编译每个文件都通过，链接报 `undefined reference to 'void foo<int>(int)'`，而且报错里带着尖括号，看起来像编译器坏了。原因：实例化需要完整定义，调用方所在的翻译单元只看到声明，生成不出 `foo<int>` 的代码；定义所在的 `.cpp` 又没人调用它，编译器也不会主动实例化。正确做法是把定义放头文件；确实要藏起来时，在 `.cpp` 里显式实例化，并在头文件里用 `extern template` 抑制重复实例化。

### 误区二：在 `vector` 里存指针或迭代器，跨 `push_back` 继续用

现象：循环里偶尔读到垃圾值，或者崩溃在完全无关的代码行。原因：扩容时整块内存搬家，旧地址上的对象已经析构，指针、引用、迭代器全部悬垂。正确做法是提前 `reserve` 到已知规模、改用下标访问，或者换用引用稳定的容器（`std::deque` 在两端插入时引用稳定，`std::list` 完全不搬家）。注意 `reserve` 只是「一次性买够」，后续超过容量照样搬家。

### 误区三：把 `operator[]` 当查询，或者无脑认为 `unordered_map` 一定更快

现象：缓存越用越大，或者 `if (m[key] == 0)` 把「不存在」和「值为 0」混为一谈；另一头，几十条数据也用 `unordered_map`，反而比线性扫描慢。原因：`operator[]` 语义是「取或插入」，不存在就插入默认值；哈希表有建表、哈希计算、桶数组的内存开销，数据量小的时候这些固定成本超过线性扫描。正确做法是查询用 `find`/`count`（C++20 起还有 `contains`），小规模数据直接用 `vector` 加线性查找，需要有序遍历或范围查询才选 `map`。

## 五、边界与代价

模板的代价首先在编译期。每个实例化都是一份真实代码，`std::vector<int>`、`std::vector<std::string>`、`std::vector<MyType>` 是三份互不相干的实现；一个被几十处调用的模板函数，二进制里就有几十份副本。模板报错也是成本：一个类型不匹配可能展开成上百行「in instantiation of」，读错误要从最后一行往上找根因。工程上的对策是把与类型无关的逻辑抽成普通函数、把重活放进 `.cpp`，头文件里只留薄薄一层转发——这就是「不要在头文件里写无谓的模板实现细节」的实际含义。

容器的代价在内存布局。`std::map` 每个节点要存左右子指针、颜色位和你的键值：一个 `{int, int}` 的节点，光树结构就占 32 字节，加上键值和分配器的块头，堆上通常要 48 字节左右，而 `vector` 里一个元素只要 8 字节。十万条数据，`map` 要 4.8MB 并且遍历时不断跳指针（每次跳转基本都是一次缓存未命中），`vector` 只要 0.8MB 且顺序扫描能跑满预取器。所以「需要有序遍历」不等于「必须用 map」：一次性排序一个 `vector` 再二分，往往比长期维护一棵树更快，这也是 LSM 类存储引擎的常见做法。

`unordered_map` 的代价是哈希质量与最坏情况。哈希函数差、或者键被攻击者控制时，所有键落进同一个桶，查找退化成 O(n)；rehash 是一次性的大分配，会造成延迟毛刺，已知规模时用 `reserve` 提前定桶数。它也不支持范围查询和有序遍历，需要「按 key 排序输出」时还得再排一次。

反例：一个只有 8 个配置项、每次请求查一遍的表，用 `std::unordered_map<std::string, int>` 存。建表要分配桶数组，每次查找要算字符串哈希，8 条数据线性扫一遍早就结束了。这种规模的正确写法是 `std::array<std::pair<std::string_view, int>, 8>` 加一个循环，或者干脆 `if/else`。

## 六、动手任务

实现一个词频统计，用三种容器各做一遍，并用同一份输入验证结果一致：

输入（写在代码里即可）：

```text
the quick brown fox jumps over the lazy dog the fox
```

要求与验收：

1. 用 `std::map<std::string, int>` 统计，按 key 有序输出：`dog:1 fox:2 jumps:1 lazy:1 over:1 quick:1 the:3`。
2. 用 `std::unordered_map<std::string, int>` 统计，把结果拷进 `vector` 再按次数降序、次数相同按字典序升序排序，输出前 3 名：`the:3 fox:2 dog:1`。
3. 用「`vector<pair<string,int>>` + 排序 + 二分查找」实现同样的查询，对比三者在 100 万次随机查询下的耗时（用 `std::chrono::steady_clock` 粗测，不要求具体数字，只记录相对关系）。
4. 故意写一个会失效的版本：在遍历 `vector` 的同时 `push_back`，用 `-D_GLIBCXX_DEBUG` 或 AddressSanitizer 跑一次，把报错原文记下来；再改成「先收集后追加」，确认不再报错。
5. 把 `cache[key]` 改成 `cache.find(key)`，验证不再有「查询导致 size 增长」的现象。

验收标准：三个版本结果完全一致，且你能解释为什么在 100 万次查询下 `vector + 二分` 有时能追上甚至超过 `map`。

## 七、一句话总结

- 模板是编译期的代码生成规则，实例化必须看到完整定义，所以实现放头文件；要藏实现就用显式实例化加 `extern template`。
- 全特化固定全部参数，偏特化只固定一部分且只适用于类模板，函数模板的「偏特化」用重载代替。
- `vector` 扩容会让所有迭代器、指针、引用失效；`map` 插入不影响已有迭代器；`unordered_map` 的 rehash 只失效迭代器、不失效引用。
- 查询用 `find`/`count`，别用 `operator[]`——后者的语义是「取或插入」。
- 选型看访问模式：连续遍历和随机下标用 `vector`，有序与范围查询用 `map`，纯等值高频查找用 `unordered_map`，数据量很小时线性扫描最快。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/c)
- 🧭 章节导航：[← 上一篇：05 · 编译、链接与头文件：从预处理到符号解析](/blog/posts/c-roadmap-05-compile-link-and-headers/) ｜ [路线目录](/blog/c-roadmap/) ｜ [下一篇：07 · 内存 bug 排查：段错误与内存泄漏 →](/blog/posts/c-roadmap-07-memory-bug-debugging/)
