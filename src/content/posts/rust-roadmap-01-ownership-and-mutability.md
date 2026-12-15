---
title: "01 · 变量、可变性与所有权"
published: 2026-12-11T09:30:00+08:00
description: "先看一段看起来完全正常的代码，它连编译都过不了："
tags: ["Rust", "入门", "学习路线"]
category: "Rust学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[Rust 系统编程实战](/blog/rust-roadmap/) · 阶段 1（入门）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/rust)。

## 一、先看一个会出事的场景

先看一段看起来完全正常的代码，它连编译都过不了：

```rust
fn take(s: String) -> usize {
    s.len()
}

fn main() {
    let name = String::from("rust");
    let n = take(name);
    println!("{name} {n}");
}
```

`rustc` 的原话是：

```text
error[E0382]: borrow of moved value: `name`
  = note: move occurs because `name` has type `String`,
          which does not implement the `Copy` trait
   value moved here
   value borrowed here after move
help: consider cloning the value if the performance cost is acceptable
```

报错里的三段说明分别指向「移动发生的位置」「之后又被使用的位置」和「类型不具备 `Copy`」这个事实。很多人的第一反应是照着 help 加 `.clone()`：编译通过了，但每次调用都多一次堆分配和一次内存复制。如果这段代码在处理十万条日志的循环里，就是十万次分配，性能问题会以「服务变慢但查不出原因」的形式出现。第二个反应是把参数改成 `&String`，结果调用方连字符串字面量都传不进来，函数变得难用。这两个反应都只让编译器闭嘴，没有回答「这个值现在归谁」。

第二个现象更基础：

```rust
let total = 0;
total += 1;   // error[E0384]: cannot assign twice to immutable variable
```

Rust 的 `let` 默认不可变，这不是风格建议，而是类型的一部分。加 `mut` 可以解决，但接着又会遇到第三个坑：以为 `let` 就是「赋值」，于是写下

```rust
let x = 1;
{
    let x = 2;
    println!("{x}");   // 2
}
println!("{x}");       // 1，不是 2
```

内层的 `let x = 2` 并没有修改外层，它创建了一个新的绑定，花括号结束就消失。第四个现象发生在结构体上：

```rust
let label = Label { text: String::from("rust") };
let text = label.text;      // 只移动了一个字段
println!("{label:?}");      // error[E0382]: borrow of moved value: `label`
```

这四个现象的共同点是：Rust 把「谁负责释放这个值」写进了类型系统。不理解所有权，就只能靠 clone 和加引用碰运气，代码越写越慢，错误越改越多。

## 二、原理：它到底怎么运作

所有权的三条规则可以先背下来，再逐条展开：

1. Rust 中每个值都有一个所有者（owner）。
2. 同一时刻只能有一个所有者。
3. 所有者离开作用域时，值被自动 `drop`（释放）。

先看 `String` 的内存布局。64 位平台上，一个 `String` 变量本身通常占 24 字节，放在栈上，里面是三个机器字：指向堆缓冲区的指针、当前长度 `len`、已分配容量 `cap`；真正的字符字节在堆上。执行 `let b = a;`（`a` 是 `String`）时，编译器做的是把这三个字按位复制给新变量，然后把旧变量标记为「已移动」。堆上的字节一个也没有复制，也没有引用计数增加。之后旧变量再被使用就是 E0382，因为如果允许两个变量都负责释放，就会 double free；如果只让新变量释放，旧变量就成了悬垂指针。编译器选择在编译期直接禁止使用，而不是在运行时检查。

`Copy` 是另一条路径。如果一个类型的所有字段都实现了 `Copy`，赋值就是纯粹的按位复制，源变量继续可用。整数、浮点、`bool`、`char`、共享引用 `&T` 都是 `Copy`，由它们组成的数组、元组和结构体也可以是 `Copy`。`Copy` 和 `Drop` 不能同时实现：如果两份副本都拥有资源，析构就会执行两次。`String`、`Vec<T>`、`Box<T>` 都持有堆资源，因此不是 `Copy`。Rust 不会为它们偷偷生成深拷贝，这正是「移动」这个术语的由来——所有权被移走，而不是数据被复制。

