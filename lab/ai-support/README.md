# 栖集 Qiji Care · 05 AI 电商智能客服

[25 篇教程](https://haolo.cloud/blog/ai-support/) · [演示](https://haolo.cloud/ai-support/)

## 启动

安装支持 BuildKit 和 --wait 的 Docker Compose v2，进入解压后的 ai-support 目录，执行

```sh
docker compose up -d --build --wait
```

首次构建需联网拉取镜像、npm 和 Maven 依赖。默认只监听本机 8798，端口冲突可在本目录 .env 设置 CARE_PORT。无需单独安装 Java 或 Node。运行 docker compose ps 查看健康状态，docker compose logs --tail 80 app 查看服务日志，docker compose down 停止并保留命名卷。

用同一浏览器、同一域名分别打开三个标签。角色切换也可在顶部完成。

1. [消费者](http://127.0.0.1:8798/#buyer) 选林夏的耳机订单 QJ23454，提问「我的订单到哪里了」「电子发票怎么开」，再转人工。
2. [客服](http://127.0.0.1:8798/#agent) 搜索 QJ23454，接管会话，生成建议后修改发送，保存内部备注。切回消费者检查可见内容，点击申请退款并填写原因、确认。
3. [管理](http://127.0.0.1:8798/#admin) 在售后审核里核对 ¥829.23 后通过，等待模拟到账，回消费者端打分。另选 QJ23906 测试发货，尝试编辑商品、发票知识和售后期限。拒绝申请必须写明原因，可在期限内重新申请。
4. 开新的浏览器配置文件可获得另一套演练数据。工作区 UUID 存在 localStorage 的 qiji.space，勿混用 localhost 和 127.0.0.1。约 7 天未修改的工作区和知识分别清理，未结算任务保留。

## 源码与数据

- ui/src 使用 React 19、TypeScript、Vite、Ant Design、Tailwind、Zustand 与 TanStack Query。main.tsx 管入口，api.ts 管请求与 WS，Chat.tsx 管买家及坐席，Admin.tsx 管运营配置。
- service/src/main/java/cloud/haolo/care 使用 Java 21、Spring Boot、Spring AI。Api 接收命令，Desk 实施状态约束，Store 写入 MySQL，Events 发失效通知，Assistant 和 Knowledge 生成答复，Refunds 转发及消费 RabbitMQ 任务。Redis 按工作区限制写请求。
- data/sample.csv 取自 04 的虚构订单。以 2026-12-22 为固定业务日，6 位模拟买家各有 4 笔订单，6 种商品，金额单位为分。运行 node data/generate.mjs 可重新生成 data/seed.json。重建后使用新工作区查看。PostgreSQL 首次初始化执行 data/kb.sql。
- Dockerfile 在镜像内先构建前端，将静态资源和种子装入 Spring Boot JAR。前端单独开发可在 ui 下 npm ci 再 npm run dev，API 代理见 vite.config.ts。部署子目录参考 ops/nginx.conf。
- GET api/health、api/desk、api/articles，POST api/chat（SSE 进度）、api/suggest、api/action。除健康接口外，HTTP 请求带 X-Workspace（UUID）、X-Role、X-Buyer，私有模式加 X-Access-Key。WebSocket api/events 首帧为 UUID，仅推送 refresh。

## 接入模型

默认使用确定性规则和 pgvector 字符特征检索，无需 API Key。私有环境在首次启动前复制 dev.env.example 为 .env。填写支持工具调用的 OpenAI 兼容 MODEL_BASE_URL（HTTPS 且以 /v1 结尾）、MODEL_NAME、MODEL_API_KEY，以及互异的 BUYER_KEY、AGENT_KEY、ADMIN_KEY（每个用至少 24 位随机 ASCII 字符）。设置任一角色键也会开启私有模式。重建应用容器后各端输入对应口令，买家固定为 B01。服务设置可暂停模型调用。模型会收到商品、检索文本、最近对话和工具查询结果，勿提交真实隐私信息。

公开模式允许体验者切换角色，仅适用于模拟订单。私有模式角色口令也仅用于受控演示。上线真实商城前需要独立登录、店铺和人员授权、审计、流量控制、支付渠道签名与对账。这里只模拟全额退款。单实例内存维护 WS，会话按工作区存 JSON，每单最多保留 80 条消息。数据库初始密码可在首次启动前用 MYSQL_PASS、PG_PASS、KB_PASS、MQ_PASS 单独配置，已有卷不会随环境变量修改自动重设密码。

## 验证

Docker 构建运行 JUnit。以下为 Node 24 脚本，在默认模式创建独立工作区，覆盖 SSE、WS、权限、审批竞争、退款、发货和知识编辑。

```sh
node smoke.mjs http://127.0.0.1:8798/
```

可在未设置私有 .env 的目录用独立测试栈验证 Spring AI 的两次请求与工具结果，使用本地模拟网关。先按上文构建镜像。以下为 Bash 命令。

```sh
export CARE_PORT=18798
docker compose -p qiji-check -f compose.yaml -f tests/mock.yaml up -d --no-build --wait
CARE_MOCK=yes node smoke.mjs http://127.0.0.1:18798/
docker compose -p qiji-check -f compose.yaml -f tests/mock.yaml down
```
