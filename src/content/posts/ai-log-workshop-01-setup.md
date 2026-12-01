---
title: '01 · Docker 启动与开发日志接入'
published: 2026-12-01T09:05:00+08:00
description: '用 Docker 启动 React 与 Spring Boot 工作台，再把开发日志目录作为只读数据源接入。'
tags: [Docker, Java, React, 日志]
category: AI日志排障实战
draft: false
---

[项目总览](/blog/posts/ai-log-workshop-00-overview/) · [下载源码](/blog/ai-log-workshop/source.tar.gz)

## 先跑通演练

把源码包解压，在含 `compose.yaml` 的目录执行：

```bash
tar -xzf ai-log-workshop.tar.gz
cd ai-log-workshop
docker compose up -d --build --wait
docker compose ps
```

打开 [本地工作台](http://127.0.0.1:8794/)，点「开始排查」。浏览器与 API 使用同一个端口。Dockerfile 先用 Node 构建 Vite 产物，再把产物放进 Spring Boot 的 `static` 资源目录，最后只把可执行 JAR 放入运行镜像。服务以非 root 用户运行，端口绑定到回环地址。 [Docker 多阶段构建](https://docs.docker.com/build/building/multi-stage/)

用 `docker compose logs workbench` 查看 Java 启动日志。`GET /api/health` 返回 `{"status":"ok"}` 时，表示 Web 服务已经启动。私有日志源的连通性还要执行一次实际查询。

## 写一条能被追查的开发日志

在专用目录建 `app.jsonl`。每行是一个 JSON 对象，时间改成当前时间，查询窗口才能命中：

```json
{"timestamp":"2026-12-01T02:17:42Z","service":"orders","level":"ERROR","code":"INVENTORY_TIMEOUT","traceId":"dev-order-a","requestId":"req-dev-01","message":"inventory reserve timed out after 3000ms"}
```

将 `dev.env.example` 复制成 `.env`，填写已存在的绝对目录和独立访问密钥：

```dotenv
LOG_SOURCE=local
LOG_ENVIRONMENT=development
LOG_SERVICES=orders
LOG_HOST_DIRECTORY=/absolute/path/to/dev-logs
WORKBENCH_TOKEN=
```

密钥至少 24 字符，Windows 的日志目录可以用 `E:/logs/workbench` 这种格式。实际本地日志可在同一目录按服务或日期分文件，并用约定的结构化字段输出。容器用户 UID 10001 要有读取权限。

```bash
docker compose -f compose.yaml -f compose.local.yaml up -d --build --wait
```

打开页面输入访问密钥，再输入「查一下 requestId: req-dev-01」。查询结果里应出现刚写的日志。只留下这一条超时日志时，规则会显示已找到异常记录、原因仍待确认。

## 在源码里跟一次请求

`WorkbenchController.java` 校验用户请求。`Investigator.java` 生成查询条件。`LogSource.java` 只从配置的目录读取顶层 `.jsonl`，按时间、服务和请求标识筛选。它会检查文件大小、跳过符号链接和不符合结构的行。结果会显示查询上限或跳过造成的不完整状态，适合用来解释为什么同一个时间窗口看起来日志很少。

[下一篇 · 自然语言转查询与自动追查](/blog/posts/ai-log-workshop-02-query/)