栈和堆的区别决定了 `String` 与 `&str` 的分工。`String` 拥有缓冲区，可以增长、追加、修改，离开作用域时释放；`&str` 是一个胖指针（指针 + 长度，64 位平台上通常 16 字节），它指向别人拥有的字节，自己既不拥有也不能扩容。字符串字面量 `"abc"` 的类型是 `&'static str`，字节放在只读数据段，程序运行期间一直有效，所以可以安全地借给任何地方。把 `&String` 传给参数类型为 `&str` 的函数时，编译器会自动做 deref coercion，把它转成指向同一缓冲区的 `&str`；反过来则不行。

函数传参和返回也是所有权转移：传 `String` 是把所有权交出去，函数返回 `String` 是把所有权交回来；传 `&str` 只是借。局部变量按声明顺序的逆序析构，所以同一作用域里先声明的值后释放。理解了这些，就能解释为什么「不靠 GC 也能内存安全」：编译器在编译期证明了每个值只有一个释放者，运行时不需要引用计数，也不需要垃圾回收线程，代价是程序员必须显式表达所有权。

## 三、代码逐行

完整代码在下方「完整示例代码」一节。这里挑出关键行，逐行说明它在做什么、去掉会怎样。

- `let mut count = 0;`：`mut` 让这个绑定可以被重新赋值。去掉 `mut`，下一行 `count += 1` 立刻报 E0384。`mut` 只影响「能不能给这个绑定赋新值」，不改变类型。
- `let count = count * 10;`：这是遮蔽（shadowing），不是赋值。它创建了一个新的 `count`，旧值仍然存在，只是被挡住，直到作用域结束才释放。下一行 `let count = format!("count={count}");` 把类型从整数换成了 `String`，这是 `mut` 做不到的——`mut` 不能改变绑定类型。
- `let q = p;`：`Point` 的所有字段都是 `i32`，派生了 `Copy`，所以这是按位复制。`p` 和 `q` 各自独立，后面同时读 `p.x`、`p.y` 和 `q.x` 合法。如果 `Point` 里加一个 `String` 字段，这一行立刻变成移动，`p` 就不能再用了。
- `let moved = label;`：`Label` 含 `String`，没有 `Copy`，这一行把三个字复制给 `moved` 并让 `label` 失效。注释掉的 `println!("{}", label.text)` 会报 E0382。换成 `label.clone()` 能编译，但会分配并复制堆上的 `"rust"`，不是零成本。
- `let n = take(s);`：`s` 的所有权进入 `take`，函数返回时 `s` 被析构，堆缓冲区释放。`take` 返回的 `usize` 是 `Copy`，和 `s` 的生命周期无关，所以 `n` 可以继续用，`s` 不行。
- `let m = peek(&t);`：传的是 `&String`，形参是 `&str`，deref coercion 自动完成转换。`peek` 只读，`t` 仍然是所有者，所以同一行 `println!` 里还能打印 `t`。
- `let slice: &str = &owned[..4];`：切片借用了 `owned` 的堆缓冲区，不复制字节。`slice` 还活着时 `owned` 不能被修改，否则 `push_str` 一旦扩容，`slice` 就会悬垂，所以编译器会报 E0502。
- `let l = make_label("note");`：函数内部的 `format!` 创建了一个新的 `String`，随 `Label` 一起返回，所有权从函数内部移到 `main` 的 `l`。这里没有任何复制，只有一次堆分配。
- 末尾的 `Noisy` 演示析构顺序：`_a` 先声明，`_b` 后声明，离开 `main` 时先打印 `drop b`，再打印 `drop a`。这解释了为什么「所有者离开作用域就释放」是可预测的。


