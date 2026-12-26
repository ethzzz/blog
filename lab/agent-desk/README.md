# AgentDesk · Spring Boot 3 + React 19 自主 Agent 参考工程

对应博客系列：[AgentDesk 自主 Agent 工作台](https://haolo.cloud/blog/agent-desk/)。

## 一键 Docker 启动（推荐）

默认无需任何外部模型 API Key 即可跑通完整流式事件、Artifact 分页、HITL 审批挂起与驳回重提、长期记忆 UPSERT、Trace 调试与 Trajectory Eval：

```bash
docker compose up -d --build --wait
node smoke.mjs
```

打开浏览器访问：`http://127.0.0.1:8797/`

## 接入真实模型网关（可选）

复制 `dev.env.example` 为 `.env`，填入你的模型网关地址与项目密钥（所有请求均自动透传 `X-Agent-Run-Id`、`X-Agent-Step`、`X-Agent-Name`）：

```env
MODEL_BASE_URL=http://host.docker.internal:3000/v1
MODEL_API_KEY=proj_xxx
MODEL_NAME=chat-default
```

## 本机零 Docker 单元测试（H2 MySQL 兼容模式）

```bash
cd service && mvn test
cd ../ui && npm ci && npm run build
```
