---
title: "12 · 工程化：workspace、测试与发布"
published: 2026-12-11T15:00:00+08:00
description: "一个八万行的 Rust 服务，最初只有一个 crate。半年后同时出现五个症状：cargo test 全量跑四十分钟，改一行要等十二分钟编译完；三个子模块各自写 serde = \"1.0.x\"，cargo tree -d 显示链接…"
tags: ["Rust", "精通", "学习路线"]
category: "Rust学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[Rust 系统编程实战](/blog/rust-roadmap/) · 阶段 4（精通）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/rust)。

## 一、先看一个会出事的场景

一个八万行的 Rust 服务，最初只有一个 crate。半年后同时出现五个症状：`cargo test` 全量跑四十分钟，改一行要等十二分钟编译完；三个子模块各自写 `serde = "1.0.x"`，`cargo tree -d` 显示链接了两份 serde，编译时间几乎翻倍；CI 里只跑 `cargo test`，fmt 与 clippy 靠人自觉，合并到 main 上才发现 `-D warnings` 过不了；发布时在 Ubuntu 24.04 上构建的二进制，拷到 CentOS 7 上运行报 `GLIBC_2.28 not found`；README 里的示例早就编译不过，却没人发现——因为它从来没被编译过。

这些问题每一个都有明确答案，但它们不会自己变好。工程化做的事情就是把「靠自觉」的部分变成「靠命令」：目录结构定死依赖怎么解析，测试位置定死能测什么，CI 里四条命令定死什么算通过，发布目标定死二进制能跑在哪。

## 二、原理：它到底怎么运作

workspace：根 `Cargo.toml` 写 `[workspace] members = ["core", "cli"]`，所有成员共享一个 `Cargo.lock` 和一个 `target/` 目录。`[workspace.dependencies]` 集中声明版本，成员用 `serde = { workspace = true }` 引用。收益有三条：版本只有一个真相源；`cargo test -p core` 只跑一个包；增量产物共享，改 cli 不必重编 core。

resolver 是个容易漏的细节：edition 2021 的包默认 `resolver = "2"`，它把 build-dependencies、dev-dependencies 的特性解析与普通依赖分开，避免「测试依赖顺手开了某个 feature，把发布产物也撑大」。虚拟 workspace（根目录没有 `[package]`）不会从成员继承 edition，所以必须在根 `[workspace]` 下显式写 `resolver = "2"`。

依赖版本：`serde = "1.0.100"` 是 caret 语义，等价于 `^1.0.100`，允许 1.x 内任意更高版本；要锁死写 `=1.0.100`。两个不同 major 的同名 crate 会同时存在，类型互不兼容——「明明都是 serde 却传不进去」就是这么来的，用 `cargo tree -d` 查重复。

features 是第二个版本维度。default feature 一旦被下游关掉（`default-features = false`），本来「总是存在」的 API 就会消失，所以库作者要习惯把可选能力放进显式 feature，并且让 CI 用 `--all-features` 和 `--no-default-features` 各跑一遍——只测默认组合，等于没测 feature 边界。

测试分三层，能力边界完全不同。单元测试写在同文件的 `#[cfg(test)] mod tests` 里，能访问私有项，`cargo test --lib`；集成测试在 `tests/` 目录下，每个文件是一个独立 crate，只能 `use` 库的公开 API，`cargo test --test api`；文档测试是 `///` 注释里的代码块，会被抽出来单独编译并执行，`cargo test --doc`。文档测试的价值是「文档永远不会烂」，代价是每个 doctest 都是独立编译单元，数量多了会明显拖慢 `cargo test`。

还有一条默认规则容易踩：在 workspace 根目录跑 `cargo test` 会跑全部成员，只想验证一个包时必须显式写 `-p`，否则你以为的「局部验证」其实是全量验证，等待时间也会跟着翻倍。

