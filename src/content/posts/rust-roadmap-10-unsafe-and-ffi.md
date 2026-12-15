---
title: "10 · unsafe 与 FFI 边界"
published: 2026-12-11T14:00:00+08:00
description: "把一个 C 写的校验函数接进 Rust 服务，代码通常长这样："
tags: ["Rust", "精通", "学习路线"]
category: "Rust学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[Rust 系统编程实战](/blog/rust-roadmap/) · 阶段 4（精通）· 预计 50 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/rust)。

## 一、先看一个会出事的场景

把一个 C 写的校验函数接进 Rust 服务，代码通常长这样：

```rust
extern "C" { fn checksum(p: *const u8, n: usize) -> u32; }

fn sum_of(s: &str) -> u32 {
    unsafe { checksum(s.as_ptr(), s.len()) }
}
```

它编译通过，clippy 也不出声，测试环境跑了两周没事。上线第三天开始出现低概率的错误校验值：日志里没有 panic，也没有崩溃，只是偶尔算错。

根因有两层。第一层，C 侧内部用 `strlen` 走了一遍字符串，而 `&str` 从不承诺以 NUL 结尾，指针后面那个字节属于谁完全看分配器心情。第二层，传空字符串时 `len` 是 0，C 侧仍然执行了 `p[0]`，读到一个不属于自己的字节。Rust 这边每一步都没写错——`s.as_ptr()` 对空 `&str` 返回对齐的非空指针，`s.len()` 确实是 0；错的是「把 Rust 的切片语义直接当成 C 的字符串语义」这个假设。

第二类事故更贵。一个 `Vec<u8>` 被交给 C 保管，C 侧 `realloc` 扩容后返回新地址，Rust 这边继续用旧指针写数据；或者反过来，Rust 用 `Vec::from_raw_parts(ptr, len, cap)` 接管一块由 `malloc` 分配的内存，但 `cap` 传成了 `len`。两种情况都不报编译错误，进程在 `free` 时 abort，报错是 `free(): invalid pointer` 或 `double free or corruption`。

第三类最难查：unsafe 藏在一个库的安全接口后面，契约没写。调用方看到 `pub fn as_bytes(&self) -> &[u8]`，理所当然以为可以长期持有，实际上那个切片指向内部缓冲区，下一次 `push` 就把它覆写了。编译器全程沉默，因为不变量是靠人维护的。

这三个例子的共同点：unsafe 并不「让程序不安全」，它只是把「编译器替你证明」换成了「你向编译器保证」。保证错了，拿到的不是报错，而是未定义行为（undefined behavior，下文简称 UB）——程序可能对，可能错，可能今天对明天错。

## 二、原理：它到底怎么运作

unsafe 只放开五件事，没有第六件：解引用裸指针 `*const T` 与 `*mut T`；调用 `unsafe fn`（含 `extern` 声明、unsafe 方法）；读写 `static mut`；实现 `unsafe trait`（例如自己给类型实现 `Send`、`Sync`）；访问 `union` 的字段。

它不放开的东西同样重要：借用检查照旧、类型检查照旧、生命周期照旧、越界检查照旧（`v[i]` 仍然 panic）。`unsafe {}` 的语义是一句承诺——块里用到的那几条前提，我保证成立；而不是「这块别检查了」。这也解释了为什么在 unsafe 块里写 `&mut x` 和在块外写检查强度完全一样。

由此引出安全抽象（safe abstraction）：`Vec::get_unchecked` 是 unsafe 的，因为调用者要保证下标不越界；`Vec::get` 是安全的，因为越界时它返回 `None`。标准库所有容器都是这个模式：unsafe 只出现在内部，对外签名全部安全，不变量由类型自己维护。写库的人守住这一点，用户就永远不用写 unsafe。

每个 unsafe 块前面要有 `// SAFETY:` 注释，说清楚是哪一条前提让这次操作合法。这不是形式主义：评审时评审的正是这句话，三个月后改这段代码的人靠的也是这句话。工具只能补充不能替代——Miri 只能证明测试跑到的那条路径没有 UB。

裸指针的完整前提有四条：非空、对齐、指向一块有效且已初始化的内存、且借用存活期间不存在违反别名规则的访问。少一条就是 UB，而其中任何一条编译器都不会替你查。

`MaybeUninit<T>` 用来表达「位置占好了、值还没写」。它和 `T` 同布局，所以能安全地放进数组，但 `assume_init` 是 unsafe 的：读一块没初始化过的内存，对大多数类型都是 UB。`transmute` 只检查一件事——两边 `size_of` 相同；尺寸相同并不等于合法。`transmute::<u32, f32>` 在位级别上成立（虽然更应该用 `f32::from_bits`），而 `transmute::<&[u8], &[u16]>` 同时破坏对齐和长度语义，是典型的 UB。

