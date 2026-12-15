---
title: "02 · 借用与生命周期"
published: 2026-12-11T10:00:00+08:00
description: "下面这段代码在 C 里很常见：取数组首元素的地址，然后往数组里追加元素，再回头读那个地址。C 编译器不会拦你，运行时可能读到已经失效的内存。Rust 直接拒绝编译："
tags: ["Rust", "入门", "学习路线"]
category: "Rust学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[Rust 系统编程实战](/blog/rust-roadmap/) · 阶段 1（入门）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/rust)。

## 一、先看一个会出事的场景

下面这段代码在 C 里很常见：取数组首元素的地址，然后往数组里追加元素，再回头读那个地址。C 编译器不会拦你，运行时可能读到已经失效的内存。Rust 直接拒绝编译：

```rust
fn main() {
    let mut v = vec![1, 2, 3];
    let first = &v[0];
    v.push(4);
    println!("{first}");
}
```

报错原文是：

```text
error[E0502]: cannot borrow `v` as mutable because it is also borrowed as immutable
  |
3 |     let first = &v[0];
  |                  - immutable borrow occurs here
4 |     v.push(4);
  |     ^^^^^^^^^ mutable borrow occurs here
5 |     println!("{first}");
  |                ----- immutable borrow later used here
```

三处标记把一次借用的生命周期画了出来：`first` 借走 `v` 的不可变视图，`push` 需要 `v` 的可变视图，而 `first` 在 `push` 之后还要用。`Vec::push` 可能扩容，把旧缓冲区释放掉，`first` 就会指向已释放的内存。编译器不是嫌代码丑，它是在阻止一次 use-after-free。

第二个高频错误是两个可变借用同时存在：

```rust
let mut s = String::from("hi");
let a = &mut s;
let b = &mut s;      // error[E0499]: cannot borrow `s` as mutable more than once at a time
println!("{a} {b}");
```

第三个错误最让人困惑，因为它看起来只是想返回一个字符串：

```rust
fn make() -> &str {
    let s = String::from("hi");
    &s
}
```

先是 `error[E0106]: missing lifetime specifier`，因为返回类型里的引用没有任何输入可以绑定；照着提示加上 `'static`，又变成 `error[E0515]: cannot return reference to local variable s`。两次报错都在说同一件事：`s` 在函数结束时就被释放了，返回的引用没有合法的来源。很多人这时开始到处加 `<'a>`，结果错误越加越多，因为他们把生命周期当成了「让变量活得更久」的开关。

## 二、原理：它到底怎么运作

借用（borrowing）是不取得所有权、临时使用一个值的机制。它只有两种形式：`&T` 是共享借用，可以同时存在多个，但不能通过它修改；`&mut T` 是独占借用，同一时刻只能有一个，而且不能和任何 `&T` 共存。这条规则常被概括为「共享不可变，可变不共享」，学术一点叫「别名 XOR 可变性」。它保证同一块内存在同一时刻要么有多个读者、要么只有一个写者；数据竞争需要的「并发写 + 别名」在安全代码里无法构造。

借用检查器在编译期维护一张「借出记录」：某一行借了哪个变量、是共享还是独占、从哪用到哪。每次出现新的借用或使用，它检查是否与仍有效的借出记录冲突。关键点是借用的有效期不由花括号决定，而由最后一次使用决定，这叫 NLL（non-lexical lifetimes），Rust 2018 起默认启用。所以先 `println!("{head}")` 再 `v.push(4)` 是合法的：`head` 的最后一次使用已经过去，借用结束；把 `println!` 移到 `push` 后面就变成 E0502。

生命周期参数（`'a`）描述的是多个引用之间的有效期关系，不是某个值的寿命，也不生成任何运行时代码。`fn longest<'a>(x: &'a str, y: &'a str) -> &'a str` 应该读作：「存在某个区域 `'a`，`x`、`y` 都至少活到 `'a`，返回值也最多活到 `'a`」。调用 `longest(&a, &b)` 时，编译器把 `'a` 推断为 `a` 和 `b` 有效期的交集，返回值只能在这个交集内使用。它不能把 `a` 或 `b` 的寿命延长一秒，只是在说「返回的东西和输入一样短命」。