CI 四道闸门：`cargo fmt --all --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test --all-features`、`cargo audit`（查 RustSec 漏洞库）。`-D warnings` 是把警告升级成错误，也是让 clippy 真正起作用的唯一办法——不加它，团队里没人会去看警告。

交叉编译：`rustup target add x86_64-unknown-linux-musl`，然后 `cargo build --release --target x86_64-unknown-linux-musl`。musl 静态链接，不依赖目标机的 glibc；代价是二进制大一些，依赖 C 库的 crate（openssl-sys、libgit2-sys）需要开 vendored 特性或换纯 Rust 实现。要兼容老 glibc，可以用 `cargo zigbuild` 指定 glibc 版本，或者干脆在老系统的容器里构建。

MSRV：`package.rust-version = "1.74"` 声明最低支持版本。它不是装饰：cargo 解析依赖时会用它检查兼容性，下游用户也会拿它判断能不能用。策略上要么「最新稳定版减两个版本」，要么「跟随某个 LTS 发行版自带的版本」，两种都行，关键是写进 CI 并且真的用那个版本跑一次。

## 三、代码逐行

下面的内容是一个库 crate 的全部源码。`cargo new --lib calc` 之后把 `src/lib.rs` 换成它，`cargo test` 会同时跑三个单元测试和一个文档测试。

关键行逐条说明：

`//!` 开头的模块文档会被 rustdoc 抽走，里面的代码块就是 doctest；它被编译成一个独立 crate 再运行，所以必须写 `use calc::...`，不能假设和库共享作用域。

`#![warn(missing_docs)]`：crate 级属性，要求每个公开项都带文档；配合 CI 里的 `-D warnings` 就变成硬性要求。它和工作区的 lint 配置是同一个思路——把约定写成编译器能检查的规则，而不是写在 README 里靠自觉。

`#[derive(Debug, PartialEq, Eq)]`：三个 derive 各有用途。`Debug` 是 `assert_eq!` 失败时要打印值，`PartialEq` 是断言比较，`Eq` 让它在更严格的相等语义里也成立。少写 `Debug`，`assert_eq!` 直接编译不过。

`pub struct ParseError(pub String)`：字段特意标了 `pub`。集成测试在另一个 crate 里，只能通过公开字段或方法看错误内容；字段私有的话，`tests/api.rs` 只能断言「出错了」，断言不了「错在哪」。

`let t = s.trim();` 先 trim 再 parse：`" 42 "` 在业务上合法，`"4 2"` 不合法。这一步把「空白容忍」的规则收在一处，而不是散在每个调用点。

`t.parse::<i64>().map_err(|_| ParseError(t.to_string()))`：`map_err` 丢掉 `ParseIntError` 的内部结构，只保留原始输入。上层要的是「哪个值解析失败」，而不是「是空串还是溢出」，后者放进日志反而更难定位。

`#[cfg(test)]`：这一行保证测试模块在 release 构建里整个消失，不进产物，也不产生运行时成本。

`use super::*;`：测试模块是子模块，`super` 指回父模块；有了它才能直接写 `parse_i64` 而不是 `crate::parse_i64`。

`assert_eq!(parse_i64(" 7 "), Ok(7))`：能这么写，是因为 `Result<i64, ParseError>` 同时实现了 `PartialEq` 和 `Debug`，两者缺一个这条断言就编译不过——这是新手最常撞的一堵墙。


## 完整示例代码

```rust
// src/lib.rs —— cargo new --lib calc 之后替换本文件
// 运行：cargo test（单元测试 + 文档测试一起跑）
#![warn(missing_docs)]

//! 一个最小但完整的库：解析有符号整数，以及做饱和加法。
//!
//! 下面这个代码块就是文档测试，`cargo test` 会把它编译成
//! 独立 crate 并真的执行一遍：
//!
//! ```
//! use calc::{parse_i64, sat_add};
//! assert_eq!(parse_i64(" 42 "), Ok(42));
//! assert!(parse_i64("4 2").is_err());
//! assert_eq!(sat_add(i64::MAX, 1), i64::MAX);
//! ```

