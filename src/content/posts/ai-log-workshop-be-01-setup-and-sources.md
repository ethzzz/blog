---
title: '后端 01 · Spring Boot 骨架、Docker 打包与本地/Loki 日志源'
published: 2026-12-01T09:05:00+08:00
updated: 2026-12-15T20:55:00+08:00
description: '搭起 Java 17 + Spring Boot 排障服务，实现 demo、本地 JSONL 与 Loki 三种只读日志源，并用 Docker 多阶段构建与 Nginx 完成演练和私有实例部署。'
tags: [后端, Docker, Java, Loki, Nginx, 日志]
category: AI日志排障实战
draft: false
---

> [!NOTE]
> [项目总览](/blog/posts/ai-log-workshop-00-overview/) · [下一篇：后端 02 查询与追查](/blog/posts/ai-log-workshop-be-02-query-and-trace/) · [对应前端 01](/blog/posts/ai-log-workshop-fe-01-app-and-auth/) · [项目合集](/blog/ai-log-workshop/)

后端第一篇把「服务怎么跑起来、日志从哪安全地读进来、线上如何与前端打成单镜像部署」一次讲透。公开演练和私有排障共用同一个容器镜像，只通过环境变量切换日志源与访问门禁。

### 后端文件地图

| 文件 | 职责 |
| --- | --- |
| `service/src/main/java/.../WorkbenchApplication.java` | Spring Boot 启动入口与配置装配 |
| `service/src/main/java/.../LogSource.java` | 统一日志读取抽象：`demo` 内置日志、`local` JSONL 目录、`loki` HTTP 适配器与脱敏 |
| `service/src/main/java/.../LogTypes.java` | `Query`、`Entry`、`Metadata` 等不可变数据结构定义 |
| `Dockerfile`、`compose.yaml`、`compose.local.yaml` | 多阶段镜像打包、回环端口绑定与本地只读日志目录挂载 |
| `dev.env.example`、`ops/nginx-workbench.conf` | 私有环境配置模板与子路径反向代理配置 |

## 1. 先用 Docker 跑通演练镜像

解压源码包后，在包含 `compose.yaml` 的目录启动容器：

```bash
tar -xzf ai-log-workshop.tar.gz
cd ai-log-workshop
docker compose up -d --build --wait
docker compose ps
```

`Dockerfile` 采用三段式构建：先在 Node 阶段构建 `ui/` 的 Vite 静态产物，再把产物复制到 Spring Boot 的 `static` 资源目录编译出可执行 JAR，最后运行镜像只保留 JRE 与 JAR，以非 root 用户（UID `10001`）启动并绑定在回环地址。 [Docker 多阶段构建](https://docs.docker.com/build/building/multi-stage/)

用接口验证服务端就绪，不需要先打开浏览器：

```bash
docker compose logs workbench
curl -fsS http://127.0.0.1:8794/api/health
curl -fsS http://127.0.0.1:8794/api/metadata
```

`GET /api/health` 返回 `status: "ok"` 表示 Web 容器已启动；`GET /api/metadata` 返回当前环境名、模式（`demo`）和授权服务列表，供前端首屏初始化。

## 2. 接入本地开发 JSONL 日志源

本地研发排障时，可以让工作台只读挂载宿主机上的日志目录。先准备一条结构化 JSONL 日志（时间戳改为当前时间，确保落在查询窗口内）：

```json
{"timestamp":"2026-12-01T02:17:42Z","service":"orders","level":"ERROR","code":"INVENTORY_TIMEOUT","traceId":"dev-order-a","requestId":"req-dev-01","message":"inventory reserve timed out after 3000ms"}
```

将 `dev.env.example` 复制为 `.env`，切到 `local` 模式并设置独立访问密钥（至少 24 个字符，Windows 目录可用 `E:/logs/workbench` 写法，且容器 UID `10001` 需具备读权限）：

```dotenv
LOG_SOURCE=local
LOG_ENVIRONMENT=development
LOG_SERVICES=orders
LOG_HOST_DIRECTORY=/absolute/path/to/dev-logs
WORKBENCH_TOKEN=请填入至少24位随机访问密钥
```

叠加本地挂载编排启动服务：

```bash
docker compose -f compose.yaml -f compose.local.yaml up -d --build --wait
```

`LogSource.java` 读取本地目录时执行四条安全边界：
1. **只读顶层 `.jsonl` 文件**，不递归遍历子目录。
2. **跳过符号链接与超大文件**，避免把容器外文件或巨型日志一次性读爆内存。
3. **忽略格式异常的单行**，并在查询结果里把 `partial` 标为 `true`，明确告诉调用方本次读取存在跳过或截断。
4. **先脱敏再投影**，所有进入报告与模型的日志都会经过 `LogSource.redact` 处理。

## 3. 接入线上 Loki 日志源

生产环境只需保持镜像不变，把 `.env` 切换为 `loki` 模式并对齐现有标签名：

```dotenv
LOG_SOURCE=loki
LOG_ENVIRONMENT=production
LOG_SERVICES=gateway,orders,inventory
LOKI_URL=https://logs.example.com
LOKI_ENV_LABEL=environment
LOKI_SERVICE_LABEL=service_name
WORKBENCH_TOKEN=请填入至少24位随机访问密钥
```

按日志平台鉴权要求补充 `LOKI_TOKEN` 与 `LOKI_TENANT`，部署方只为工作台分配受限只读权限。适配器请求 `/loki/api/v1/query_range` 时遵循两条原则：
- **硬边界写进查询选择器**：固定拼接配置好的环境标签与允许的服务范围，用户无论输入什么自然语言都无法越权读出其他环境或未授权服务；二次追查时再按 JSON 字段附加 `traceId` 或 `requestId`。
- **统一 Java 侧过滤语义**：Loki 返回有限候选日志后，仍交给与 JSONL 相同的 Java 谓词过滤与去重，保证本地日志与线上 Loki 的字段匹配口径完全一致。候选达到上限时同样标记 `partial: true`，提示排查人缩小分钟窗口。 [Loki HTTP API](https://grafana.com/docs/loki/latest/reference/loki-http-api/) · [Loki 查询优化](https://grafana.com/docs/loki/latest/query/bp-query/)

## 4. 公网演练部署与子路径反代

演练服务绑定在服务器 `127.0.0.1`，由宿主机 Nginx 通过 `ops/nginx-workbench.conf` 挂载到 HTTPS 站点的 `/ai-log-workbench/` 子路径。配置中 `proxy_pass` 尾部的斜杠会自动剥离 `/ai-log-workbench/` 前缀，容器内看到的依然是干净的 `/api/health` 与静态文件根路径。

```bash
nginx -t
systemctl reload nginx
curl -fsS https://haolo.cloud/ai-log-workbench/api/health
```

## 验收

- [ ] `docker compose up -d --build --wait` 启动成功，`/api/health` 返回 200，`docker compose ps` 为 healthy。
- [ ] `local` 模式下未带 `Authorization: Bearer` 访问 `/api/metadata` 返回 401，带上密钥后可按 `req-dev-01` 查到刚写入的本地日志。
- [ ] `loki` 模式下尝试查询未在 `LOG_SERVICES` 中登记的服务会被服务端拒绝。
- [ ] Nginx 子路径反代后，`/ai-log-workbench/api/health` 与静态资源均从同一子路径返回 200。

[下一篇 · 后端 02：自然语言转查询、两轮自动追查与证据校验](/blog/posts/ai-log-workshop-be-02-query-and-trace/)
