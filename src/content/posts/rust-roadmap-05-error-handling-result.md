---
title: "05 · 错误处理：Result、? 与错误链"
published: 2026-12-11T11:30:00+08:00
description: "一个读取配置并启动服务的小工具，最初写得很直白：let port: u16 = std::env::var(\"PORT\").unwrap().parse().unwrap();。本地环境变量齐全，跑得很好。上线后运维漏配 PORT…"
tags: ["Rust", "进阶", "学习路线"]
category: "Rust学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[Rust 系统编程实战](/blog/rust-roadmap/) · 阶段 2（进阶）· 预计 45 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/rust)。

## 一、先看一个会出事的场景

一个读取配置并启动服务的小工具，最初写得很直白：`let port: u16 = std::env::var("PORT").unwrap().parse().unwrap();`。本地环境变量齐全，跑得很好。上线后运维漏配 `PORT`，进程第一行就 panic，容器重启，日志只有 `called Result::unwrap() on an Err value: NotPresent`，看不出是哪个配置项；重启几次后进了 CrashLoopBackOff。这是第一种翻车：把可预期的失败当成不可能发生。

第二种更隐蔽。为了让错误「好处理」，把所有错误转成字符串：`fn load() -> Result<Config, String>`，内部用 `map_err(|e| e.to_string())?`。日志里能看到 `No such file or directory`，但调用方再也无法区分「文件不存在」和「权限不足」，只能匹配字符串；而字符串会随系统语言和版本变化。同时 `source()` 链断了，真正的根因丢失。

第三种出现在跨层调用。底层返回 `io::Error`，中间层自定义 `ConfigError`，为了省事写 `map_err(|_| ConfigError::LoadFailed)`。用户只看到「配置加载失败」，不知道是路径错还是权限错；排查只能加日志、重现、再猜。

第四种是 `?` 用错地方：在返回 `()` 的 `main` 里写 `let text = std::fs::read_to_string(path)?;`，编译器报 `the ? operator can only be used in a function that returns Result or Option`。很多人这时改成 `unwrap()`，于是回到第一种翻车。错误处理的问题很少是「没写 Result」，多数是「写了但把信息丢了」。

## 二、原理：它到底怎么运作

`Result<T, E>` 是枚举：`Ok(T)` 是成功值，`Err(E)` 是失败原因。没有异常，没有隐式栈展开，失败就是普通返回值，调用方必须处理或显式忽略。「可能失败」因此进入类型系统，函数签名就是文档。

`?` 的展开是 `match expr { Ok(v) => v, Err(e) => return Err(From::from(e)) }`。也就是说，`?` 在返回前会调用 `From::from` 做转换：底层返回 `ParseIntError`，当前函数返回 `ConfigError`，只要存在 `impl From<ParseIntError> for ConfigError` 就能用。标准做法是实现 `From` 而不是 `Into`，因为实现了 `From` 会自动获得 `Into`。

`?` 对 `Option` 同样有效：在返回 `Option` 的函数里，`None` 会直接 `return None`。两种 `?` 不能混用——在返回 `Result` 的函数里对 `Option` 用 `?`，编译器要求你先用 `ok_or`/`ok_or_else` 转成 `Result`。

错误类型有两个受众：人和程序。`Display` 给人看（日志、终端），`Debug` 给开发者看（`{:?}`、panic 信息），`Error::source()` 给错误链看：它返回 `Option<&(dyn Error + 'static)>`，把「因为什么失败」串成链表。好的错误值同时具备三件事：稳定的分类（枚举变体或 `kind()`，让程序能分支）、可读的消息（带关键参数，如哪个配置项、哪个路径）、保留的 source（不把底层错误压成字符串）。

错误分层是关键决定。库应该暴露具体错误枚举：调用方能 `match`，能在不解析字符串的情况下决定重试还是退出；新增变体在语义上是破坏性变更，迫使你认真对待 API。应用（二进制）可以用类型擦除，比如 `Box<dyn Error>` 或 `anyhow::Error`，因为它们只需要「带着上下文往上抛，最后打印」。`anyhow` 的 `.context("读取配置文件")?` 保留 source 链；`thiserror` 用 derive 生成 `Display`、`source` 和 `From`。常见组合是库用 `thiserror` 定义枚举、应用用 `anyhow` 加一层上下文。