/// 解析失败时保留原始输入，方便上层拼出「哪个值错了」。
#[derive(Debug, PartialEq, Eq)]
pub struct ParseError(pub String);

/// 允许前后空白，但不允许中间有空白：`" 42 "` 合法，`"4 2"` 不合法。
pub fn parse_i64(s: &str) -> Result<i64, ParseError> {
    let t = s.trim();
    // map_err 丢掉 ParseIntError 的细节，只留下原始输入
    t.parse::<i64>().map_err(|_| ParseError(t.to_string()))
}

/// 溢出时贴边而不是回绕：对金额、计数一类的语义更安全。
pub fn sat_add(a: i64, b: i64) -> i64 {
    a.saturating_add(b)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trims_surrounding_whitespace() {
        assert_eq!(parse_i64(" 7 "), Ok(7));
    }

    #[test]
    fn rejects_inner_whitespace() {
        let e = parse_i64("4 2").unwrap_err();
        assert_eq!(e.0, "4 2"); // 断言到具体内容，而不是只说「出错了」
    }

    #[test]
    fn saturates_at_both_ends() {
        assert_eq!(sat_add(i64::MAX, 1), i64::MAX);
        assert_eq!(sat_add(i64::MIN, -1), i64::MIN);
    }
}
```

## 四、三个常见误区

### 误区一：workspace 只是把目录整理得好看一点

现象：把所有 crate 放进一个文件夹，各自独立 `Cargo.toml`，不做任何配置，以为这就是 workspace。

为什么错：真正的 workspace 会共享 `Cargo.lock` 与 `target/`，这会改变依赖解析结果、编译缓存和测试范围。目录长得像而配置没写，等于什么都没得到，还会让人以为版本已经统一了。

正确做法：根 `Cargo.toml` 写 `[workspace] members` 与 `[workspace.dependencies]`，成员用 `dep.workspace = true` 引用；用 `cargo metadata` 确认每个包都在 workspace 里。

### 误区二：集成测试能测私有函数

现象：在 `tests/` 下写 `use calc_core::internal_helper;`，编译报「私有项」。

为什么错：`tests/` 下每个文件会被当成独立 crate 编译，只能看到目标库的公开接口，这是刻意的边界——它逼你从使用者视角测 API，而不是测实现细节。

正确做法：要测私有函数，写同文件的 `#[cfg(test)] mod tests`；想让外部也能测，就说明它本来就该是公开 API，先想清楚契约再决定。

### 误区三：`cargo test` 通过就等于 CI 通过

现象：本地 `cargo test` 全绿，PR 里仍然被卡住，因为 fmt 有差异、clippy 报了三条警告。

为什么错：`cargo test` 只跑测试，不跑格式化检查、不跑 lint、不查漏洞库。这三件事恰好是最容易在多人协作里失控的部分——每个人的编辑器设置都不一样。

正确做法：把四条命令写进 CI，顺序按「便宜的先跑」：fmt → clippy → test → audit，前三秒就能失败的绝不等到十分钟后。

## 五、边界与代价

第一，workspace 不是越大越好。成员多到几十个时，`cargo build` 的默认行为会构建全部成员，本地一次改动可能触发大面积重编；这时候要习惯 `-p <pkg>`、`--no-default-features`，并且把编译最重的依赖单独成包，避免它被频繁改动牵连。

第二，doctest 会显著拖慢测试。它是每个代码块一个独立编译单元，几十个 doctest 就能让 `cargo test` 多花一分钟。常规做法是只给公开 API 写示例，复杂场景放 `tests/`，并且用 `# ` 前缀隐藏掉 `use` 与 `fn main` 之类的样板行。

第三，musl 静态链接不是免费的。二进制会大几 MB，某些依赖需要 vendored 重新编译 C 代码，构建时间明显变长；如果目标机与构建机 glibc 版本一致，动态链接反而是更省事的选择。