FFI 是另一套账。`extern "C" { ... }` 声明外部函数，`#[no_mangle] pub extern "C" fn` 导出给 C 调用，字符串用 `CString`（拥有所有权、保证 NUL 结尾）与 `CStr`（借用的 C 字符串）互转，字符类型用 `std::os::raw::c_char`，不透明句柄用 `*mut c_void`。跨边界有三条硬约束：panic 不能穿过 FFI 边界（Rust 1.81 起会在边界处直接 abort，更早的版本是 UB），所以导出函数必须自己 `catch_unwind`；C 侧不遵守 Rust 的别名规则，指针回到 Rust 后要重新建立不变量；跨语言传递的结构体必须 `#[repr(C)]`，默认的 `repr(Rust)` 既不保证字段顺序，也不保证字段存在。

## 三、代码逐行

下面这个文件可以直接 `cargo new unsafe_demo` 之后替换 `src/main.rs` 跑起来，不依赖任何第三方 crate。

```rust
use std::ffi::{CStr, CString};
use std::mem::MaybeUninit;
use std::os::raw::c_char;
use std::panic::{catch_unwind, AssertUnwindSafe};

pub struct FixedBuf<const N: usize> {
    data: [MaybeUninit<u8>; N],
    len: usize,
}

impl<const N: usize> FixedBuf<N> {
    pub fn new() -> Self {
        Self { data: [MaybeUninit::uninit(); N], len: 0 }
    }

    pub fn push(&mut self, b: u8) -> bool {
        if self.len == N {
            return false;
        }
        self.data[self.len].write(b);
        self.len += 1;
        true
    }

    pub fn as_slice(&self) -> &[u8] {
        // SAFETY: MaybeUninit<u8> 与 u8 同布局；前 len 个元素都被 push 写过；
        // len 最多到 N，所以指针范围始终在 data 之内。
        unsafe { std::slice::from_raw_parts(self.data.as_ptr().cast::<u8>(), self.len) }
    }
}

extern "C" {
    fn strlen(s: *const c_char) -> usize;
}

fn c_strlen(s: &str) -> Option<usize> {
    let c = CString::new(s).ok()?;
    // SAFETY: c 活到本函数结束，as_ptr() 指向非空且以 NUL 结尾的有效内存。
    Some(unsafe { strlen(c.as_ptr()) })
}

fn c_strlen_borrowed(p: *const c_char) -> Option<usize> {
    if p.is_null() {
        return None;
    }
    // SAFETY: 调用者保证 p 指向以 NUL 结尾、且本次调用期间有效的 C 字符串。
    let s = unsafe { CStr::from_ptr(p) };
    s.to_str().ok().map(|s| s.len())
}

/// # Safety
/// `ptr` 必须指向至少 `len` 个连续、已初始化的 u8，且本次调用期间不被其它线程改写。
#[no_mangle]
pub unsafe extern "C" fn sum_bytes(ptr: *const u8, len: usize) -> u64 {
    if ptr.is_null() || len == 0 {
        return 0;
    }
    let s = std::slice::from_raw_parts(ptr, len);
    s.iter().map(|&b| b as u64).sum()
}

#[no_mangle]
pub extern "C" fn safe_entry(x: i32) -> i32 {
    let r = catch_unwind(AssertUnwindSafe(|| {
        if x < 0 {
            panic!("negative input");
        }
        x * 2
    }));
    r.unwrap_or(-1)
}

fn main() {
    let mut buf: FixedBuf<8> = FixedBuf::new();
    for b in b"rust" {
        buf.push(*b);
    }
    println!("buf = {:?}", std::str::from_utf8(buf.as_slice()).unwrap());

    let mut small: FixedBuf<2> = FixedBuf::new();
    small.push(1);
    small.push(2);
    println!("full = {}", small.push(3));

    println!("len = {:?}", c_strlen("hello"));
    let bad = String::from_utf8(vec![b'h', 0, b'i']).unwrap();
    println!("nul = {:?}", c_strlen(&bad));

    let owned = CString::new("hi").unwrap();
    println!("raw = {:?}", c_strlen_borrowed(owned.as_ptr()));

    // SAFETY: 字节数组在语句结束前一直存活，指针与长度匹配。
    let total = unsafe { sum_bytes(b"abcd".as_ptr(), 4) };
    println!("sum = {total}");

    // SAFETY: 空指针配 0 长度是函数内部专门处理的输入。
    println!("empty = {}", unsafe { sum_bytes(std::ptr::null(), 0) });

    println!("entry(-1) = {}", safe_entry(-1));
    println!("entry(21) = {}", safe_entry(21));
}
```

