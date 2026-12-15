---
title: "09 · Web 服务与状态管理：axum、共享状态与优雅关闭"
published: 2026-12-11T13:30:00+08:00
description: "一个内部商品服务上线第一周，B 端上传商品图，接口返回 413，响应体是纯文本 length limit exceeded。查文档才知道 axum 的 Json 提取器默认限制请求体 2MB。这是 axum 的设计：body li…"
tags: ["Rust", "实战", "学习路线"]
category: "Rust学习路线"
draft: false
---

> [!TIP]
> **所属路线**：[Rust 系统编程实战](/blog/rust-roadmap/) · 阶段 3（实战）· 预计 50 分钟
> 想边读边记录进度与做本节 4 道随堂测验？可前往 [NoteLab 分栏阅读器](https://haolo.cloud/learn/languages/rust)。

## 一、先看一个会出事的场景

一个内部商品服务上线第一周，B 端上传商品图，接口返回 413，响应体是纯文本 `length limit exceeded`。查文档才知道 axum 的 Json 提取器默认限制请求体 2MB。这是 axum 的设计：body limit 是显式的一层，不藏在配置里，要放宽就自己加 `DefaultBodyLimit::max`。

第二周出现 P99 抖动。handler 里为了图省事写了 `let map = state.items.lock().unwrap();`，拿着锁跨过 .await 去查数据库。`std::sync::MutexGuard` 不是 Send，编译器先拦下来：`error[E0277]: future cannot be sent between threads safely`，note 里写着 the trait Send is not implemented for MutexGuard。有人照提示换成 `tokio::sync::Mutex`，编译过了，锁却在 await 期间一直被持有，所有请求串行，QPS 从 3000 掉到 200。

第三周滚动发布，每发一次版监控就有十几秒 5xx。进程收到 SIGTERM 直接退出，正在处理的请求被切断；`axum::serve` 默认不开优雅关闭，信号得自己接。

还有一个几乎人人都撞过的编译错误：把 Json 提取器写在 State 前面，报 `error[E0277]: the trait bound Json<CreateItem>: FromRequestParts is not satisfied`。消费 body 的提取器必须放在参数最后一位，因为它把 body 读走了，后面的参数就拿不到。

## 二、原理：它到底怎么运作

axum 站在 hyper 与 tower 之上，核心只有三层。第一层是 Router：它本身是一个 tower Service，route 把「路径模式 + 方法」映射到 MethodRouter。0.8 起路径参数写成 `{id}`，通配是 `{*rest}`，与 0.7 的 `:id` 不同，照旧版抄会静默 404，因为 `:id` 在 0.8 里只是一个普通字面量段。

第二层是提取器。handler 就是普通 async fn，axum 通过 Handler trait 的分支实现把参数逐个转出来。参数分两类：实现 FromRequestParts 的只借用请求的一部分（State、Path、Query、HeaderMap、Method、Uri），可以出现多个；实现 FromRequest 的要消耗 body（Json、Form、String、Bytes），只能有一个且必须放在最后。这就是提取器顺序错误的编译错误来源，也是 body 只能读一次的原因。

第三层是响应。返回值只要实现 IntoResponse 就行：`Json<T>`、`StatusCode`、`(StatusCode, Json<T>)`、String、空元组都实现了。统一错误处理就是给自己的错误类型实现 IntoResponse，把内部错误映射成固定的状态码和 JSON 形状，handler 里只写 `?`。

State 由 with_state 注入，要求 Clone + Send + Sync + 'static。Clone 是因为每个请求的 handler 都拿一份；真正的共享数据放在 Arc 里，clone 只是加引用计数，不会复制 HashMap。with_state 之后 Router 的状态类型从 AppState 变成 ()，才能交给 axum::serve。

中间件是 tower 的 Layer，`from_fn` 把一个 async fn 包装成 Layer，形状是（提取器..., Request, Next）到 Response，`Next::run` 调内层。多个 .layer 从后往前套：最后加的在最外层，所以日志中间件通常最后加，能看到所有响应，包括 404 和 405。

优雅关闭由 `with_graceful_shutdown` 完成：信号到达后停止 accept，等已建立的连接把当前请求处理完，serve 才返回。它不等你 spawn 出去的后台任务，也不替你关连接池——那两件事得自己写。

## 三、代码逐行

完整程序在 code 字段里，`cargo run` 就起在 127.0.0.1:3000。为了方便跑通，存储用进程内的 `HashMap`，把 repository 换成 sqlx 的 PgPool 只需要改 AppState 的字段与几个方法，路由和中间件完全不动。

```rust
#[derive(Clone)]
struct AppState {
    items: Arc<RwLock<HashMap<u64, Item>>>,
    next_id: Arc<AtomicU64>,
    started: Instant,
}
```

**第 1 行**：每个字段都满足 Clone：Arc 加计数，Instant 是 Copy。锁选 `tokio::sync::RwLock` 而不是 std 的：std 的 guard 不是 Send，只要它和 await 出现在同一个 future 里，就很容易触发 future cannot be sent between threads；tokio 的 guard 是 Send，read() 与 write() 本身也是异步的。读多写少用 RwLock 而不是 Mutex，多个读请求可以同时拿锁。

**第 2 行**：没有把整个 AppState 塞进一个 `Arc<Mutex<AppState>>`。那样每次访问都要先拿锁，连读 started 这种常量都得排队，锁的粒度变成了整个服务。字段级共享让无状态字段（started、req_seq）完全不参与竞争。

```rust
map.get(&id).cloned().map(Json).ok_or(AppError::NotFound(id))
```

**第 3 行**：先 `cloned()` 把 Item 复制出来，再在返回表达式里交给 Json。这样读锁在整个函数体结束时释放，锁的生命周期与响应序列化解耦。如果直接返回 `&Item`，不仅编译不过，还会把 guard 带进 future，把并发读变成串行。

**第 4 行**：`ok_or` 把 Option 转成 Result，错误类型就是自定义的 AppError。这里不用 `unwrap`：找不到是正常的 404，不是 bug；用 unwrap 会 panic，hyper 兜住之后客户端只收到一个空 500，日志里还找不到是哪个 id。

```rust
async fn create_item(State(state): State<AppState>, Json(body): Json<CreateItem>)
    -> Result<(StatusCode, Json<Item>), AppError> { ... }
```

**第 5 行**：提取器顺序就是这里的写法：State 在前、Json 在最后。函数签名里的 `Result<(StatusCode, Json<Item>), AppError>` 同时表达成功与失败，成功返回 201 加实体，失败由 AppError 统一转成 JSON 错误体。

**第 6 行**：`state.items.write().await.insert(item.id, item.clone())` 是一整条语句，写锁的 guard 在分号处释放，后面拼响应时不再持锁。把 insert 的结果拿去做别的事会把 guard 留到下一个 await，这是把「串行化」写回来的最常见方式。

```rust
impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let (status, msg) = match self { ... };
        (status, Json(json!({ "ok": false, "error": msg }))).into_response()
    }
}
```

**第 7 行**：错误只有一个出口。所有 handler 用 `?` 把错误往上抛，状态码与 JSON 形状在一处决定；将来要加 request id、错误码枚举、i18n，也只改这一处。把错误文案直接写成数据库原始报错是常见事故，会泄露表结构。

```rust
async fn log_request(State(state): State<AppState>, req: Request, next: Next) -> Response
```

**第 8 行**：中间件的参数顺序是「提取器在前、Next 最后」。拿到 `next.run(req).await` 的响应之后才能改响应头，因为响应头一旦写出就固定了；这也是为什么安全头、request id 都写在中间件里而不是 handler 里。

```rust
middleware::from_fn_with_state(state.clone(), log_request)
```

**第 9 行**：中间件要读 AppState，所以用 from_fn_with_state 而不是 from_fn，把状态的副本交给 Layer。.layer 的位置在 .with_state 之前：先把中间件套到 `Router<AppState>` 上，再一次性把状态注入，顺序反了会报状态类型不匹配。

```rust
axum::serve(listener, app).with_graceful_shutdown(shutdown_signal()).await
```

**第 10 行**：serve 返回之后才轮到「关连接池、刷日志、退出进程」。把 `println!("连接已排空")` 放在这一行后面，是验证优雅关闭是否真的生效的最简办法；如果它先于请求日志出现，说明没有等 serve 返回就退出了。


## 完整示例代码

```rust
// Cargo.toml
// [package]
// name = "axum-state"
// version = "0.1.0"
// edition = "2021"
//
// [dependencies]
// axum = "0.8"
// tokio = { version = "1", features = ["full"] }
// serde = { version = "1", features = ["derive"] }
// serde_json = "1"
//
// 运行：cargo run
// 另开终端：
//   curl -s localhost:3000/health
//   curl -s -X POST localhost:3000/items -H "Content-Type: application/json" -d '{"name":"keyboard","qty":3}'
//   curl -s localhost:3000/items/1
//   curl -s -o /dev/null -w "%{http_code}\n" localhost:3000/items/99
//   curl -s -o /dev/null -w "%{http_code}\n" -X POST localhost:3000/items      # 415
// 然后 Ctrl+C，观察先排空、再退出的日志顺序。

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Instant;

use axum::extract::{Path, Request, State};
use axum::http::{HeaderValue, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::RwLock;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Item {
    id: u64,
    name: String,
    qty: u32,
}

#[derive(Debug, Deserialize)]
struct CreateItem {
    name: String,
    qty: u32,
}

/// 每个请求 clone 一份；真正的数据在 Arc 里。
#[derive(Clone)]
struct AppState {
    items: Arc<RwLock<HashMap<u64, Item>>>,
    next_id: Arc<AtomicU64>,
    req_seq: Arc<AtomicU64>,
    started: Instant,
}

impl AppState {
    fn new() -> Self {
        Self {
            items: Arc::new(RwLock::new(HashMap::new())),
            next_id: Arc::new(AtomicU64::new(0)),
            req_seq: Arc::new(AtomicU64::new(0)),
            started: Instant::now(),
        }
    }

    fn alloc_id(&self) -> u64 {
        self.next_id.fetch_add(1, Ordering::Relaxed) + 1
    }
}

/// 所有错误只有一个出口，handler 里只写 ?。
enum AppError {
    NotFound(u64),
    BadRequest(String),
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let (status, msg) = match self {
            AppError::NotFound(id) => (StatusCode::NOT_FOUND, format!("item {id} not found")),
            AppError::BadRequest(m) => (StatusCode::BAD_REQUEST, m),
        };
        (status, Json(json!({ "ok": false, "error": msg }))).into_response()
    }
}

async fn health(State(state): State<AppState>) -> Json<Value> {
    let items = state.items.read().await.len();
    Json(json!({
        "ok": true,
        "uptime_s": state.started.elapsed().as_secs(),
        "items": items,
    }))
}

async fn list_items(State(state): State<AppState>) -> Json<Vec<Item>> {
    let mut items: Vec<Item> = state.items.read().await.values().cloned().collect();
    items.sort_by_key(|i| i.id);
    Json(items)
}

async fn get_item(State(state): State<AppState>, Path(id): Path<u64>) -> Result<Json<Item>, AppError> {
    let map = state.items.read().await;
    map.get(&id).cloned().map(Json).ok_or(AppError::NotFound(id))
}

async fn create_item(
    State(state): State<AppState>,
    Json(body): Json<CreateItem>,
) -> Result<(StatusCode, Json<Item>), AppError> {
    let name = body.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::BadRequest("name must not be empty".into()));
    }
    if body.qty == 0 {
        return Err(AppError::BadRequest("qty must be greater than 0".into()));
    }
    let item = Item {
        id: state.alloc_id(),
        name,
        qty: body.qty,
    };
    // 写锁在语句结束处释放，不跨 await
    state.items.write().await.insert(item.id, item.clone());
    Ok((StatusCode::CREATED, Json(item)))
}

async fn delete_item(
    State(state): State<AppState>,
    Path(id): Path<u64>,
) -> Result<StatusCode, AppError> {
    match state.items.write().await.remove(&id) {
        Some(_) => Ok(StatusCode::NO_CONTENT),
        None => Err(AppError::NotFound(id)),
    }
}

/// 中间件：先放行，拿到响应后再补头、再打日志。
async fn log_request(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let method = req.method().clone();
    let path = req.uri().path().to_string();
    let start = Instant::now();
    let mut res = next.run(req).await;
    res.headers_mut()
        .insert("x-service", HeaderValue::from_static("inventory"));
    let seq = state.req_seq.fetch_add(1, Ordering::Relaxed) + 1;
    println!(
        "[req {seq}] {method} {path} -> {} ({} ms, 已运行 {} s)",
        res.status().as_u16(),
        start.elapsed().as_millis(),
        state.started.elapsed().as_secs()
    );
    res
}

async fn shutdown_signal() {
    tokio::signal::ctrl_c().await.expect("注册 Ctrl+C 失败");
    println!("收到 Ctrl+C，停止接受新连接，等待进行中的请求");
}

#[tokio::main]
async fn main() {
    let state = AppState::new();

    let app = Router::new()
        .route("/health", get(health))
        .route("/items", get(list_items).post(create_item))
        .route("/items/{id}", get(get_item).delete(delete_item))
        .layer(middleware::from_fn_with_state(state.clone(), log_request))
        .with_state(state.clone());

    let addr = "127.0.0.1:3000";
    let listener = tokio::net::TcpListener::bind(addr).await.expect("绑定 3000 失败");
    println!("listening on http://{addr}，Ctrl+C 触发优雅关闭");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .expect("server error");

    println!("连接已排空");
}
```

## 四、三个常见误区

### 误区一：用 std 的锁或大粒度锁做异步共享状态

现象：`std::sync::Mutex` 报 future is not Send；换成 `tokio::sync::Mutex` 后编译通过，但压测 QPS 腰斩、P99 随并发线性上升。
为什么错：第一种是类型系统在救命——guard 跨 await 会让 future 不是 Send，不能交给 spawn 或多线程 runtime。第二种更隐蔽：锁本身合法，但临界区包住了 await，等于把并发请求排成一队。
正确做法：临界区只做内存读写，拿数据、放锁、再 await；读多写少用 RwLock；真的需要「读-改-写」原子性时，考虑用数据库的原子更新或单条 SQL，而不是在应用层锁全表。

### 误区二：提取器顺序随便写，反正都是参数

现象：`Json(body)` 放在 `State(state)` 前面，报 `Json<CreateItem>: FromRequestParts is not satisfied`；或者两个 body 提取器一起写，报 trait bound 不满足。
为什么错：body 是一个只能顺序读一次的流。Json 提取器实现了 FromRequest（消费整个 body），所以它必须是最后一个参数；前面的参数只能用 FromRequestParts，从请求头、URI、扩展里取数据。
正确做法：State、Path、Query、HeaderMap 放前面，Json、Form、String、Bytes 放最后；需要同时读原始 body 和反序列化时，先取 `Bytes` 再自己 `serde_json::from_slice`。

### 误区三：以为优雅关闭会收拾后台任务和连接池

现象：日志打印了关闭完成，进程退出，但后台的批量任务写到一半，或者连接池里的连接没有正常关闭，数据库侧看到一堆 idle in transaction。
为什么错：`with_graceful_shutdown` 的语义只有「停止接受新连接 + 等已建立的连接处理完当前请求」。它不知道你 spawn 了哪些任务，也不知道连接池要不要 close。
正确做法：用 `CancellationToken` 或 watch channel 通知后台任务退出并 await 它们的 JoinHandle；serve 返回后 `pool.close().await`；整个收尾过程再包一层 timeout，避免个别卡住的连接拖死发布。

## 五、边界与代价

axum 很薄：没有 ORM、没有认证、没有限流、没有配置加载，这些都要自己选型拼起来。好处是每一层都看得见；代价是「能不能上线」取决于你补了多少层，而不是换个框架就自动有。

进程内状态只适合单实例、演示和纯缓存。多副本之后，A 写入的 HashMap B 看不到，负载均衡一转发就是「刚创建的商品查不到」。要水平扩展，状态必须外置到数据库或 Redis，AppState 里只留连接池与配置。

连接池要算总量：每副本 `max_connections(10)` 乘以副本数必须小于数据库的 max_connections 并留出运维余量。事务要短，别在事务里发 HTTP 或做重试，否则连接被长时间占住，池一满所有请求都在等连接，表现为「数据库没负载但接口全超时」。

body limit 有两层：axum 的 `DefaultBodyLimit` 和网关的限制。只在代码里放大，网关仍然 413；只放大网关，Json 提取器仍然拒绝。两处都要改，并且想清楚为什么要收这么大的请求——多数情况下让客户端分片上传更划算。

上下文的传递也值得单独写一段：handler 里想要 request id，不要用全局变量，让中间件往 `Extensions` 里 insert，再用 `Extension<String>` 提取；代价是 downcast，取错类型在运行时报 500 而不是编译错误。要求编译期安全就自定义提取器：实现 FromRequestParts，从 header 里解析并校验，失败直接返回 401。

优雅关闭的预算要小于编排系统的宽限期（K8s 默认 30 秒 terminationGracePeriodSeconds）。排空时间设得比它还长，SIGKILL 照样会切断请求；不设上限，一个卡住的连接就能让发布卡住。反例：三个人用的内部工具，硬上 axum 加 sqlx 加 Redis 加 JWT 加五层中间件，出问题时没人说得清请求经过哪几层，标准库 hyper 直接写反而更好维护。

## 六、动手任务

先 `cargo run` 起服务，另开终端按顺序验证并记录实际响应：

1. 连续 POST 两次 `/items`，第二次把 qty 设为 0，期望 400 且响应体是 `{"ok":false,"error":"qty must be greater than 0"}`；GET `/items/99` 期望 404 与 item 99 not found；GET `/items` 确认按 id 升序、响应头里有 x-service。
2. 去掉 `Content-Type: application/json` 再 POST，期望 415；把 body 换成 3MB 的合法 JSON，期望 413。然后加一行 `.layer(DefaultBodyLimit::max(4 * 1024 * 1024))`，重启后同样的请求应该变成 201。
3. 按 Ctrl+C，在 100ms 内用 `xargs -P 20` 连发 20 个 GET。期望日志顺序是：先出现「收到 Ctrl+C，停止接受新连接」，20 个请求仍然全部返回 200，最后才打印「连接已排空」。若请求被 reset 或最后一行先出现，说明你没有等 serve 返回就退出了。

第 3 步是这个任务的重点：它把「优雅关闭」从文档里的名词变成一条可以观察的日志顺序。

## 七、一句话总结

- 提取器分两类：借用请求的可以多个，消费 body 的必须最后且唯一。
- 共享状态用 Arc 包字段、用 tokio 的锁，临界区里不要 await。
- 错误处理收在一个 IntoResponse 实现里，handler 只写 ?，不要泄露内部信息。
- 中间件从后往前套，日志放最外层才能看到 404 与 405。
- 优雅关闭只等 HTTP 连接，后台任务与连接池要自己收尾。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 NoteLab 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/rust)
- 🧭 章节导航：[← 上一篇：08 · 异步 Rust 与 Tokio：状态机、唤醒与取消](/blog/posts/rust-roadmap-08-async-rust-and-tokio/) ｜ [路线目录](/blog/rust-roadmap/) ｜ [下一篇：10 · unsafe 与 FFI 边界 →](/blog/posts/rust-roadmap-10-unsafe-and-ffi/)
