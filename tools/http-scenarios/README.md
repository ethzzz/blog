# 多用户 HTTP 场景测试

在一台电脑上运行多个独立会话，用 JSON 写清谁发请求、依赖哪些数据、结果如何判定。工具可用于不同语言和框架实现的 HTTP API。

## 先跑一次

需要 Node.js 22 或以上。预约演示会自动启动本机 HTTP 服务，测试结束后自动关闭，无需准备账号或 Docker。

```powershell
npm run lab:scenario -- --demo
```

Ada 和 Ben 各自登录，验证身份隔离和预约归属，再同时争抢最后一个名额。报告中应有一个 201、一个 409，剩余名额为 0。

## 接入自己的项目

1. 启动本地或授权的测试服务，为需要测试的角色准备独立账号。可以用项目的种子数据，也可以在用户的 `setup` 中配置注册和登录。
2. 复制 [预约示例](../../lab/http-scenarios/demo.json) 或 [工单示例](../../lab/http-scenarios/workorder.json)，填写地址、认证方式和功能步骤。凭据用环境变量注入。
3. 传入配置文件。命令可从其他项目的目录调用，使用工具与配置各自的路径。

```powershell
node "C:/path/to/http-scenarios/cli.mjs" "./scenario.json" --report "./scenario-report.json"
```

在当前仓库启动 Java 工单服务并启用演示账号后，可以直接试 JWT 场景。

```powershell
$env:WORKORDER_PASSWORD = 's3cret-pass'
npm run lab:scenario -- lab/http-scenarios/workorder.json --report .astro/workorder-report.json
```

`--base http://127.0.0.1:9000` 可为同一套配置临时切换测试地址。配置中的地址只填写协议、主机和端口，接口前缀写在每个请求的 `path` 里。

## 配置写法

| 位置 | 配置内容 |
| --- | --- |
| 根对象 | `name`、`baseUrl`、`steps`。可选 `users` 和每请求超时 `timeoutMs`，默认 8000 毫秒。 |
| `users.<标识>` | `setup` 是该用户依次执行的准备请求。各用户并行初始化，独立接收与发送 Cookie。`headers` 为准备完成后的默认请求头。 |
| 普通步骤 | `name`、`request`、`expect`，可选 `user` 和 `save`。省略用户就用一次全新的匿名会话。 |
| `request` | `path` 如 `/api/orders/{{orderId}}`，`method` 默认 GET。`body` 发送 JSON，`text` 发送字符串，可配置 `headers`。 |
| `expect` | 可组合 `status`、`json`、`exists`、`absent`、`headers`、`textIncludes`。`anyOf` 允许多个有效结果。 |
| `save` | `{"orderId":"/data/id"}` 从响应 JSON 取值，`{"token":{"header":"X-Token"}}` 从响应头取值。用户准备步骤将值保存到自己的 `{{user.token}}`，普通步骤保存到共享的 `{{orderId}}`。 |
| 并发步骤 | `parallel` 放多个请求，同时发出。`expectCounts` 可断言符合某条件的响应数。可用 `{"count":1,"expect":{"status":201}}` 验证只成功一次。需要给每个并发请求写断言，或给整组写计数断言。 |

`json` 按 JSON Pointer 精确对比类型和值，例如 `{"/data/status":"DONE","/data/version":3}`。`/data/items/0/id` 查数组首项，`""` 表示整份 JSON。`exists` 和 `absent` 接收 Pointer 数组。并发请求共用当时的变量值，保存变量使用前后的顺序步骤。

Bearer 认证可以在登录准备步骤里把 `/data/accessToken` 存为 `token`，再配置该用户的 `Authorization` 值为 `Bearer {{user.token}}`。测试凭据用 `{{env.变量名}}`，比如 `{{env.ALICE_PASSWORD}}`。`{{runId}}` 每次运行都不同，适合生成可反复创建的测试数据。URL 路径及查询字符串里的变量会编码，整个 JSON 值都引用变量时保留数字、布尔值等原有类型。

工具固定向配置的源发请求，3xx 可以断言响应和 `Location`，后续跳转用下一步显式描述。Cookie 按用户、主机、路径和有效期管理，Secure Cookie 使用 HTTPS。HTTP 并发能核对外部结果，需要精确复现某条数据库竞争路径时，可在被测服务的集成测试里加同步屏障。

测试会真实调用接口并可能写入数据，账号和数据请放在专用测试环境。步骤失败后停止执行其依赖步骤。`--report` 记录步骤、角色、状态、耗时和断言结果，避免把凭据写入步骤名称。命令退出码为 0 表示通过，1 表示场景失败，2 表示配置或运行环境错误，可直接接入 CI。

## 验证工具自身

```powershell
node --test tools/http-scenarios/runner.test.mjs
```