关键行逐条说明：

`data: [MaybeUninit<u8>; N]`：数组里每个元素一开始都是「未初始化」。换成 `[0u8; N]` 也能跑，但那是先写一遍零再覆盖，`N` 大或者元素是 `String` 这类带状态的类型时，前一次写入纯属浪费。`MaybeUninit` 把这个成本省掉，代价是读之前必须自己保证写过。

`[MaybeUninit::uninit(); N]`：`MaybeUninit<u8>` 实现 `Copy`，所以数组重复初始化语法可用。换成 `MaybeUninit<String>` 这一行就编译不过，那时要用 `std::array::from_fn(|_| MaybeUninit::uninit())`。

`self.data[self.len].write(b)`：`MaybeUninit::write` 是安全方法，它只要求这块位置可写，原地写入并返回 `&mut u8`。换成 `self.data[self.len] = MaybeUninit::new(b)` 也正确，但那要先在栈上构造再移动，`write` 是原地写，对大型类型差别明显。

`unsafe { std::slice::from_raw_parts(...) }`：这里成立靠三件事——`MaybeUninit<u8>` 与 `u8` 布局相同（标准保证）、前 `len` 个元素都被 `push` 写过、`len <= N` 由 `push` 的检查保证。返回切片的生命周期绑定在 `&self` 上，`FixedBuf` 被 drop 后切片立刻失效，这正是借用检查器要的效果。

`CString::new(s).ok()?`：`&str` 里可能含 `\0`，而 C 字符串不能，`CString::new` 用 `NulError` 表达这个失败。用 `?` 转成 `None` 比 `unwrap` 好，因为这类输入来自外部；图省事 `unwrap`，一条带 NUL 的恶意输入就能让服务 panic。

`unsafe { strlen(c.as_ptr()) }`：`c` 是本函数的局部变量，`as_ptr()` 在 `c` 存活期间有效，且 `CString` 保证末尾有 NUL，所以 `strlen` 不会读过界。换成 `s.as_ptr() as *const c_char` 就回到开头那个事故：没有 NUL，长度也不保证。

`if ptr.is_null() || len == 0 { return 0; }`：`from_raw_parts` 要求指针非空且对齐，哪怕 `len` 是 0 也一样。空指针配零长度在 C 里是合法的空区间，在 Rust 里是 UB，所以这个分支不是防御性编程，是正确性要求。

`catch_unwind(AssertUnwindSafe(...))`：C 调用方没有栈展开的概念，panic 穿过去就是 UB，所以先在边界内拦住。`AssertUnwindSafe` 是向编译器保证「即使被打断也不会留下逻辑半成品」——这里捕获的是 `i32`，确实没有。


## 完整示例代码

