---
title: "03 · C++ 的 RAII：为什么 C++ 能少犯内存错"
published: 2026-12-10T10:30:00+08:00
description: "三个现象：异常路径上 delete 被跳过、new[] 配了 delete、拷贝一个持有裸指针的对象之后双重释放。"
tags: ["C/C++", "入门", "学习路线"]
category: "C/C++学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[C / C++ 系统与内存实战](/blog/c-roadmap/) · 阶段 1（入门）· 预计 50 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/c)。

## 一、先看一个会出事的场景

三个现象：异常路径上 `delete` 被跳过、`new[]` 配了 `delete`、拷贝一个持有裸指针的对象之后双重释放。

场景一，异常路径上的泄漏：

```cpp
void load(const char *path) {
    std::FILE *f = std::fopen(path, "rb");
    if (f == nullptr) throw std::runtime_error("open failed");
    char *buf = new char[4096];
    if (std::fread(buf, 1, 4096, f) == 0)
        throw std::runtime_error("read failed");   /* buf 和 f 都没有释放 */
    delete[] buf;
    std::fclose(f);
}
```

只要 `fread` 失败，一块堆内存和一个文件描述符就同时泄漏。如果这个函数在长驻服务里每分钟被调用一次、每次都撞上同一个坏文件，一天就是 1440 个句柄，几天后 `fopen` 开始返回空指针，日志里全是「打开文件太多」。C 的常规解法是在函数末尾放一个 `cleanup` 标签，所有失败路径 `goto` 过去；C++ 的解法是让资源的生命周期等于对象的生命周期，异常怎么飞都绕不过析构。

场景二，`new[]` 配 `delete`。数组的释放要销毁 n 个元素，分配时编译器记下了元素个数，用标量 `delete` 去释放它是未定义行为。ASan 会直接报 `alloc-dealloc-mismatch`，而没有开 sanitizer 时，堆元数据可能被悄无声息地破坏，十分钟后崩在完全无关的模块里。

场景三，拷贝一个持有裸指针的对象：

```cpp
Buffer a(4);
Buffer b = a;    /* 编译器生成的拷贝构造：逐成员复制，两个指针指向同一块内存 */
```

离开作用域时 `a` 和 `b` 的析构函数都会释放同一块内存，第二次释放触发 `free(): double free detected` 然后 abort。根因不是「忘了写析构函数」，而是「写了析构函数，却没有管拷贝」。

## 二、原理：它到底怎么运作

构造函数在对象生命周期开始时运行，析构函数在结束时运行。局部对象的析构由作用域结束触发；抛异常时一样会析构——异常从 `throw` 点向外传播，每退出一层作用域，该层已经构造完成的自动对象按构造的逆序被析构，这个过程叫栈展开（stack unwinding）。所以「把释放写进析构函数」等价于「无论正常返回还是异常返回都会释放」，这是 RAII 能成立的全部基础。

RAII 就是把这个观察制度化：构造函数获取资源，析构函数释放资源，资源的生命周期自动等于对象的生命周期。文件、互斥锁、socket、堆内存、数据库连接全都适用。标准库通篇都是这个模式：`std::string` 管字符数组，`std::vector` 管连续内存，`std::lock_guard` 管互斥量，`std::unique_ptr` 管单个对象，`std::fstream` 管文件句柄。

析构的边界必须说清楚：只有自动对象和静态对象会被析构；`std::exit` 不会析构局部对象；`longjmp` 会跳过析构；通过基类指针 `delete` 派生对象时，如果基类析构函数不是 virtual，是未定义行为；析构函数里抛异常，而此刻已经在栈展开中，程序直接 terminate。这些不是 RAII 的缺陷，而是「对象没有被正常销毁」的场合，任何依赖析构的设计在这些地方都会失效。

拷贝与移动：编译器默认生成的拷贝构造和拷贝赋值是逐成员复制，对裸指针就是复制地址；默认移动对指针成员同样是复制地址，同时让源对象保持不变。所以要自己定义：Rule of 3 是「需要析构函数，就一并定义拷贝构造和拷贝赋值」；Rule of 5 再加移动构造与移动赋值；Rule of 0 是不直接持有资源，交给标准容器和智能指针，五个函数一个都不写。现代 C++ 首选 Rule of 0，因为手写移动有三个容易漏的细节——源对象置空、自赋值检查、标记 noexcept。

顺带说一句异常安全的三个等级，面试和 code review 都常问：不泄漏、对象仍可用，叫基本保证；失败后对象仍处于操作之前的状态，叫强保证；承诺不抛异常，叫不抛保证。`std::vector::push_back` 提供的是强保证，做法是「先分配新块、把元素移动过去、成功后再交换」，而交换那一步必须不抛异常——这才是移动构造要标 `noexcept` 的真实原因，不是为了代码好看。