省略规则只有三条：只有一个输入引用时，输出取它的生命周期；方法带 `&self` 或 `&mut self` 时，输出取 `self` 的；有多个输入且没有 `self` 时，输出必须显式标注，否则 E0106。`fn first_word(s: &str) -> &str` 属于第一条，等价于 `fn first_word<'a>(s: &'a str) -> &'a str`。如果再加一个 `sep: &str` 参数，省略规则失效，必须写成 `fn split_first<'a>(s: &'a str, sep: &str) -> &'a str`，明确返回的引用来自 `s`。

结构体持有引用时必须带生命周期参数：`struct Excerpt<'a> { part: &'a str }`。这表示 `Excerpt` 的实例不能比 `part` 指向的数据活得更久，编译器会把这个约束传播到所有使用它的地方。`'static` 是生命周期里最长的一个，表示引用在整个程序运行期间都有效。它的来源通常只有两类：字符串字面量和 `static` 变量（存放在只读数据段），以及 `Box::leak` 这类主动放弃回收的操作。`'static` 不等于「全局变量」，更不是「给局部变量加个标记就能延长寿命」。

最后要区分：借用检查器只检查别名和有效期，不检查你有没有加锁、有没有跨线程共享。`Send`/`Sync` 是另一套约束，后面讲并发时再展开。

## 三、代码逐行

完整代码在下方「完整示例代码」一节，这里挑关键行说明。

- `struct Excerpt<'a> { part: &'a str }`：`'a` 是结构体的生命周期参数，意思是「这个结构体借用了某个至少活到 `'a` 的字符串」。去掉 `'a` 会报 E0106。它不拥有 `part`，所以 `Excerpt` 不能比 `novel` 活得久；如果试图把它存进一个长生命周期的缓存，编译器会要求 `novel` 也活得一样久。
- `fn longest<'a>(x: &'a str, y: &'a str) -> &'a str`：返回值和两个输入绑定到同一个 `'a`。调用时 `'a` 取 `a`、`b` 有效期的交集，所以返回值只能在两者都有效的范围内使用。如果只写 `-> &str`，编译器无法判断返回值借的是 `x` 还是 `y`，报 E0106。
- `fn first_word(s: &str) -> &str`：省略规则第一条，输出自动取输入 `s` 的生命周期。函数体里 `split_whitespace().next()` 返回的切片指向 `s` 的内部，所以这个签名是准确的；如果返回的是函数内部新建的 `String` 的切片，就会 E0515。
- `let head = &v[0]; println!("{head}"); v.push(4);`：`head` 的最后一次使用是 `println!`，NLL 在此结束借用，`push` 拿到 `&mut v` 合法。把 `println!` 移到 `push` 之后，借用一直活到那时，立刻 E0502。
- `let r = &mut total; *r += 10;`：`r` 是独占借用，`*r` 解引用后写回。块结束时 `r` 失效，`total` 重新可借。如果 `r` 还活着就再写 `let s = &mut total;`，会得到 E0499。
- `fn static_msg() -> &'static str { "loaded from read-only data" }`：字面量本身就存放在只读数据段，类型是 `&'static str`，返回它不需要任何输入生命周期。这也是为什么字面量可以传给任何需要 `&str` 的函数。
- `let leaked: &'static str = Box::leak(String::from("forever").into_boxed_str());`：`Box::leak` 把堆上的 `Box` 转成一个永不回收的 `&'static mut str`，再退化成 `&'static str`。它确实能得到 `'static`，代价是这块内存直到进程退出都不释放；在请求处理路径里循环调用就是内存泄漏。


## 完整示例代码