`Box<dyn Error>` 有个容易踩的细节：它默认不是 `Send + Sync`。在 `tokio::spawn` 或跨线程传递时需要 `Box<dyn Error + Send + Sync>`，否则报 `future cannot be sent between threads safely`。标准库为它实现了从任意 `E: Error + Send + Sync + 'static` 的 `From`，所以 `?` 仍然可用。

最后是 panic 与 Result 的分工。panic 表示「程序有 bug，继续运行会破坏不变量」，比如数组越界、`Mutex` 中毒后状态不可信；Result 表示「这次操作失败，但程序还能继续」，比如文件不存在、网络超时、用户输入非法。把用户输入解析失败写成 panic，等于把可控失败升级成进程崩溃；反过来，把内部不变量破坏写成 Result，会让每个调用方都背一层永远不会发生的分支。

## 三、代码逐行

先看错误类型和它的 `source` 实现：

```rust
#[derive(Debug)]
enum ConfigError {
    MissingKey(&'static str),
    InvalidPort { key: &'static str, raw: String, source: ParseIntError },
}

impl Error for ConfigError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            ConfigError::InvalidPort { source, .. } => Some(source),
            ConfigError::MissingKey(_) => None,
        }
    }
}
```

- `enum ConfigError` 而不是 `String`：每个变体是稳定分类，调用方可以 `match`「缺 key」和「端口非法」，不用解析消息文本。`MissingKey(&'static str)` 只存 key 名、不分配；`InvalidPort` 存原始字符串和底层 `ParseIntError`，既给人看也给程序判断。
- `source: ParseIntError` 字段与 `source()` 方法同名不是巧合：前者是数据，后者是 trait 方法。`source()` 返回 `Some(source)` 把底层错误挂上链，打印时能追到 `invalid digit found in string`；返回 `None` 表示这是根因。去掉这个方法，日志里只剩「端口非法」，看不到为什么。
- 只 `#[derive(Debug)]` 不够：`Debug` 只保证 `{:?}` 能打印，不提供 `Display` 和 `source`，也不满足 `Error` 约束，`?` 转 `Box<dyn Error>` 时会失败。
- `fn field<'a>(text: &'a str, key: &str) -> Option<&'a str>`：返回借用而不是 `String`，避免为每个配置项分配。`find_map` 里的两个 `?` 都在 `Option` 上下文提前返回 `None`：key 不匹配就跳过这一行，`=` 不匹配也跳过。这个函数只负责「找值」，不负责校验，职责单一。
- `raw.parse::<u16>().map_err(|source| ConfigError::InvalidPort { key: "PORT", raw: raw.to_string(), source })?`：这里刻意不用 `From`。`From<ParseIntError>` 只看得到解析错误本身，拿不到「哪个 key、原始值是什么」；`map_err` 在转换时把上下文一起带上。无上下文转换用 `From`，有上下文就用闭包手工构造。
- `field(text, "HOST").ok_or(ConfigError::MissingKey("HOST"))?`：`Option` 到 `Result` 的桥。`ok_or` 会立刻构造错误值（即使成功也构造），`ok_or_else` 接受闭包、惰性构造；这里错误值只是一个 `&'static str`，用 `ok_or` 足够，构造昂贵时才该用 `ok_or_else`。
- `Ok(raw.parse::<u16>()?)` 在 `parse_port_plain` 里：`?` 把 `ParseIntError` 通过 `From` 转成 `PortError` 再返回。这是「错误类型不同但语义一致」时的标准写法；这里若也手写 `map_err`，就多一层无意义的样板。
- `main` 里的 `while let Some(cause) = current`：沿 `source()` 链迭代，每层打印一次，最后停在根因。`current` 的生命周期始终绑定在 `err` 上，所以不能把 `err` 提前 drop；这也是错误链通常只在最外层打印一次，而不是每层都打印的原因。


## 完整示例代码

