# AI 日志排障工作台

用 React、TypeScript 和 Java 17 / Spring Boot 做自然语言日志查询。工作台显示实际查询条件、跨服务时间线、诊断证据和下一步核查方向。

## Docker 启动

```bash
docker compose up -d --build --wait
```

打开工作台 [http://127.0.0.1:8794/](http://127.0.0.1:8794/)，保留默认问题，点击「开始排查」。预期先查到网关 502，再按 `demo-order-502` 查出订单服务的库存调用超时。点击诊断证据可以定位到日志行。

默认配置使用随应用打包的演练日志和规则分析。演练时钟固定在 2026 年 12 月 1 日 10:30（北京时间），方便重复运行相对时间查询。

```bash
node smoke.mjs
docker compose down
```

冒烟脚本需要 Node.js，验证演练页面、前端资源、查询过程、证据引用和异常响应。Docker 构建本身无需宿主机安装 Node 或 Maven。

## 开发模式

两个终端分别运行以下命令。Java API 在 8080，Vite 在 5173，并将 `/api` 代理到 Java。

```bash
cd service
mvn spring-boot:run
```

```bash
cd ui
npm ci
npm run dev
```

## 查询开发日志

复制 `dev.env.example` 为 `.env`。配置 `LOG_SOURCE=local`、`LOG_ENVIRONMENT`、允许查询的 `LOG_SERVICES`（逗号分隔）、日志目录 `LOG_HOST_DIRECTORY` 和至少 24 字符的 `WORKBENCH_TOKEN`。日志目录只读挂载，容器用户 UID 10001 需要读权限。准备以 `.jsonl` 结尾的文件，每行一个对象：

```json
{"timestamp":"2026-12-01T02:17:42Z","service":"orders","level":"ERROR","code":"INVENTORY_TIMEOUT","traceId":"demo-order-502","requestId":"req-5021","message":"inventory reserve timed out after 3000ms"}
```

实际查询以运行时钟为准。复现时用当前时间写一条测试记录，再在页面按 `requestId` 查找。

```bash
docker compose -f compose.yaml -f compose.local.yaml up -d --build --wait
```

## 接入 Loki 和模型网关

专用实例可以将 `LOG_SOURCE` 设为 `loki`。设置 `LOKI_URL`、`LOG_ENVIRONMENT` 和 `LOG_SERVICES`，按日志平台实际标签设置 `LOKI_ENV_LABEL`、`LOKI_SERVICE_LABEL`。按需配置 Loki 的读凭据 `LOKI_TOKEN` 和租户 `LOKI_TENANT`。默认只绑定宿主机回环地址。

真实模型可在同一实例设置 `MODEL_BASE_URL`、`MODEL_API_KEY`、`MODEL_NAME`。网关基地址包含 `/v1`，模型别名需支持 Chat Completions JSON 对象输出。使用生产日志源或真实模型时，服务启动前会检查访问密钥。工作台脱敏针对演练中约定的结构和常见敏感值，实际使用前需要按日志契约校验脱敏覆盖面和模型数据边界。

## 线上演练

`ops/nginx-workbench.conf` 可以包含在站点的 HTTPS `server` 中。它将 `/ai-log-workbench/` 映射到回环端口 8794。发布前执行 `nginx -t` 并检查 `/ai-log-workbench/api/health`，然后对公网地址运行冒烟脚本。