```rust
// rust-02.rs —— 借用与生命周期
// 运行：rustc --edition 2021 rust-02.rs -o rust-02 && ./rust-02

#[derive(Debug)]
struct Excerpt<'a> {
    part: &'a str,
}

fn longest<'a>(x: &'a str, y: &'a str) -> &'a str {
    if x.len() >= y.len() { x } else { y }
}

fn first_word(s: &str) -> &str {
    s.split_whitespace().next().unwrap_or("")
}

fn static_msg() -> &'static str {
    "loaded from read-only data"
}

fn main() {
    let novel = String::from("Call me Ishmael. Some years ago...");
    let first = first_word(&novel);
    let excerpt = Excerpt { part: first };
    println!("part={} full={}", excerpt.part, novel); // part=Call full=Call me ...

    let a = String::from("long string is long");
    let b = String::from("xyz");
    println!("{}", longest(&a, &b));      // long string is long

    let mut v = vec![1, 2, 3];
    let head = &v[0];                     // 不可变借用开始
    println!("{head}");                   // 1，这是最后一次使用
    v.push(4);                            // NLL：借用已结束，允许可变借用
    println!("{v:?}");                    // [1, 2, 3, 4]

    let mut total = 0;
    {
        let r = &mut total;               // 独占借用
        *r += 10;
    }                                     // 作用域结束，借用归还
    println!("{total}");                  // 10

    let mut w = vec![1, 2, 3];
    // let x = &w[0];
    // w.push(4);                        // E0502：可变借用时仍有不可变借用
    // println!("{x}");
    w.push(4);
    println!("{w:?}");                    // [1, 2, 3, 4]

    println!("{}", static_msg());         // loaded from read-only data

    let leaked: &'static str = Box::leak(String::from("forever").into_boxed_str());
    println!("{leaked}");                 // forever，直到进程结束都不释放
}
```

## 四、三个常见误区

### 误区一：生命周期标注能让变量活得更久

现象：函数返回局部变量的引用，加 `<'a>` 不行，就加 `'static`，以为这样能「延长」局部变量。

为什么错：生命周期标注只是描述关系，不改变任何值的析构时机。局部变量在函数结束时释放这件事不会因为标注而改变，`'static` 只会让编译器报 E0515，因为函数返回后 `s` 已经不存在，声称它能活到程序结束是撒谎。

正确做法：要么返回拥有所有权的 `String`，让调用方决定怎么存；要么让调用方持有缓冲区，函数只返回借用；确实需要常驻的数据，用 `Box::leak` 或 `OnceLock` 显式创建，并清楚它会一直占内存。

### 误区二：`&mut` 只是「可写指针」，可以随便复制

现象：写下 `let a = &mut s; let b = &mut s;`，觉得两个指针指向同一块内存、轮流写没什么问题。

为什么错：`&mut T` 是独占租约，不是普通的可写指针。它不实现 `Copy`，重新赋值也会转移所有权；同一时刻存在两个 `&mut` 会让编译器无法保证读写顺序，也会让 `Vec` 的迭代器在扩容后失效。这条限制在单线程里看似多余，但它让并发安全成为类型系统可以证明的事情。

正确做法：缩小 `&mut` 的作用域，用完立刻结束；需要多个可写入口时，先收集索引再统一修改，或者用 `RefCell`/`Mutex` 把检查移到运行时，并接受 panic 或阻塞的代价。

### 误区三：`'static` 就是全局变量，任何引用都能标

现象：看到 `&'static str` 就以为所有字符串都能存成 `'static`，或者把结构体字段一律写成 `&'static str` 来绕开生命周期参数。

为什么错：`'static` 要求数据活到程序结束。局部 `String` 的缓冲区随 `String` 释放，不可能满足；只有字面量、`static` 变量、`Box::leak` 这类真正常驻的数据才行。把用户输入标成 `'static` 要么编译失败，要么逼你泄漏内存。

