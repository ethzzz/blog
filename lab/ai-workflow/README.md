# Flowdesk · AI 工作流自动化平台

[实战文章与接口契约](https://haolo.cloud/blog/ai-workflow/) · [在线演练](https://haolo.cloud/ai-workflow/)

前端使用 React、TypeScript、React Flow 和 Vite。后端为 Java 17、Spring Boot、MySQL、Redis 和原生 WebSocket。演练数据按浏览器工作区隔离。内置分类规则和只读 SLA 查询让两个示例都可离线执行，初次构建需联网下载依赖。

## 一键启动

在本目录运行以下命令，需要 Docker Engine 和 Compose v2，开启 BuildKit。

```bash
docker compose up -d --build --wait
```

打开 [本机工作台](http://127.0.0.1:8796/)。默认问题走紧急路径，点击「常规示例」再运行可观察分支变化。切到「并行生成服务摘要」体验 HTTP 查询、逐行循环与汇合。点击节点库或拖拽放置，拉底部出口到下个节点的顶部入口。选中下游节点后可在输入连接旁断开连线。每个有效版本有独立编号，运行时也会自动保存改过的图。进入「历史」载入版本或回看执行详情。

```bash
docker compose ps
docker compose logs --tail 80 app
node smoke.mjs
docker compose down
```

冒烟脚本使用 Node.js 24，在默认演练实例上运行。它创建单独的临时工作区。MySQL 命名卷在常规停止后保留。记录定时清理，保留约 7 天，仍被近期执行引用的版本会延后清理。浏览器自动保存工作区 ID、当前草稿及输入，公共演练请用虚构材料。结束节点返回文本，演练中的转交标签仅表示路由结果。

## 源码导航

- `service/src/main/java/cloud/haolo/flow/Workflow.java` 定义图契约和分层校验。
- `Engine.java` 执行同层并发、条件传播、变量渲染和失败续跑。
- `Connectors.java` 接入模型网关和固定地址的只读查询。
- `FlowController.java`、`Repository.java`、`Events.java` 处理 API、Redis 限流、MySQL 快照和进度通知。
- `ui/src/types.ts` 定义流程示例及序列化。`Canvas.tsx` 渲染节点、端口和拖放。`main.tsx` 组织工作台与历史面板。`api.ts` 实现 HTTP 和 WebSocket 客户端。

## 私有实例

启动前复制 `dev.env.example` 为 `.env`。首次创建数据卷前设置 `FLOW_DB_PASSWORD`。如修改已初始化的数据库密码，先同步数据库内用户凭据。`FLOW_PORT` 默认 8796。生产日志、真实客户材料与模型访问应放在受控网络内，工作区 ID 是浏览器端的访问凭据，私有实例的共享密钥用于限制入口。

配置模型时同时填写 `MODEL_BASE_URL`（含 `/v1`）、`MODEL_NAME`、`MODEL_API_KEY`，以及至少 24 字符的独立 ASCII `FLOW_ACCESS_KEY`。向模型发送展开后的提示词。模型返回内容取 `choices[0].message.content`。可选 `LOOKUP_URL` 为固定只读 GET 地址，自动附加编码后的 `?q=`，接入时也需要访问密钥。地址须从容器内可达。保留默认地址可使用内置 SLA 接口。修改后运行 `docker compose up -d --wait`。私有模型或外部接口会接收节点参数。

## 分端开发

联调私有连接器可在源码根目录使用隔离的本地测试栈，内置凭据只用于模拟，无需外部模型。以下命令适用于 Bash，使用 Node.js 24 运行脚本。

```bash
FLOW_PORT=18796 docker compose -p flowdesk-check -f compose.yaml -f tests/mock.yaml up -d --build --wait
node tests/private.mjs
FLOW_PORT=18796 docker compose -p flowdesk-check -f compose.yaml -f tests/mock.yaml down
```

一键启动后，在 `ui` 目录执行 `npm ci`。

前端可以将 `ui/vite.config.ts` 的代理目标指向 `http://127.0.0.1:8796`，执行 `npm run dev`。独立开发后端时使用 JDK 17、Maven 和可访问的 MySQL 8.4 及 Redis 7。创建名为 flowdesk 的空库后，设置 `SPRING_DATASOURCE_URL`、`SPRING_DATASOURCE_USERNAME`、`SPRING_DATASOURCE_PASSWORD`、`SPRING_DATA_REDIS_HOST`，在 `service` 下执行 `mvn spring-boot:run`，Vite 默认代理 8080。Compose 内数据库和 Redis 仅对项目网络可见。

## 部署和运行边界

单实例调度器最多接受 9 个在途运行、3 个并行流程和 6 个节点工作线程。每个图最多 30 节点与 60 条边，循环上限 20 个非空行。语言模型调用失败会在节点中显式显示。HTTP 查询遇到 IO 异常自动重试一次。失败或重启中断后，在历史记录上用原版本、原输入发起新的续跑。只复用已经落盘的成功和跳过步骤。

`ops/nginx.conf` 用于现有 HTTPS 站点的 server 块，保留子路径尾斜线并启用 WebSocket 升级。`node smoke.mjs https://haolo.cloud/ai-workflow/` 可复验公开演练实例。