```rust
use std::error::Error;
use std::fmt;
use std::num::ParseIntError;

// 应用层错误：调用方可以 match 出具体分支。
#[derive(Debug)]
enum ConfigError {
    MissingKey(&'static str),
    InvalidPort {
        key: &'static str,
        raw: String,
        source: ParseIntError,
    },
}

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ConfigError::MissingKey(key) => write!(f, "缺少配置项 `{key}`"),
            ConfigError::InvalidPort { key, raw, .. } => {
                write!(f, "配置项 `{key}` 的值 `{raw}` 不是 0-65535 的整数")
            }
        }
    }
}

impl Error for ConfigError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            ConfigError::InvalidPort { source, .. } => Some(source),
            ConfigError::MissingKey(_) => None,
        }
    }
}

// 第二层错误：没有额外上下文，正好可以让 ? 自动 From。
#[derive(Debug)]
struct PortError(ParseIntError);

impl fmt::Display for PortError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "端口不是整数：{}", self.0)
    }
}

impl Error for PortError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        Some(&self.0)
    }
}

impl From<ParseIntError> for PortError {
    fn from(source: ParseIntError) -> Self {
        PortError(source)
    }
}

struct Config {
    host: String,
    port: u16,
}

// 只负责「找值」，不负责校验：返回借用，避免分配。
fn field<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    text.lines()
        .find_map(|line| line.strip_prefix(key)?.strip_prefix('='))
        .map(str::trim)
}

fn parse_port_plain(raw: &str) -> Result<u16, PortError> {
    Ok(raw.parse::<u16>()?) // ? 在这里调用 From<ParseIntError>
}

fn parse_port(text: &str) -> Result<u16, ConfigError> {
    let raw = field(text, "PORT").ok_or(ConfigError::MissingKey("PORT"))?;
    raw.parse::<u16>().map_err(|source| ConfigError::InvalidPort {
        key: "PORT",
        raw: raw.to_string(),
        source,
    })
}

fn load(text: &str) -> Result<Config, ConfigError> {
    let host = field(text, "HOST")
        .ok_or(ConfigError::MissingKey("HOST"))?
        .to_string();
    let port = parse_port(text)?; // 同类型错误直接向上抛，不经过 From
    Ok(Config { host, port })
}

fn main() {
    println!("{:?}", parse_port_plain("8080")); // Ok(8080)

    let bad = "HOST=127.0.0.1\nPORT=80a";
    match load(bad) {
        Ok(cfg) => println!("启动于 {}:{}", cfg.host, cfg.port),
        Err(err) => {
            eprintln!("加载配置失败：{err}");
            // 沿 source 链打印根因：给人看的最后一层。
            let mut current = err.source();
            while let Some(cause) = current {
                eprintln!("  原因：{cause}");
                current = cause.source();
            }
        }
    }
}
```

## 四、三个常见误区

### 误区一：`?` 只能用于同一种错误类型

现象：底层 `parse()` 返回 `ParseIntError`，当前函数返回 `ConfigError`，于是以为必须写 `match` 或 `map_err` 才能用 `?`。为什么错：`?` 的展开包含 `From::from(e)`，只要目标错误类型实现了 `From<源错误>`，就能直接转。正确做法：给错误枚举加 `impl From<ParseIntError>`，或用 `thiserror` 的 `#[from]`；如果需要附加上下文（key、路径、原始值），就用 `map_err`，因为 `From` 拿不到这些信息。

### 误区二：库的公共 API 用 `Box<dyn Error>` 更「通用」

现象：一个给团队用的解析库，所有函数都返回 `Result<T, Box<dyn Error>>`，理由是「调用方不用关心具体错误」。为什么错：类型擦除让调用方失去分支能力，只能把错误转成字符串做匹配，或者 `downcast_ref` 猜类型；字符串一改，调用方的判断就静默失效。此外它默认不带 `Send + Sync`，在异步或多线程里还要额外加约束。正确做法：库暴露 `thiserror` 定义的枚举（或手写枚举），让调用方 `match`；应用层在 `main` 或 handler 边界用 `anyhow` 加上下文，再统一转成响应或退出码。

### 误区三：`unwrap()` 是原罪，任何地方都不能用

现象：有人把所有 `unwrap()` 改成 `match` 加默认值，结果「读不到配置就用默认值」的改动，让服务在配置写错时静默连到测试库。为什么错：`unwrap()` 的问题不是「会 panic」，而是「panic 的信息和时机是否可接受」。在测试、原型，以及不变量已被类型或前置检查保证的地方（例如字面量 `"8080".parse::<u16>().unwrap()`），panic 是清晰且正确的失败方式。正确做法：不可信输入用 `?` 加上下文；确实不可能失败的地方用 `expect("这里的不变量是……")` 写清原因；`unwrap_or` 只用于失败有合理默认值、且默认值不会掩盖配置错误的场景。

