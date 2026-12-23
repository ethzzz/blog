# Prism BI · AI 智能数据分析平台

[21 篇实战](https://haolo.cloud/blog/ai-bi/) · [在线演练](https://haolo.cloud/ai-bi/)

## 启动

解压后进入本目录，使用带 BuildKit 的 Docker Compose v2。首次构建需联网。只对宿主机回环地址发布应用端口。

```bash
docker compose up -d --build --wait
docker compose ps
```

访问 [工作区](http://127.0.0.1:8797/)，点「地区销售与城市下滑」，再输入“只看华东，改成近7天”，打开 SQL 核对日期和筛选项。切到另一家店可对比两套数据。公开与默认实例使用本地规则，支持内置词典范围内的单指标、单维度、近 1 至 90 天分析，每个筛选维度最多一个值。遇到复杂表达先核对分析计划。示例只接受虚构问题。

## 数据与验证

- `data/mall.csv` 为星河旗舰店 MySQL 数据，24,010 笔。`data/outlet.csv` 为云集专营店 PostgreSQL 数据，13,940 笔。每行一笔已支付订单，退款只模拟全额退款。金额以分保存，支付日从 2026-06-26 到 2026-12-22。“近 30 天”以最新样本日为锚点。
- CSV 已打包。用 Node 24 运行 `node data/generate.mjs` 可以按相同种子重建。首次初始化空数据卷时才自动导入，已有卷不会因修改 CSV 被覆盖。需要干净副本时换项目名和端口，例如 `BI_PORT=18798 docker compose -p prism-review up -d --build --wait`（Bash）。
- `node smoke.mjs` 读取原订单并断言两个库的五项指标、查询隔离、SSE、城市贡献和回查。需要 Node 24。也支持 `node smoke.mjs https://haolo.cloud/ai-bi/` 验证公开演练。
- `docker compose logs --tail 80 app` 查看启动情况。`docker compose down` 停止项目并保留命名卷。

## 私有模型

将 `dev.env.example` 复制为 `.env`。第一次初始化之前生成各不相同的数据库密码，后续变更需同步已有数据库角色。把 MODEL_BASE_URL 设为兼容 Chat Completions 的网关地址，结尾包含 /v1，同时设置 MODEL_NAME、MODEL_API_KEY 及至少 24 字符的独立随机 ASCII 密钥 BI_ACCESS_KEY。执行 `docker compose up -d --wait`。浏览器只输入 BI_ACCESS_KEY，模型令牌留在后端。网关收到用户问题、指标说明、可选筛选值和前一份计划。模型输出受限 JSON，应用生成参数化 SQL。默认不会调用付费接口。

验证 Spring AI 协议可使用独立的本地模拟服务，以下命令使用 Bash，示例凭据仅用于本机。

```bash
BI_PORT=18797 docker compose -p prism-check -f compose.yaml -f tests/mock.yaml up -d --build --wait
BI_ACCESS_KEY=local-contract-key-for-test MOCK_TEST=yes node smoke.mjs http://127.0.0.1:18797/
BI_PORT=18797 docker compose -p prism-check -f compose.yaml -f tests/mock.yaml down
```

## 开发

Java 源码在 `service/src/main/java/cloud/haolo/bi`。Prism 负责启动，Catalog 管理只读数据源和词典，Plan 与 Planner 处理意图和模型，Analysis 编译查询与计算指标，Api 和 Reports 负责事件流、审计和日报。使用 JDK 21 在 service 下执行 `mvn test`。重建服务使用 `docker compose up -d --build --wait app`。

前端位于 `ui/src`。api.ts 定义契约和事件流，main.tsx 组织页面，Chart.tsx 与 Result.tsx 负责可视化和核对数据。启动 Compose 后在 ui 目录使用 Node 24 执行 `npm ci` 和 `npm run dev`，开发代理默认指向 8797。

## 运行边界

两个业务库分别使用只读 analyst，PostgreSQL 另有 prism 维护元数据。Redis 缓存聚合结果 5 分钟。固定样本的日期和枚举在启动时读取。每天北京时间 08:00 及服务启动时重新生成样本最新日的日报，清理超过七天的问数审计。历史页回放保存的计划，最多显示 40 条。看板快照存于当前浏览器本地，最多 12 张。Excel 导出可见分组，PDF 使用浏览器打印。

公开演练按浏览器工作区 UUID 区分历史，两个模拟店铺均可查看。私有访问密钥提供共享入口限制，未包含企业用户体系或组织行级权限。请在受控环境部署私有版本。接入真实业务前须补齐用户鉴权、行级授权、脱敏、查询配额和审计策略。`ops/nginx.conf` 用于已有 HTTPS server 内的 /ai-bi/ 代理。