所有权的三种表达：`unique_ptr` 独占，不可拷贝、只能移动，大小与裸指针相同；`shared_ptr` 共享，内部有控制块保存强引用计数与弱引用计数，拷贝时原子增减；裸指针或引用表示「不拥有，只是借用」。函数参数用 `const T &` 表示借用，返回值用 `unique_ptr` 表示移交所有权，成员用值或 `unique_ptr` 表示拥有，三者不要混着用。

`shared_ptr` 的循环引用：两个对象互相持有对方的 `shared_ptr`，强引用计数永远不归零，两个对象都不会析构，内存就泄漏了。打破的办法是把一端改成 `weak_ptr`：它不增加强引用计数，使用前用 `lock()` 提升成 `shared_ptr`，提升失败说明对象已经销毁，这正是「观察者不延长被观察者寿命」的表达方式。

## 三、代码逐行

完整源码见本节代码区，核心是一个不可拷贝、可移动的 `Buffer`，加上异常路径与两种智能指针的对照。关键行逐个看：

- `explicit Buffer(std::size_t n) : data_(new int[n]()), n_(n)`：构造即获取资源；`new int[n]()` 的值初始化让元素全为 0；`explicit` 阻止 `int` 被隐式转换成 `Buffer`。
- `~Buffer() { delete[] data_; }`：析构即释放，`delete[]` 必须与 `new[]` 配对；对象无论怎样离开作用域，这一行都会执行。
- `Buffer(const Buffer &) = delete;`：从类型层面禁止「两个对象拥有一块内存」，把运行时事故变成编译错误，这是 RAII 最值钱的地方。
- `Buffer(Buffer &&other) noexcept`：移动构造偷走指针后立刻把 `other.data_` 置空；不置空，`other` 析构时就会二次释放。
- `if (this != &other)`：移动赋值必须先判自赋值，否则 `delete[] data_` 删掉的正是马上要搬过来的那块内存。
- `throw std::runtime_error("boom")`：异常离开 `may_throw`，局部对象 `b` 仍然被析构，输出顺序可以直接验证这一点。
- `owners.push_back(std::move(p))`：转移之后 `p` 变成空指针，所有权已经不在它手上。
- `sp.use_count()`：依次打印 1、2、1，对应「拷贝一次、内层作用域结束」两个事件。


## 完整示例代码

```cpp
// c-03.cpp —— RAII：把资源生命周期绑定到对象生命周期
// 编译：g++ -std=c++17 -Wall -Wextra -g c-03.cpp -o c-03
//   或：clang++ -std=c++17 -Wall -Wextra -g c-03.cpp -o c-03
#include <cstddef>
#include <cstdio>
#include <memory>
#include <stdexcept>
#include <utility>
#include <vector>

class Buffer {
public:
    explicit Buffer(std::size_t n) : data_(new int[n]()), n_(n) {
        std::printf("  Buffer(%zu) 构造\n", n_);
    }
    ~Buffer() {
        std::printf("  Buffer(%zu) 析构\n", n_);
        delete[] data_;
    }

    // 资源不可复制：两个对象会释放同一块内存
    Buffer(const Buffer &) = delete;
    Buffer &operator=(const Buffer &) = delete;

    // 移动 = 偷走指针，并把源对象置空（否则源对象析构时二次释放）
    Buffer(Buffer &&other) noexcept : data_(other.data_), n_(other.n_) {
        other.data_ = nullptr;
        other.n_ = 0;
    }
    Buffer &operator=(Buffer &&other) noexcept {
        if (this != &other) {            // 自赋值时先 delete 会删掉要搬的内存
            delete[] data_;
            data_ = other.data_;
            n_ = other.n_;
            other.data_ = nullptr;
            other.n_ = 0;
        }
        return *this;
    }

    int &operator[](std::size_t i) { return data_[i]; }
    std::size_t size() const { return n_; }

private:
    int *data_;
    std::size_t n_;
};

static void may_throw(bool boom) {
    Buffer b(3);                        // 无论怎么离开作用域，b 都会析构
    b[0] = 42;
    if (boom) throw std::runtime_error("boom");
    std::printf("  no throw, b[0]=%d\n", b[0]);
}

int main() {
    std::printf("1) 异常路径\n");
    try {
        may_throw(true);
    } catch (const std::exception &e) {
        std::printf("  caught: %s\n", e.what());
    }

    std::printf("2) unique_ptr 转移所有权\n");
    {
        auto p = std::make_unique<Buffer>(2);
        std::vector<std::unique_ptr<Buffer>> owners;
        owners.push_back(std::move(p));  // 转移后 p 为空
        std::printf("  p is %s, owners=%zu\n", p ? "non-null" : "null", owners.size());
    }

    std::printf("3) shared_ptr 引用计数\n");
    {
        auto sp = std::make_shared<Buffer>(1);
        std::printf("  use_count=%ld\n", static_cast<long>(sp.use_count()));
        {
            auto sp2 = sp;               // 拷贝：计数 +1
            std::printf("  use_count=%ld\n", static_cast<long>(sp.use_count()));
        }
        std::printf("  use_count=%ld\n", static_cast<long>(sp.use_count()));
    }

    std::puts("4) end of main");
    return 0;
}
```