## 完整示例代码

```rust
// rust-01.rs —— 变量、可变性与所有权
// 运行：rustc --edition 2021 rust-01.rs -o rust-01 && ./rust-01
// 或把内容放进 src/main.rs 后 cargo run

#[derive(Debug, Clone, Copy)]
struct Point {
    x: i32,
    y: i32,
}

#[derive(Debug)]
struct Label {
    text: String,
}

struct Noisy(&'static str);

impl Drop for Noisy {
    fn drop(&mut self) {
        println!("drop {}", self.0);
    }
}

fn take(s: String) -> usize {
    s.len()
} // s 在这里 drop，堆缓冲区随之释放

fn peek(s: &str) -> usize {
    s.len()
} // 只借用，不负责释放

fn make_label(prefix: &str) -> Label {
    Label { text: format!("{prefix}-v1") }
}

fn main() {
    let mut count = 0;                     // mut：同一个绑定可以被赋值
    count += 1;
    let count = count * 10;                // shadowing：新绑定，旧值仍在
    let count = format!("count={count}");  // 还能换类型
    println!("{count}");                   // count=10

    let p = Point { x: 1, y: 2 };
    let q = p;                             // Point: Copy，按位复制
    println!("{} {} {}", p.x, p.y, q.x);   // 1 2 1

    let label = Label { text: String::from("rust") };
    let moved = label;                     // Label 含 String：移动，label 失效
    // println!("{}", label.text);         // E0382: borrow of moved value: `label`
    println!("{}", moved.text);            // rust

    let s = String::from("hello");
    let n = take(s);                       // 所有权进入 take
    // println!("{s}");                    // E0382: borrow of moved value: `s`
    println!("{n}");                       // 5

    let t = String::from("world");
    let m = peek(&t);                      // &String 自动退化为 &str
    println!("{m} {t}");                   // 5 world

    let owned = String::from("ownership");
    let slice: &str = &owned[..4];         // 借用堆缓冲区的前 4 字节
    println!("{slice} / {owned}");         // owne / ownership

    let l = make_label("note");
    println!("{l:?}");                     // Label { text: "note-v1" }

    println!("{}", peek("literal"));       // 7：字面量是 &'static str

    let _a = Noisy("a");
    let _b = Noisy("b");                   // 离开作用域时先 drop b，再 drop a
}
```

## 四、三个常见误区

### 误区一：shadowing 就是重新赋值

现象：写下 `let x = 1; { let x = 2; } println!("{x}");`，以为会打印 2，实际打印 1。

为什么错：花括号里的 `let` 创建了一个新的绑定，作用域只在块内；外层的 `x` 从头到尾没被修改。shadowing 的旧值甚至可能还没释放，只是被新名字挡住了。

正确做法：要修改外层变量，用 `x = 2` 并且声明时加 `mut`；要换类型或换语义，才用 shadowing，并且把它放在离旧值最近的地方，不要跨几十行再遮蔽，否则读代码的人要向上翻很久才能确定当前 `x` 是什么。

### 误区二：`String` 赋值是共享引用，两个变量都能用

现象：从 JavaScript 或 Java 转过来，认为 `let b = a;` 之后 `a` 和 `b` 指向同一个字符串，都能读写。

为什么错：Rust 没有隐式的共享或引用计数。`String` 的赋值是移动：三个字段被复制，源绑定失效。共享必须显式写成 `&a`，共享所有权则要 `Rc<T>` 或 `Arc<T>`。

正确做法：只读场景传 `&a` 或 `a.as_str()`；确实需要两个独立可改的值，用 `a.clone()` 并接受一次分配；需要多处共享同一份数据，用 `Rc<T>`（单线程）或 `Arc<T>`（多线程），而不是指望赋值自动共享。

### 误区三：参数写成 `String` 比 `&str` 更通用、更安全

