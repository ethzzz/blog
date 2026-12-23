---
title: "部署 01 · 用 Docker Compose 一条命令启动五个服务"
published: 2026-12-23T21:23:00+08:00
description: "从源码包完成 React 构建、Java 测试、数据库初始化与健康检查，保留独立数据卷。"
tags: [项目实战, AI全栈, Docker, Nginx]
category: AI电商智能客服实战
draft: false
---

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

从目录下载 ai-support.tar.gz，解压后先检查是否存在 ui、service、data、tests、ops 和 compose.yaml。使用带 BuildKit 的 Docker Compose v2。首次需要从镜像仓库、npm 和 Maven 仓库下载依赖。

## 运行完整系统

```bash
tar -xzf ai-support.tar.gz
cd ai-support
docker compose up -d --build --wait
docker compose ps
curl http://127.0.0.1:8798/api/health
```

浏览器打开 `http://127.0.0.1:8798/#buyer`。默认不需要模型密钥。mysql、pg、rabbit、redis、app 五个服务应全部健康。仅应用端口绑定宿主机回环地址。若端口已占用，在 .env 写入 `CARE_PORT=18898` 再运行启动命令，访问地址也要跟着修改。

## 读懂多阶段构建

```dockerfile
FROM node:24-bookworm-slim AS ui
WORKDIR /build
COPY ui/package*.json ./
RUN npm ci --no-audit --no-fund
COPY ui/ ./
RUN npm run build

FROM maven:3.9-eclipse-temurin-21 AS server
WORKDIR /build
COPY service/ ./
COPY data/seed.json ./src/main/resources/seed.json
COPY --from=ui /build/dist ./src/main/resources/static
RUN --mount=type=cache,target=/root/.m2 mvn -B -ntp package

FROM eclipse-temurin:21-jre-alpine
WORKDIR /app
COPY --from=server /build/target/care.jar ./care.jar
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["java","-jar","/app/care.jar"]
```

第一阶段先拷锁文件，避免只改组件就重新安装依赖。Java 阶段把 dist 放进静态目录，复制 seed.json 并运行 package。第三阶段以非特权用户启动单一 JAR。前后端仍有独立源代码和开发入口，部署时只需对外提供一个源。

## 处理首次启动失败

```yaml
app:
  image: qiji-care:local
  build: .
  depends_on:
    mysql: {condition: service_healthy}
    pg: {condition: service_healthy}
    rabbit: {condition: service_healthy}
    redis: {condition: service_healthy}
```

先用 `docker compose logs --tail 60 mysql pg rabbit redis` 找到未就绪的依赖，再看 app。MySQL 健康检查会实际执行查询，PostgreSQL 要能以应用账号读知识表。单纯等待端口打开可能早于初始化脚本完成。

持久卷 orders、kb、queue 分别保存业务快照、知识和队列数据。部署到独立主机前在 .env 设置四个随机数据库与队列口令，详见 README。旧卷需要单独轮换账号密码。日常停机运行 `docker compose down` 保留数据。想练习一套全新订单，直接换浏览器配置就够了。

---

[上一篇](/blog/posts/ai-support-fe-10-policy/) · [回到三端实战目录](/blog/ai-support/) · [下一篇](/blog/posts/ai-support-ops-02-check/)