```rust
// src/main.rs —— cargo new unsafe_demo 之后替换整个文件
// 运行：cargo run
// 查 UB：rustup component add miri && cargo +nightly miri run
use std::ffi::{CStr, CString};
use std::mem::MaybeUninit;
use std::os::raw::c_char;
use std::panic::{catch_unwind, AssertUnwindSafe};

/// 栈上定长缓冲区：只有 0..len 这段是初始化过的。
pub struct FixedBuf<const N: usize> {
    data: [MaybeUninit<u8>; N],
    len: usize,
}

impl<const N: usize> FixedBuf<N> {
    pub fn new() -> Self {
        // MaybeUninit<u8> 是 Copy，可以直接复制一份「未初始化」
        Self { data: [MaybeUninit::uninit(); N], len: 0 }
    }

    /// 写满就返回 false，绝不越界。
    pub fn push(&mut self, b: u8) -> bool {
        if self.len == N {
            return false;
        }
        self.data[self.len].write(b); // 安全方法：原地写入，不做任何读取
        self.len += 1;
        true
    }

    pub fn as_slice(&self) -> &[u8] {
        // SAFETY: MaybeUninit<u8> 与 u8 同布局；前 len 个元素都被 push 写过；
        // len 最多等于 N，所以指针范围始终在 data 之内。
        unsafe { std::slice::from_raw_parts(self.data.as_ptr().cast::<u8>(), self.len) }
    }
}

extern "C" {
    // 由 libc / msvcrt 提供：数到第一个 NUL 为止
    fn strlen(s: *const c_char) -> usize;
}

/// 安全封装：调用方不需要写 unsafe，也不需要知道 C 的约定。
fn c_strlen(s: &str) -> Option<usize> {
    // CString 保证末尾有且只有一个 NUL；含 NUL 的输入在这里变成 None
    let c = CString::new(s).ok()?;
    // SAFETY: c 活到本函数结束，as_ptr() 指向非空且以 NUL 结尾的有效内存。
    Some(unsafe { strlen(c.as_ptr()) })
}

/// 从 C 拿到的指针转成 Rust 的检查：先查空，再查 UTF-8。
fn c_strlen_borrowed(p: *const c_char) -> Option<usize> {
    if p.is_null() {
        return None; // CStr::from_ptr 要求非空
    }
    // SAFETY: 调用者保证 p 指向以 NUL 结尾、且本次调用期间有效的 C 字符串。
    let s = unsafe { CStr::from_ptr(p) };
    s.to_str().ok().map(|s| s.len())
}

/// # Safety
/// `ptr` 必须指向至少 `len` 个连续、已初始化的 u8，且本次调用期间不被其它线程改写。
#[no_mangle]
pub unsafe extern "C" fn sum_bytes(ptr: *const u8, len: usize) -> u64 {
    // from_raw_parts 要求指针非空且对齐，空切片也必须走这条路
    if ptr.is_null() || len == 0 {
        return 0;
    }
    let s = std::slice::from_raw_parts(ptr, len);
    s.iter().map(|&b| b as u64).sum()
}

/// 导出给 C 的入口：panic 绝不允许穿过 FFI 边界。
#[no_mangle]
pub extern "C" fn safe_entry(x: i32) -> i32 {
    let r = catch_unwind(AssertUnwindSafe(|| {
        if x < 0 {
            panic!("negative input");
        }
        x * 2
    }));
    r.unwrap_or(-1) // 用 -1 表达失败，调用方不必理解 Rust 的 panic
}

fn main() {
    let mut buf: FixedBuf<8> = FixedBuf::new();
    for b in b"rust" {
        buf.push(*b);
    }
    println!("buf = {:?}", std::str::from_utf8(buf.as_slice()).unwrap()); // "rust"

    let mut small: FixedBuf<2> = FixedBuf::new();
    small.push(1);
    small.push(2);
    println!("full = {}", small.push(3)); // false

    println!("len = {:?}", c_strlen("hello")); // Some(5)
    let bad = String::from_utf8(vec![b'h', 0, b'i']).unwrap();
    println!("nul = {:?}", c_strlen(&bad)); // None

    let owned = CString::new("hi").unwrap();
    println!("raw = {:?}", c_strlen_borrowed(owned.as_ptr())); // Some(2)

    // SAFETY: 字节数组在语句结束前一直存活，指针与长度匹配。
    let total = unsafe { sum_bytes(b"abcd".as_ptr(), 4) };
    println!("sum = {total}"); // 394

    // SAFETY: 空指针配 0 长度是函数内部专门处理的输入。
    println!("empty = {}", unsafe { sum_bytes(std::ptr::null(), 0) }); // 0

    println!("entry(-1) = {}", safe_entry(-1)); // -1，进程还活着
    println!("entry(21) = {}", safe_entry(21)); // 42
}
```

## 四、三个常见误区

### 误区一：unsafe 会关掉借用检查，所以能提升性能

现象：有人在热点循环外裹一层 `unsafe {}`，期待编译器「少检查点东西」。

为什么错：那五项能力里没有一项跟借用检查有关，`unsafe { &mut v }` 和外面写 `&mut v` 的检查强度一模一样；性能也不会因为多写了三个字母而变化，除非换成了真正不同的操作（比如 `get_unchecked` 跳掉边界检查）。

正确做法：先测，确认瓶颈确实是边界检查，再换 `get_unchecked`，并且把 unsafe 收进一个对外的安全函数里，让调用方看不见它。

### 误区二：能编译、测试能过，就说明没有 UB

现象：`cargo test` 全绿，unsafe 块里的 `transmute` 在 x86_64 上跑了半年没问题。

为什么错：UB 的定义是「标准不保证」，不是「一定崩」。它可能表现成读到一个看起来合理的值，也可能在下一次编译器升级、换一个 `opt-level`、换一个 CPU 架构时炸掉；更糟的是优化器会基于错误前提做变换，把无辜的邻近代码一起改坏。

正确做法：给测试加 `cargo +nightly miri test`，把能构造的边界（空切片、`len = 0`、超长输入、越界下标）都写成用例；Miri 覆盖不到的纯 FFI 路径，至少用 ASan 或 Valgrind 跑一遍。