现象：写了一个 `fn log(msg: String)`，调用方为了保留自己的字符串，每次都得 `s.clone()`；传字面量还得 `String::from("...")`。

为什么错：要求 `String` 意味着「把所有权给我」，函数承诺了超出需要的权限。调用方要么复制，要么失去原值。`&str` 能接收 `String` 的引用、字符串字面量、切片，是对调用方约束最小的选择。

正确做法：只读参数用 `&str`（或泛型 `impl AsRef<str>`），需要保存到结构体、跨线程传递时才取 `String`。返回值同理：能借就借，不能借再返回拥有所有权的值。

## 五、边界与代价

- `clone()` 不是错误，但必须知道成本：一次堆分配加一次 O(n) 的字节复制。在循环里对累积字符串反复 `clone` 或 `s = s + &part`，会退化成 O(n²)；应该用 `push_str` 并配合 `reserve` 预分配。
- `Copy` 只适合小类型。给一个 `[u8; 4096]` 的缓冲区派生 `Copy`，每次传参都会隐式复制 4KB，而且编译器不会提醒你。含 `String`、`Vec` 的类型根本不能实现 `Copy`，因为那会导致双重释放。
- 所有权不防止内存泄漏。`Rc` 循环引用、`std::mem::forget`、`Box::leak` 都能让内存永远不释放；所有权只保证「不悬垂、不 double free、不使用已移动的值」，不保证「一定回收」。
- 反例场景：双向链表、图、带父指针的树。让每个节点拥有下一个节点，会在插入和删除时和借用检查器反复搏斗；这类结构应该用索引加 `Vec` 做 arena，或者用 `Rc<RefCell<Node>>`，而不是硬套单一所有权。
- 遮蔽过多会损害可读性，`mut` 的作用域也应尽量小。一个变量从声明到用完只隔几行，比在两百行的函数里追踪它在哪里被改要可靠得多。

## 六、动手任务

准备一个 `task.rs`，完成三件事，每件都要自己编译验证：

1. 把 `fn take(s: String) -> usize { s.len() }` 改成借用版本，使调用后原字符串还能打印；调用处不许用 `clone`。
2. 修复部分移动：给定 `let label = Label { text: String::from("rust") };`，先打印 `text` 字段，再打印整个 `label` 的 `Debug`。要求不移动字段，提示：用 `&label.text` 借用，而不是 `label.text`。
3. 用 shadowing 把 `let raw = " 42 ";` 依次变成去掉空白的 `&str`、解析后的 `i32`，最后打印 `raw=42`；全程不出现 `mut`，也不出现 `clone`。

预期输出：

```text
name=rust len=4
text=rust
Label { text: "rust" }
raw=42
```

验证方式：`rustc --edition 2021 task.rs -o task && ./task`。然后故意删掉第 1 题里的一个 `&`，确认你能读懂 E0382 里的 `value moved here` 和 `value borrowed here after move` 两个位置分别对应哪一行。

## 七、一句话总结

- 所有权是编译期的唯一负责人制度：赋值和传参默认转移，所有者离开作用域时析构一次。
- `Copy` 是逐位复制，只适用于不含堆资源的小类型；`String`、`Vec`、`Box` 的赋值是移动。
- `mut` 修改同一个绑定且不能换类型，shadowing 创建新绑定且能换类型，两者不能互相替代。
- 只读参数用 `&str`，需要保存才拿 `String`；`clone` 能消除编译错误，但要把分配成本算进去。
- 借用检查器不是障碍，它在编译期替你证明没有 use-after-free 和 double free。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/rust)
- 🧭 章节导航：[← 返回总览：Rust 系统编程实战总览](/blog/posts/rust-roadmap-00-overview/) ｜ [路线目录](/blog/rust-roadmap/) ｜ [下一篇：02 · 借用与生命周期 →](/blog/posts/rust-roadmap-02-borrowing-and-lifetimes/)