第四，MSRV 是一份承诺。写低了，用户拿着老工具链编译失败会来提 issue；写高了，会把还在用 LTS 发行版的用户挡在门外。最糟的是「写了但从不验证」，那份声明就变成了装饰。

第五，工程化的收益是延迟的，成本是即时的。建 workspace、写 CI、配交叉编译，在当周看都是「不产出功能」的活；真正的回报出现在半年后有人接手、或者要给第二个平台发布的时候。判断要不要做，看的不是「今天有没有用」，而是「这件事会不会重复发生」——每天重复一次的手工步骤，就值得写成脚本。

反例场景：为了显得「工程化」，把三个文件拆成五个 crate，每个都带自己的 `Cargo.toml`。结果是改一行业务代码要跨三个包、跑三次 `cargo test`，编译时间反而更长，边界也没换来任何复用。拆分应该跟着「发布单元」和「编译依赖方向」走，而不是跟着文件夹美观走。

## 六、动手任务

把上一节的 `calc` 拆成一个 workspace，目录如下：

```text
calc/
├── Cargo.toml          # [workspace] members = ["core", "cli"]
├── core/
│   ├── Cargo.toml      # name = "calc-core"
│   └── src/lib.rs      # parse_i64 / sat_add / 单元测试 / doctest
└── cli/
    ├── Cargo.toml      # name = "calc-cli", 依赖 calc-core = { path = "../core" }
    └── src/main.rs     # 从 stdin 读一行，调用 parse_i64，打印结果
```

要求与验收：

1. 根 `Cargo.toml` 里写 `resolver = "2"` 和 `[workspace.dependencies]`，`core` 与 `cli` 都从 workspace 引用同一个依赖版本。
2. `core` 里保留三个单元测试与一个 doctest；`cli` 里加 `tests/cli.rs`，调用 `calc_core::parse_i64` 断言一次成功和一次失败。
3. 依次运行 `cargo test -p calc-core`、`cargo test -p calc-cli`、`cargo fmt --all --check`、`cargo clippy --all-targets -- -D warnings`，四条都要退出码为 0。
4. 用 `cargo tree -d` 确认没有重复依赖；再用 `cargo build --release` 看 `target/` 是否只有一个（这就是 workspace 共享的证据）。
5. 在根目录跑一次 `cargo test --workspace`，确认它等价于分别跑两个包；再把 `cli/tests/cli.rs` 里的断言改成错误值，确认 `-p calc-cli` 失败而 `-p calc-core` 仍然通过——这条验证的是「测试范围可控」本身。

预期：`cargo test -p calc-core` 显示 3 个单元测试通过加 1 个 doctest 通过；刻意把 doctest 里的断言改成错的，`cargo test` 必须失败——如果它没失败，说明 `//!` 写错了位置，doctest 根本没被收集。

## 七、一句话总结

- workspace 的实质是共享 `Cargo.lock` 与 `target/`，写 `[workspace.dependencies]` 之后版本才真正只有一个来源。
- 单元测试能碰私有项，集成测试只能走公开 API，文档测试保证示例永远可编译，三者不可互相替代。
- CI 至少四道闸门：fmt、clippy（`-D warnings`）、test、audit，缺一道就等于把检查交给自觉。
- musl 交叉编译换来的是「不依赖目标机 glibc」，付出的是体积、构建复杂度和 C 依赖的额外处理。
- MSRV 不是注释而是承诺，写进 `rust-version` 就必须有一条 CI 真的用那个版本跑过。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/rust)
- 🧭 章节导航：[← 上一篇：11 · 性能与零成本抽象](/blog/posts/rust-roadmap-11-zero-cost-performance/) ｜ [路线目录](/blog/rust-roadmap/) ｜ [返回路线主页：Rust 系统编程实战 →](/blog/rust-roadmap/)