## 四、三个常见误区

### 误区一：以为 `shared_ptr` 是线程安全的

控制块里的引用计数是原子的，多个线程同时拷贝、销毁 `shared_ptr` 不会把计数搞坏；但它指向的那个对象没有任何保护，两个线程同时修改同一个 `Buffer` 照样是数据竞争。另外，到处用 `shared_ptr` 会让对象的释放时机变成「最后一个持有者说了算」，生命周期变得不可预测。

### 误区二：以为「写了析构函数」就万事大吉

写了析构函数却没禁止拷贝，编译器生成的拷贝构造仍然逐成员复制指针，两个对象析构同一块内存。Rule of 3 说的就是这件事：析构、拷贝构造、拷贝赋值是一组，动一个就要想另外两个；不想手写就 `= delete`，或者换成 `unique_ptr` 成员让编译器自动处理。编译器不会因为你写了析构函数就停止生成拷贝构造，这一点和「有垃圾回收就没人管内存」的直觉正好相反。

### 误区三：以为析构函数在任何情况下都会执行

`std::exit` 不析构局部对象；`longjmp` 直接跳走；基类析构不是 virtual 时，通过基类指针 `delete` 派生对象是未定义行为，派生部分的析构不会执行。RAII 依赖「作用域正常退出」这个前提，跨语言边界、信号处理、`setjmp` 这些地方要单独设计，不能指望析构兜底。

## 五、边界与代价

`shared_ptr` 的成本是实打实的：控制块要额外分配（`make_shared` 把对象和控制块合并成一次分配），每次拷贝都要原子增减计数，对象的释放时机由最后一个持有者决定。循环引用会泄漏，全局 `shared_ptr` 的析构顺序跨编译单元不确定，可能在你以为「已经初始化」的静态对象里拿到空指针。

RAII 也不是万能的。有些资源必须在精确的时刻释放，比如事务提交前必须关闭文件、必须在 fork 前释放锁，这种场合需要显式的 `close()`，并让析构函数容忍「已经关闭」的状态；析构函数不应该抛异常，所以它也无法把「关闭失败」报告给调用方，只能记日志。与 C API 交互时，`unique_ptr` 要配自定义 deleter，否则默认的 `delete` 会用在 `fopen` 返回的指针上。

反例：一个只在函数内活三行的临时缓冲区，用 `shared_ptr` 持有。它既多了一次控制块分配，又让所有权变得模糊，读代码的人会以为这块内存要传出去。用栈上的 `std::array` 或 `std::vector` 更清楚，也更快。判断标准可以很直接：如果这个对象从来不需要被两个地方同时拥有，它就不该出现 `shared_ptr`。

## 六、动手任务

把开头的 `fopen` 版本改成一个 `File` 类：构造函数接收路径并打开，失败就抛 `std::runtime_error`；析构函数关闭并在关闭时打印一行；删除拷贝构造和拷贝赋值；实现移动构造与移动赋值，移动后源对象的句柄置空。在 `main` 里用 `try`/`catch` 让 `File` 在作用域中途抛异常，确认「关闭」一定被打印，且只打印一次。

验收：`g++ -std=c++17 -Wall -Wextra` 零警告；故意把移动构造里的置空删掉，观察是否出现第二次关闭（或崩溃），再把置空补回去；最后用 `-fsanitize=address` 跑一遍确认没有泄漏。

## 七、一句话总结

- RAII = 构造获取、析构释放；异常时的栈展开保证析构照样执行。
- 默认拷贝是逐成员复制，持资源的类要么写 Rule of 5，要么直接 Rule of 0。
- `unique_ptr` 表达独占且零开销，`shared_ptr` 表达共享但有计数成本。
- `shared_ptr` 循环引用必然泄漏，用 `weak_ptr` 打断环。
- 别用 `shared_ptr` 表达「可能为空」或「只是借用」，那是裸指针和引用的职责。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/c)
- 🧭 章节导航：[← 上一篇：02 · 字符串与内存管理：从 \0 约定到所有权](/blog/posts/c-roadmap-02-strings-and-allocation/) ｜ [路线目录](/blog/c-roadmap/) ｜ [下一篇：04 · 结构体与内存布局：对齐、填充与缓存行 →](/blog/posts/c-roadmap-04-struct-layout-and-alignment/)
