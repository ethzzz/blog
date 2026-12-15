---
title: "09 · 工程化：CMake、测试与跨平台"
published: 2026-12-10T13:30:00+08:00
description: "第一，本地 g++ main.cpp -o app 一切正常，推到 CI，CMake 构建报 undefined reference to cart::Cart::total_cents() const。原因不是代码，而是 CMa…"
tags: ["C/C++", "实战", "学习路线"]
category: "C/C++学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[C / C++ 系统与内存实战](/blog/c-roadmap/) · 阶段 3（实战）· 预计 50 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/c)。

## 一、先看一个会出事的场景

三个真实场景。

第一，本地 `g++ main.cpp -o app` 一切正常，推到 CI，CMake 构建报 `undefined reference to cart::Cart::total_cents() const`。原因不是代码，而是 CMakeLists 里 `add_executable(app src/main.cpp)` 漏了 `src/cart.cpp`。本地之所以能过，是因为有人手动把两个源文件一起传给了 g++。

第二，有人在 CMake 里写 `include_directories(include)` 加 `file(GLOB SRCS src/*.cpp)`。新加的文件不重新 configure 就不进构建，表现为我明明改了、跑起来还是旧行为；等某天重新 configure，又多编进了几个带 main 的文件，链接器报 `multiple definition of main`。

第三，Debug 构建正常，Release 构建偶发崩溃。因为 Release 定义了 NDEBUG 关掉 assert，而 -O2 让一处未定义行为真的崩了——Debug 下那块内存恰好可读。

三个场景的共同点是：**构建系统不是编译命令的别名，它是依赖关系的唯一真相源**。哪里没写对，错误就会在别人的机器、别人的配置上出现，而且报错信息指向的位置往往和真正的原因无关。

## 二、原理：它到底怎么运作

CMake 分两个阶段：configure 阶段读 CMakeLists，生成一套原生构建文件（Ninja、Makefile 或 Visual Studio 工程）；build 阶段调用编译器。所以改了 CMakeLists 没生效，通常是没重新 configure。而 `file(GLOB)` 的坑在于 CMake 只在 configure 时展开通配符，新增文件不会触发重新 configure；`CONFIGURE_DEPENDS` 可以缓解，但有性能代价，也不是所有生成器都可靠。

CMake 的核心抽象是 target（目标），不是目录。`add_library` 和 `add_executable` 创建节点，`target_link_libraries` 建立有向边。一个 target 携带四类使用要求（usage requirements）：包含目录、编译定义、编译选项、链接库。这些要求会沿着依赖边**传递**给消费者，这正是现代 CMake 与全局变量式 CMake 的分水岭。

依赖图必须是有向无环的。如果 A 库的源文件 include 了 B 的头文件，B 又反过来 include A，CMake 不会报错，它会照样建出两条边，然后在链接期或运行期以奇怪的方式失败；更常见的是两个库互相 target_link_libraries，静态库场景下链接顺序会让符号时有时无。发现循环依赖时，正确做法是抽出第三个 target 放公共部分，而不是反复调链接顺序。

可见性三档决定传递规则：PRIVATE 只作用于自己；PUBLIC 作用于自己和消费者；INTERFACE 只作用于消费者（header-only 库用它）。把 `include/` 写成 PRIVATE，库自己能编，但任何链接它的可执行文件都找不到头文件——这是最常见的库能编、app 编不过。

Debug 和 Release 不是两个开关，而是两套配置：单配置生成器看 `CMAKE_BUILD_TYPE`，多配置生成器看 `--config`。它们决定优化级别与宏定义，Release 通常带 `-O3 -DNDEBUG`，Debug 是 `-g`。两者行为不同是设计使然，不是 bug；但如果代码依赖 assert 做参数校验，Release 下等于没校验。

跨平台差异里最容易被忽略的是类型宽度：long 在 LP64（Linux、macOS 64 位）是 8 字节，在 LLP64（Windows 64 位）是 4 字节；char 在 x86 上默认有符号，在很多 ARM 平台上默认无符号；字节序只在多字节整数落盘或上网时才有影响。结论很朴素：要固定宽度的整数就用 cstdint 里的 std::int64_t，要处理字节序就显式转换，而不是把指针强转成另一种类型去读。