### 误区三：FFI 就是把指针传过去

现象：导出函数直接收 `&str` 或 `String`，内部 `unwrap()` 了事。

为什么错：三件事同时不成立。`&str` 不是 NUL 结尾的 C 字符串；`String` 的布局在语言层面没有承诺，不能当 C 结构体传；panic 穿过 `extern "C"` 边界是 UB。

正确做法：入参用 `*const c_char` 配 `CStr::from_ptr`（并处理空指针），字符串出边界用 `CString`，结构体加 `#[repr(C)]`，导出函数一律 `catch_unwind` 并返回错误码而不是 panic。

## 五、边界与代价

第一，能用安全 API 表达就不要写 unsafe。`split_at`、`chunks_exact`、`from_le_bytes`、`try_into` 这些安全函数覆盖了绝大多数「以前必须 unsafe」的场景，动手前先翻一遍标准库文档。

第二，性能理由必须先有数字。`get_unchecked` 相比 `get` 省下的是一次比较加一次分支预测；在已经被内存带宽卡住的循环里收益常常是零，却换来一个只在极端输入下才触发的 UB。

第三，`transmute` 和默认 `repr(Rust)` 让代码依赖编译器实现细节。同一个结构体在不同版本、不同优化级别下字段顺序可能变化，跨平台更明显。一旦依赖了，升级工具链就是一次赌博。

第四，成本落在人身上。契约写在注释里，编译器不检查，CI 也检查不了；能兜底的只有 Miri（慢，只覆盖跑到的路径）、ASan 与 Valgrind（同样只覆盖跑到的路径）以及代码评审。所以每个 unsafe 块都要有一个「为什么这里必须 unsafe」的答案，答不上来就是不该写。

反例场景：为了让 `&mut T` 活得更久，用 `transmute` 把生命周期拉成 `'static`，好塞进全局注册表。单线程测试里它永远正确，一旦第二个线程读那个注册表就是数据竞争——而数据竞争在 Rust 里是 UB，不是「可能读到旧值」这么温和。正确做法是 `Arc<Mutex<T>>`，或者老老实实改所有权结构。

## 六、动手任务

给上面的 `FixedBuf` 加一个方法 `pub fn as_mut_slice(&mut self) -> &mut [u8]`，要求：返回的切片只能覆盖已初始化的 `0..len`，不得暴露未初始化部分。

步骤与验收：

1. 先不写 unsafe，直接 `&mut self.data[..self.len]`，看编译器报什么错，并解释原因（提示：`MaybeUninit<u8>` 和 `u8` 不是一个类型）。
2. 用 unsafe 实现，块前写 `// SAFETY:`，逐条对应「布局相同」「前 len 个已初始化」「len <= N」。
3. 写测试：push 三个字节后把返回的切片改成 `b"xyz"`，再断言 `buf.as_slice()` 等于 `b"xyz"`。
4. 把 `self.len += 1` 临时改成 `self.len = N + 1` 跑一遍（跑完改回来），先用 `cargo test`、再用 `cargo +nightly miri test`，记录两边各自的反应。

预期：第 3 步断言通过。第 4 步 `cargo test` 很可能依然显示通过，而 Miri 会报 out-of-bounds 或 uninitialized 一类的错误——这个对比就是本节最该记住的东西。

## 七、一句话总结

- unsafe 只放开五件事：解引用裸指针、调 unsafe 函数、碰 `static mut`、实现 unsafe trait、访问 union 字段；它不关借用检查。
- 每个 unsafe 块都是一句承诺，`// SAFETY:` 写的就是承诺内容，写不出来就说明还不该写。
- `MaybeUninit` 负责「未初始化」，`transmute` 只管尺寸不管语义，后者几乎总能被 `from_le_bytes` 或 `try_into` 替代。
- panic 不能穿过 `extern "C"` 边界，跨语言结构体必须 `#[repr(C)]`，C 字符串的 NUL 必须自己保证。
- 测试通过不等于没有 UB，能逼近这个结论的只有 Miri、Sanitizer 和一遍认真读过的契约。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/rust)
- 🧭 章节导航：[← 上一篇：09 · Web 服务与状态管理：axum、共享状态与优雅关闭](/blog/posts/rust-roadmap-09-axum-web-service/) ｜ [路线目录](/blog/rust-roadmap/) ｜ [下一篇：11 · 性能与零成本抽象 →](/blog/posts/rust-roadmap-11-zero-cost-performance/)
