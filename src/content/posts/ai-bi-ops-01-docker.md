---
title: '部署 01 · Docker 一键构建与子路径发布'
published: 2026-12-23T18:39:00+08:00
description: '使用 Java 21 和 Node 24 多阶段构建，接入 HTTPS 反向代理并核对事件推送。'
tags: [项目实战, AI全栈, Docker, 数据分析]
category: AI智能数据分析实战
draft: false
---

[智能数据分析实战目录](/blog/ai-bi/) · [在线打开 Prism BI](https://haolo.cloud/ai-bi/) · [下载完整源码和电商 CSV](/blog/ai-bi/source.tar.gz)

本地按前端和后端两个目录开发，交付时把构建完成的前端资源放进 Spring Boot。浏览器只访问一个站点路径，MySQL、PostgreSQL 与 Redis 只在 Compose 网络内提供服务。

## 1. 从源码包开始

在空目录运行下面的 Bash 命令。使用支持 BuildKit 的 Docker 与 Compose v2。首次构建需要能拉取镜像、npm 包和 Maven 依赖。

```bash
curl -fL https://haolo.cloud/blog/ai-bi/source.tar.gz -o ai-bi.tar.gz
tar -xzf ai-bi.tar.gz
cd ai-bi
docker compose up -d --build --wait
docker compose ps
curl -fsS http://127.0.0.1:8797/api/health
```

默认实例使用本机演练配置。部署自己的服务器时应在首次启动前把 dev.env.example 复制成 .env，为 PG_ADMIN_PASS、READER_PASS 和 META_PASS 分别生成独立密码。已有卷不会因修改 .env 自动更新数据库里的用户密码。

## 2. 拆开三个构建阶段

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
COPY --from=ui /build/dist ./src/main/resources/static
RUN --mount=type=cache,target=/root/.m2 mvn -B -ntp package

FROM eclipse-temurin:21-jre-alpine
WORKDIR /app
COPY --from=server /build/target/prism.jar ./prism.jar
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["java","-jar","/app/prism.jar"]
```

Node 24 先安装锁文件中的依赖，再用 TypeScript 和 Vite 生成 dist。Maven 阶段把 dist 复制到 static，执行测试并打包。最终镜像由 Java 21 JRE 与应用包组成，以普通用户运行。数据库样本通过 Compose 挂载，因此移动部署目录时需要一起保留 data。

如果 mysql 或 pg 长时间没有 ready，执行 `docker compose logs --tail 80 mysql pg`。确认 CSV 是 UTF-8、换行符是 LF、挂载路径正确。若只有 app 不健康，检查连接池能否读取最大支付日、字典表能否写入、模型地址和入口密钥是否完整。

## 3. 挂在已有 HTTPS 站点的子目录

先确认本机回环 8797 端口能访问，再把 ops/nginx.conf 的内容放到已有 HTTPS server 内。若修改端口，请同步修改 proxy_pass。

```nginx
location = /ai-bi {
    return 308 /ai-bi/;
}
location ^~ /ai-bi/ {
    client_max_body_size 16k;
    proxy_pass http://127.0.0.1:8797/;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_read_timeout 75s;
    gzip on;
    gzip_types application/javascript text/css application/json;
    add_header Cache-Control "no-store" always;
    add_header X-Content-Type-Options nosniff always;
    add_header X-Frame-Options DENY always;
}
```

第一段重定向补齐末尾斜线，保证相对资源正确解析。第二段反代去掉 /ai-bi/ 前缀，应用收到 /api/ask。关闭 proxy_buffering 后，SSE 消息可以及时转发。gzip 仅列出脚本、样式和 JSON。配置校验通过后再平滑重载，避免破坏同一域名下其他应用。

## 4. 更新与恢复

记录发布前的镜像标识和环境文件，更新前分别备份两个数据库。代码变更后可执行 `docker compose up -d --build --wait app`。普通停止使用 `docker compose down`，保留命名卷。若需要对比两个版本，用独立项目名和端口启动验收副本，确认原始数据校验和浏览器操作都通过，再切入口。

---

[前端 08 · 导出 Excel、打印 PDF 和适配手机](/blog/posts/ai-bi-fe-08-export/) · [验收 02 · 用原始订单回归问数结果](/blog/posts/ai-bi-ops-02-check/)