正确做法：短期借用就老老实实写 `&'a str` 并让结构体带生命周期；需要长期保存或跨线程，用 `String` 或 `Arc<str>`；只有编译期常量、全局配置才用 `'static`。

## 五、边界与代价

- 生命周期会「传染」。结构体一旦带 `'a`，它的 `impl`、持有它的结构体、返回它的函数都可能要跟着标注；公开 API 的可读性明显下降。配置、缓存、异步任务里的数据通常直接用 `String` 或 `Arc<str>`，用一次分配换掉一整串生命周期参数是划算的。
- 自引用结构、图、双向链表用安全借用很难写：节点既要指向别人，又要被别人指向，单个所有者模型表达不了。这类结构应该用索引加 `Vec` 做 arena，或者用 `Rc<RefCell<Node>>`；`RefCell` 把借用检查移到运行时，违反规则会 panic，`Mutex` 则会阻塞，它们不是「更高级的借用」。
- 返回引用是零拷贝，但把 API 绑在调用方的缓冲区上；返回 `String` 有一次分配，但调用方拿到独立的值。选择依据是调用频率和数据大小，不是「借用一定更高级」。每秒百万次的小字符串拼接，返回 `String` 可能比反复借用加复制更简单也更快。
- 反例：在 HTTP 处理函数里把每个 header 都 `Box::leak` 成 `'static`，只为塞进一个全局注册表。请求量一上来，内存就只增不减；正确做法是让注册表拥有 `String`，或者用 `Arc<str>` 共享。
- 反例：为了省一次分配，在结构体里存 `&'a str` 表示用户输入，并把这个结构体放进跨请求的缓存。编译器要么拒绝，要么逼你把输入缓冲区也缓存起来；这种场景应该直接拥有 `String`。

## 六、动手任务

新建 `task.rs`，完成四步：

1. 原样运行 `fn make() -> &str { let s = String::from("hi"); &s }`，抄下 E0106 的错误码和它指出的位置；再加上 `'static`，抄下 E0515。
2. 用两种方式修好它：A 返回 `String`；B 返回 `&'static str` 字面量。两种都跑一遍，各打印一次 `hello`；写一句注释说明为什么 B 只适用于字面量，不能用于运行时拼接的字符串。
3. 写 `fn longest_word<'a>(text: &'a str, other: &'a str) -> &'a str`，输入 `"borrow"` 和 `"lifetimes"`，输出 `lifetimes`。
4. 做一次 NLL 实验：先借用 `v[0]` 并打印，再 `push`，确认能编译；然后把打印移到 `push` 之后，确认得到 E0502，并读懂三处标记分别指向哪一行。

预期输出：

```text
hello
hello
lifetimes
```

验证方式：`rustc --edition 2021 task.rs -o task && ./task`。如果第 4 步没有报错，检查一下你是不是把 `let first = &v[0];` 改成了复制值 `let first = v[0];`——那借用的就不是 `v` 了。

## 七、一句话总结

- 借用是临时租约：`&T` 可共享，`&mut T` 独占，二者不能同时存在。
- NLL 让借用止于最后一次使用，而不是花括号结束，很多「以前能编译」的写法靠的就是它。
- 生命周期标注描述引用之间的关系，不延长任何值的寿命，也不产生运行时开销。
- 返回引用要么来自输入，要么来自 `'static`；来自局部变量一定是 E0515。
- 借用写不动时先问「谁拥有数据」，再决定返回拥有所有权的值还是调整结构，不要用 leak 消错误。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/rust)
- 🧭 章节导航：[← 上一篇：01 · 变量、可变性与所有权](/blog/posts/rust-roadmap-01-ownership-and-mutability/) ｜ [路线目录](/blog/rust-roadmap/) ｜ [下一篇：03 · 结构体、枚举与模式匹配 →](/blog/posts/rust-roadmap-03-structs-enums-and-matching/)