## 五、边界与代价

`anyhow` 的代价是类型擦除：它能携带上下文链、能 `downcast_ref`，但调用方无法在编译期穷尽分支；每个错误还会做一次堆分配（只发生在错误路径，通常可接受）。库如果把 `anyhow::Error` 放进公共签名，等于把「不可枚举」传染给所有下游，这是很多团队明令禁止的。

`thiserror` 的代价是代码体积和编译时间：每个变体生成 `Display` 和 `From`，枚举越大越明显；但它没有运行时开销，错误值就是一个枚举。真正要小心的是「为每个底层错误都建一个变体」——错误枚举会膨胀成底层库的镜像，改一次依赖就要改一圈；更好的做法是按「调用方需要区分的粒度」建变体，其余用 `#[from]` 或 `source` 保留。

用 `String` 当错误类型是最贵的选择：看似零成本，实际丢掉了分类和 source，迫使调用方做字符串匹配；一旦要国际化或改文案，所有匹配点一起坏。`Box<dyn Error>` 比 `String` 好，但仍有类型擦除和 `Send` 约束问题。

反例场景：一个只被 `main` 调用的命令行小工具，只有一条错误路径，却定义了 12 个变体的错误枚举、写了 80 行 `Display` 和 `From`。这里的抽象成本远高于收益，直接用 `anyhow` 加三行 `.context()` 就够。反过来，一个会被几十个下游调用的 SDK，用 `anyhow` 就是把自己的懒散变成别人的负担。

另外，`?` 不能跨越 `spawn` 的线程边界：`thread::spawn(move || { may_fail()?; Ok(()) })` 里的闭包必须自己返回 `Result`，外层 `join()` 拿到的是 `Result<Result<T, E>, Box<dyn Any + Send>>`，需要两层解包。跨线程时错误类型通常还要满足 `Send + 'static`，这也是 `Box<dyn Error>` 不够用的原因之一。

## 六、动手任务

在示例代码上完成三件事，15 分钟内可验证：

1. 给 `ConfigError` 加变体 `InvalidHost { value: String }`，当 `HOST` 为空或长度超过 15 时返回它；`Display` 写成「主机名 `{value}` 非法（长度 1-15）」。
2. 把 `field` 末尾的 `.map(str::trim)` 去掉，改在 `parse_port` 里先 `trim` 再解析，并让 `raw` 字段保存 trim 之后的值；用 `"PORT= 8080 "` 验证成功、`"PORT=80a"` 验证错误链仍然完整。
3. 把 `main` 改成 `fn main() -> Result<(), Box<dyn Error>>`，失败时直接 `?` 向上抛，观察标准库打印的 `Error: ...` 格式和进程退出码（`echo $?` 或 PowerShell 的 `$LASTEXITCODE`）。

预期：第 2 步的 `"PORT= 8080 "` 输出 `Ok(8080)`；第 3 步失败时退出码为 1，打印的是错误的 `Debug` 表示（`Error: InvalidPort { ... }`），不是 `Display` 文案，也不展开 source 链——想看到根因仍需自己遍历，这正是 `main` 的 `Termination` 实现的边界。

## 七、一句话总结

- `?` 等于 `match` 加 `From::from`；错误类型不同不是障碍，缺少 `From` 才是。
- 错误值要同时服务人和程序：枚举给程序分类，`Display` 给人看，`source()` 保留根因。
- 库暴露具体错误枚举（`thiserror`），应用用类型擦除加上下文（`anyhow`），不要把两者反过来。
- `unwrap` 不是禁用词，但要能说清「为什么这里不可能失败」；不可信输入一律用 `?`。
- panic 处理 bug，Result 处理可预期的失败；把两者混用，不是崩就是静默。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/rust)
- 🧭 章节导航：[← 上一篇：04 · trait 与泛型约束：Rust 的抽象方式](/blog/posts/rust-roadmap-04-traits-and-generics/) ｜ [路线目录](/blog/rust-roadmap/) ｜ [下一篇：06 · 并发与工程：Send/Sync 与 cargo 工作区 →](/blog/posts/rust-roadmap-06-concurrency-and-workspace/)
