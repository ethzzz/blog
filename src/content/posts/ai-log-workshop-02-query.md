---
title: '02 · 自然语言转查询与自动追查'
published: 2026-12-01T09:10:00+08:00
description: '让模型提出受约束的日志查询条件，由 Java 搜索日志并沿 traceId 或 requestId 继续追查。'
tags: [AI应用, Spring Boot, 日志查询, 结构化输出]
category: AI日志排障实战
draft: false
---

[上一篇 · Docker 启动与开发日志接入](/blog/posts/ai-log-workshop-01-setup/)

排查入口接收一句描述和两个可选覆盖项。下面的请求把服务和时间范围都交给描述识别。演练模式使用固定时钟，换成实际日志源时，「最近」以服务端当前时间计算。

```http
POST /api/investigations
Content-Type: application/json

{"question":"最近 30 分钟，创建订单接口为什么返回 502？","service":"","minutes":null}
```

## 从描述到第一次查询

`ModelClient.plan` 要求模型返回 `service`、`level`、`keyword`、`traceId`、`requestId`、`minutes` 六个字段。演练模式和模型不可用时，`Investigator.localPlan` 从已知服务、显式标识和时间表达式提取条件。后端使用服务端配置的环境，校验服务名、日志级别、标识格式和时间范围。用户在界面明确选定的服务和时间优先，模型给出的请求标识必须能在问题原文中找到。 [结构化模型输出](https://developers.openai.com/api/docs/guides/structured-outputs)

日志源收到的是 `Query`，包含起止时间和过滤字段。JSONL 直接使用 Java 谓词筛选。Loki 适配器用固定标签名、转义后的值和时间窗口构造查询，然后把返回的日志交给同一个 Java 谓词。这样两个适配器的字段匹配语义一致。

## 从错误样本到第二次查询

初查命中网关的 `HTTP_502` 之后，编排器优先挑一条带关联 ID 的错误日志，并在**相同时间窗口**内发起第二次查询：

| 查询 | 过滤条件 | 能看到的内容 |
| --- | --- | --- |
| 初查 | `gateway`、`502` | 网关记录的故障表象 |
| 追查 | `traceId=demo-order-502` | 同一链路中的网关、订单与库存日志 |

追查移除第一次的关键词和服务过滤，所以能看到下游的普通级别日志。没有 `traceId` 时可按 `requestId` 查找。两个关联标识都缺失时，报告只用选中的日志判断，不把相邻事件拼成同一条请求。 [OpenTelemetry 的日志关联字段](https://opentelemetry.io/docs/specs/otel/logs/data-model/)

## 接上真实模型

给私有实例设置 `MODEL_BASE_URL`（例如你模型网关的 `/v1` 地址）、`MODEL_API_KEY`、`MODEL_NAME` 和 `WORKBENCH_TOKEN`。模型别名需支持 Chat Completions 的 JSON 对象输出。重启后用访问密钥进入工作台，先保留演练日志验证模型能生成合理的服务和时间条件。

测试时选择「服务 = gateway」，并在问题里写「查 orders」。第一步仍应使用 `gateway`。再用一个不可达的模型端点演练降级。模型请求失败时，编排继续用规则提取或诊断，报告应显示回退状态。 API 日志源不可达时走 502 错误响应，前端显示数据源异常。

[下一篇 · 诊断报告与证据工作台](/blog/posts/ai-log-workshop-03-evidence/)