可复现构建是最后一层：同样的源码、同样的编译器版本、同样的依赖版本，产出同样的二进制。它要求固定标准（`CMAKE_CXX_STANDARD 17` 加 `CXX_EXTENSIONS OFF`，避免 gnu++17 的扩展）、固定依赖（锁 tag 而不是分支）、去掉路径与时间戳。

## 三、代码逐行

构建与运行：

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug
cmake --build build --config Debug
ctest --test-dir build --output-on-failure
```

1. `cmake_minimum_required(VERSION 3.20)` —— 声明策略版本。写低了会沿用旧策略（比如某些 option 的历史行为），写高了在旧 CMake 上直接报错。3.20 是 FetchContent 与生成器表达式都比较完整的起点。
2. `project(cart LANGUAGES CXX)` —— 只声明 C++。不写 C 就不会去找 C 编译器，跨平台时少一个依赖。
3. `set(CMAKE_CXX_STANDARD 17)` 加 `CXX_STANDARD_REQUIRED ON` 加 `CXX_EXTENSIONS OFF` —— 三行缺一不可：第一行只是希望，第二行拒绝降级（编译器不支持就报错，而不是悄悄用 C++14），第三行用 `-std=c++17` 而不是 `-std=gnu++17`，避免 GCC 扩展混进来导致 MSVC 编不过。
4. `add_library(cart src/cart.cpp)` —— 一个 target 就是一个构建单元。显式列出源文件，不用通配符：新增文件时构建系统立刻知道，不会出现改了没生效。
5. `target_include_directories(cart PUBLIC include PRIVATE src)` —— PUBLIC 的 include 让消费者自动获得头文件路径；PRIVATE 的 src 只给自己用，外部看不到实现目录。写反了就是实现细节泄漏。
6. 编译选项那几行用生成器表达式按编译器分支：MSVC 给 `/W4` 与 `/permissive-`，其他编译器给 `-Wall -Wextra -Wpedantic`。注意条件写作 `$<NOT:$<CXX_COMPILER_ID:MSVC>>`，而不是在 if 里手写两套；另外每个选项单独一条表达式，不要把多个选项塞进同一个 genex——没加引号的空格会被 CMake 当成参数分隔。
7. `FetchContent_Declare(Catch2 ... GIT_TAG v3.16.1)` —— 用 tag 而不是 main：分支会随时间漂移，可复现构建就没了。网络受限时用 `-DFETCHCONTENT_SOURCE_DIR_CATCH2=<本地路径>` 指向离线副本。
8. `target_link_libraries(cart_tests PRIVATE cart Catch2::Catch2WithMain)` —— 测试只链接 cart，就自动拿到 include 目录；如果这里还要额外写 include 路径，说明第 5 步的可见性写错了。
9. `add_test(NAME cart COMMAND cart_tests)` —— 把可执行文件注册成 CTest 用例。`ctest --output-on-failure` 才会在失败时打印断言输出，否则你只看到一行失败。
10. 测试里的 `REQUIRE(c.total_cents() == 800)` —— REQUIRE 失败即中止当前用例，CHECK 会继续跑完。后续断言依赖前面结果时必须用 REQUIRE，否则一次失败会带出一串误导性的连锁错误。


## 完整示例代码

```text
# ============================================================
# CMakeLists.txt
# 构建与测试（三条命令）：
#   cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug
#   cmake --build build --config Debug
#   ctest --test-dir build --output-on-failure
# 离线环境（已下载 Catch2 源码）：
#   cmake -S . -B build -DFETCHCONTENT_SOURCE_DIR_CATCH2=/path/to/Catch2
# ============================================================
cmake_minimum_required(VERSION 3.20)
project(cart LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

add_library(cart src/cart.cpp)
target_include_directories(cart PUBLIC include PRIVATE src)
target_compile_options(cart PRIVATE
    $<$<CXX_COMPILER_ID:MSVC>:/W4>
    $<$<CXX_COMPILER_ID:MSVC>:/permissive->
    $<$<NOT:$<CXX_COMPILER_ID:MSVC>>:-Wall>
    $<$<NOT:$<CXX_COMPILER_ID:MSVC>>:-Wextra>
    $<$<NOT:$<CXX_COMPILER_ID:MSVC>>:-Wpedantic>)

include(CTest)
if(BUILD_TESTING)
    include(FetchContent)
    FetchContent_Declare(Catch2
        GIT_REPOSITORY https://github.com/catchorg/Catch2.git
        GIT_TAG v3.16.1)
    FetchContent_MakeAvailable(Catch2)

    add_executable(cart_tests tests/test_cart.cpp)
    target_link_libraries(cart_tests PRIVATE cart Catch2::Catch2WithMain)
    add_test(NAME cart COMMAND cart_tests)
endif()

# ============================================================
# include/cart.hpp
# ============================================================
#pragma once

#include <cstddef>
#include <cstdint>
#include <vector>

namespace cart {

struct Item {
    std::int64_t price_cents;
    int qty;
};

class Cart {
public:
    void add(Item it);
    void clear() noexcept;
    std::size_t size() const noexcept;
    std::int64_t total_cents() const noexcept;

private:
    std::vector<Item> items_;
};

}  // namespace cart

# ============================================================
# src/cart.cpp
# ============================================================
#include "cart.hpp"

namespace cart {

void Cart::add(Item it) { items_.push_back(it); }

void Cart::clear() noexcept { items_.clear(); }

std::size_t Cart::size() const noexcept { return items_.size(); }

std::int64_t Cart::total_cents() const noexcept
{
    std::int64_t sum = 0;
    for (const auto &it : items_) {
        // 先转 64 位再乘：price_cents 已经是 int64，qty 是 int，不会溢出
        sum += it.price_cents * static_cast<std::int64_t>(it.qty);
    }
    return sum;
}

}  // namespace cart

# ============================================================
# tests/test_cart.cpp
# ============================================================
#include <catch2/catch_test_macros.hpp>

#include "cart.hpp"   // 能直接 include，靠的是 cart 的 PUBLIC include

TEST_CASE("空购物车总价为 0", "[cart]")
{
    cart::Cart c;
    REQUIRE(c.size() == 0);
    REQUIRE(c.total_cents() == 0);
}

TEST_CASE("金额乘以数量后相加", "[cart]")
{
    cart::Cart c;
    c.add({250, 2});
    c.add({100, 3});
    REQUIRE(c.size() == 2);
    REQUIRE(c.total_cents() == 800);
}

TEST_CASE("clear 之后归零", "[cart]")
{
    cart::Cart c;
    c.add({999, 1});
    c.clear();
    REQUIRE(c.size() == 0);
    REQUIRE(c.total_cents() == 0);
}
```

## 四、三个常见误区

### 误区一：include_directories 一把梭，能编过就行

现象：`include_directories(include)` 写一次全项目生效，新模块加头文件自动就能用。半年后这个库被另一个项目复用，对方怎么都编不过——因为它的头文件依赖一个没人声明的 include 路径。

为什么错：全局 include 路径抹掉了依赖关系。A 用了 B 的头文件，但构建系统里没有任何一条边记录这件事；换目标、换目录、换构建顺序就断。它还会掩盖循环依赖，让拆分永远做不了。

正确做法：每个 target 用 `target_include_directories` 声明自己的接口，依赖通过 `target_link_libraries` 传递。判断标准是：把这个库单独拎出去，除了链接它之外不需要任何额外配置就能编。

### 误区二：Debug 能跑 Release 崩，是编译器优化有 bug

现象：-O0 正常，-O2 崩溃或者结果不对，于是把 Release 的优化级别调低"修复"。

为什么错：绝大多数情况是代码里有未定义行为，比如越界、有符号溢出、未初始化读、严格别名违规。优化器有权假设 UB 不会发生，于是删掉不可能的分支、把变量放进寄存器、把读操作提前。Debug 下的内存布局与执行顺序恰好让它看起来正常。

正确做法：先用 `-fsanitize=address,undefined` 在 Debug 下跑一遍，再用 -O2 复核。要修的是 UB，不是优化级别。把 Release 改成 -O0 只是把 bug 藏回去。

### 误区三：单元测试等功能稳定了再补

现象：项目上线半年想加测试，发现每个函数都要连数据库、读全局配置、依赖单例，写一个测试要起半个服务。

为什么错：可测试性是被设计出来的，不是事后补的。测试写不进去，通常说明依赖是隐式的（全局单例、函数内直接读环境变量），而这本身就是设计缺陷；target 模型治的是同一类病——依赖没有显式声明。

正确做法：第一天就给核心逻辑（纯计算、无 IO）建一个测试 target，哪怕只有三个用例；IO 和全局状态留在边界层。Catch2 的最小接入只有三步：拉依赖、`add_executable`、`target_link_libraries(... Catch2::Catch2WithMain)`。

## 五、边界与代价

- CMake 不是唯一选择，也不总是正确选择：一个两百行的单文件工具，`cc tool.c -o tool` 就够了。引入 CMake 的代价是目录层级、configure 步骤、跨平台脚本维护，以及新人第一次构建要读 README。判断依据是有没有第二个平台、第二个消费者、第二个构建配置。
- target 模型写严格了前期会慢：每个库都要想清楚 PUBLIC 还是 PRIVATE，头文件要分 include（公开）与 src（私有）。小项目里这是纯开销。
- FetchContent 让构建即下载，代价是网络依赖和 configure 变慢；离线环境、审计要求高的场景应该 vendor 依赖或指向内部镜像，并锁 hash。
- 测试不是越多越好：测实现细节的用例会在重构时成批失效，维护成本高于收益。优先测契约（输入输出、边界、错误码），不测私有函数。
- 可复现构建也有代价：固定编译器版本意味着 CI 镜像要跟着升级，重定位路径参数会让调试路径变形。它的收益是能证明两个二进制来自同一份源码，而不是构建更快。
- 增量构建的体验也取决于 target 的切分：一个巨型 target 意味着改一行头文件就重编整个项目，按模块拆开能把重编范围压到局部。ccache 之类的工具能缓存编译产物，但缓存的键是编译命令的哈希，编译选项一变就全部失效，这也是选项应当集中声明、不要散落各处的原因。
- 反例：给一个只跑一次的迁移脚本搭 CMake 加 Catch2 加 CI。它需要的只是一个能读懂的 main 和一段注释。

## 六、动手任务

1. 按 `code` 建出目录：include/cart.hpp、src/cart.cpp、tests/test_cart.cpp、CMakeLists.txt。用三条命令构建并跑测试，确认输出百分百通过。
2. 把 `target_include_directories(cart PUBLIC include PRIVATE src)` 里的 PUBLIC 改成 PRIVATE，重新 configure 再 build。记录 cart_tests 的报错原文，并解释为什么 cart 自己仍然能编译。
3. 给 Cart 加一个 `void clear()` 清空 items，在测试里加一个用例验证 clear 之后 size 为 0 且 total_cents 为 0。确认不需要改 CMakeLists——因为源文件是显式列出的，只有新增文件才需要改。
4. 用 `-DCMAKE_BUILD_TYPE=Release` 再构建一次，对比两次 CMakeCache.txt 里 `CMAKE_CXX_FLAGS_RELEASE` 的值；然后故意写一个越界读，分别在 Debug 与 Release 下运行，记录行为差异。

## 七、一句话总结

- CMake 的真相源是 target 和它携带的依赖边，不是全局 include 路径。
- PUBLIC、PRIVATE、INTERFACE 决定谁能看到，写错的表现是库能编、app 编不过。
- 显式列源文件不用通配符，新增文件让构建系统立刻知道。
- 固定标准、固定依赖 tag、固定编译器，才有可复现构建。
- 测试从第一天写，测契约不测实现；写不进去说明依赖没显式化。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/c)
- 🧭 章节导航：[← 上一篇：08 · 性能：缓存友好与移动语义](/blog/posts/c-roadmap-08-cache-and-move-semantics/) ｜ [路线目录](/blog/c-roadmap/) ｜ [下一篇：10 · 未定义行为与可移植性：编译器为什么敢删掉你的检查 →](/blog/posts/c-roadmap-10-undefined-behavior/)
