---
title: '04 · Loki 接入、访问权限与线上部署'
published: 2026-12-01T09:20:00+08:00
description: '部署可公开体验的 Docker 演练版，并配置独立的私有实例读取线上 Loki 日志。'
tags: [Docker, Loki, Nginx, 日志]
category: AI日志排障实战
draft: false
---

[上一篇 · 诊断报告与证据工作台](/blog/posts/ai-log-workshop-03-evidence/)

演练发布和线上排查使用同一个镜像。公开实例使用内置日志。工作中查询真实数据时，单独配置可访问的日志源、环境、服务集合和访问密钥。

## 私有实例读 Loki

配置文件使用 `dev.env.example` 作为模板。示例中的标签名要和现有 Loki 数据对应：

```dotenv
LOG_SOURCE=loki
LOG_ENVIRONMENT=production
LOG_SERVICES=gateway,orders,inventory
LOKI_URL=https://logs.example.com
LOKI_ENV_LABEL=environment
LOKI_SERVICE_LABEL=service_name
WORKBENCH_TOKEN=
```

`LOKI_TOKEN`、`LOKI_TENANT` 根据日志平台的授权方式填写。容器必须能访问配置的 Loki 地址。Loki 查询接口按时间段返回日志，部署方要为应用提供受限的读权限。

适配器查询 `/loki/api/v1/query_range`。它固定使用已配置的环境标签和服务选择器；追查时按 JSON 字段附加 `traceId` 或 `requestId` 条件。每次先读有限的候选日志，再在 Java 端按查询字段筛选。候选过多时，结果会标记部分覆盖。排查时可以按分钟缩小窗口，尤其是日志量大的生产服务。 [Loki HTTP API](https://grafana.com/docs/loki/latest/reference/loki-http-api/) · [Loki 查询优化](https://grafana.com/docs/loki/latest/query/bp-query/)

有真实模型时，后端只投影本次查询需要的结构化字段和脱敏后的消息。`LogSource.redact` 屏蔽常见凭据、邮箱和长号码，私有环境上线前按自己的日志契约核对脱敏范围。工作台的共享访问密钥适合受控的小范围使用。团队权限按应用部署或公司统一认证隔离。

## 公网演练部署

用 `docker compose up -d --build --wait` 启动演练版。工作台端口绑定服务器回环地址，通过 HTTPS 站点的 `server` 引用 `ops/nginx-workbench.conf`。代理配置尾部的斜杠会移除 `/ai-log-workbench/` 前缀，容器收到 `/api/health` 或对应的静态资源路径。

```bash
nginx -t
systemctl reload nginx
curl -fsS https://haolo.cloud/ai-log-workbench/api/health
node smoke.mjs https://haolo.cloud/ai-log-workbench/
```

[打开公开演练](https://haolo.cloud/ai-log-workbench/)后执行订单 502 场景，检查 HTML、JS 文件和 API 都走同一个子路径。私有实例验收时先确认无密钥的元数据请求返回 401，再用允许查询的服务查一条已知请求 ID。

[下一篇 · 故障回归与交付验收](/blog/posts/ai-log-workshop-05-evaluation/)
