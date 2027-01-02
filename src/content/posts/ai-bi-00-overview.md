---
title: '00 · 从一条电商问题到可复核的经营报告'
published: 2026-12-23T18:20:00+08:00
updated: 2027-01-02T21:30:00+08:00
description: '搭建 Prism BI，带着 37,950 笔模拟订单走完提问、核对 SQL、追问、导出和复盘。'
tags: [项目实战, AI全栈, Java, React, Docker]
category: AI智能数据分析实战
draft: false
---

> [!TIP]
> **教材学习卡 · B 端智能问数实战总览（Prism BI）**
> - **前置建议**：建议具备 Java / React 基础，并搭配 [③ 07 B 端企业级 Agent](/blog/posts/agent-fullstack-roadmap-07-b-end-enterprise-agent/) 一起理解受控 Text2SQL 与只读权限边界。
> - **本篇目标**：用 5 分钟跑通完整 Docker 演练，看清「自然语言 → 指标检索 → 受控分析计划 → 参数化只读 SQL → 图表与独立 CSV 复算」的端到端职责切分。
> - **直达入口**：[智能数据分析实战目录](/blog/ai-bi/) · [在线打开 Prism BI](https://haolo.cloud/ai-bi/) · [下载完整源码和电商 CSV](/blog/ai-bi/source.tar.gz)
> - **理论对照**：[① 05 结构化输出](/blog/posts/ai-app-roadmap-05-structured-output/) · [① 06 Embedding 与 RAG](/blog/posts/ai-app-roadmap-06-embeddings-and-rag/) · [② 01 SSE 流式消费](/blog/posts/agent-frontend-roadmap-01-sse-fetch-readable-stream/) · [③ 07 B 端企业级 Agent](/blog/posts/agent-fullstack-roadmap-07-b-end-enterprise-agent/)

旗舰店最近 30 天的销售额增长了约 1.8%，深圳却少卖了 8 万多元。全国增长和局部下滑同时发生时，运营应该先查流量、订单还是价格？

这套项目从这个问题出发。用户用中文提问，Prism BI 根据授权店铺和指标字典生成分析计划，Java 将它编译为参数化 SQL，数据库返回聚合数字，React 把结果画出来。每个结论都能回到原始订单复算。

## 1. 从零启动

安装 Docker 和带 BuildKit 的 Compose v2。在空目录运行下列 Bash 命令，首次构建需联网。也可以直接使用页面顶部的在线演练。

```bash
curl -fL https://haolo.cloud/blog/ai-bi/source.tar.gz -o prism.tar.gz
tar -xzf prism.tar.gz
cd ai-bi
docker compose up -d --build --wait
docker compose ps
```

打开 [本机工作区](http://127.0.0.1:8797/)。项目自带两份 CSV 和建库脚本。文章中的文件路径均相对源码包根目录。需要复验结果时另装 Node.js 24，执行 `node smoke.mjs`。

![Prism BI 中的旗舰店近 30 天经营指标、趋势和城市拆解](/blog/prism-bi/wide.png)

## 2. 五分钟完成一次经营复盘

保持右上角为星河旗舰店，在输入框提交这句话。

> 帮我分析最近 30 天的销售情况，按地区统计销售额，并找出销售额下降最明显的三个城市，分析可能的原因。

看时间范围。系统把数据中最后一个支付日 2026-12-22 作为截止日。近 30 天覆盖 11 月 23 日至 12 月 22 日，对照期是 10 月 24 日至 11 月 22 日。这里的销售额包含后来全额退款的订单，查看扣除后的金额请问“净销售额”。

| 核对项 | 前期 | 本期 |
| --- | ---: | ---: |
| 支付订单 | 4,221 | 4,461 |
| 销售额（元） | 1,256,164.44 | 1,278,455.80 |
| 分组 | 五个地区 | 五个地区 |

右侧城市列表按销售额减少的金额排序。深圳少 81,976.23 元，北京少 60,136.38 元，成都少 45,938.71 元。深圳的变化主要来自订单量，北京的客单价影响更大。仅靠订单表还不能确定究竟是客流、缺货还是投放调整导致了变化。

继续输入“只看华东，改成近 7 天”。打开「查看 SQL」，检查参数里有华东，两个窗口合计 14 天。再问“按品类看退款率”，确认地区和时间沿用。关闭「沿用上次条件」可以重新提问。快捷问题均独立执行。

## 3. 划分系统职责

```text
React 19 + Ant Design → POST /api/ask → Spring Boot / Java 21
    ↑ SSE                 ↓
 ECharts          pgvector 检索指标 → 规则或 Spring AI 产生 Plan
    ↑                     ↓
 报告与分组表       参数绑定 + JSqlParser → 只读查询 MySQL 或 PostgreSQL
                          ↓
                  Redis 聚合缓存 / PostgreSQL 历史与日报
```

公开演练使用规则解析，支持字典内的近 1 至 90 天、五个指标、五种分组和四类筛选。单次主图只选一个指标和一个维度，城市销售额下滑单独计算。私有实例可接入模型理解更灵活的表达，结果仍受同一套校验限制。样本完全虚构，公开站请勿输入真实经营资料。

## 4. 提前约定接口

所有业务接口都在工作台相对路径 `api/` 下，请求带 `X-Workspace` UUID 和 `source=mall` 或 `source=outlet`。私有实例另带 `X-Access-Key`。健康检查例外。

| 方法与资源 | 用处 |
| --- | --- |
| GET health | 查看服务、模型和入口开关 |
| GET catalog、overview | 取字典和默认近 30 天趋势 |
| POST ask | 提交 question 与可选 parent，接收 progress、result 或 problem |
| GET history、`history/{id}` | 查询历史列表、按原计划重算 |
| GET daily | 取最近一次生成的日报及生成时间 |

前后端可以独立学习。后端 10 篇从模拟订单一直写到定时任务。前端 8 篇直接连接 Docker API，完成问数、图表、追问、看板和导出。最后两篇用全新数据卷和独立对照计算验证交付。

## 5. 与核心理论路线的对照地图

| 本项目关键环节 | 对应实战篇目 | 对应理论深化章节 |
| --- | --- | --- |
| 指标字典向量召回（pgvector） | [后端 04 · 指标向量检索](/blog/posts/ai-bi-be-04-vector/) | [① 06 Embedding 与 RAG](/blog/posts/ai-app-roadmap-06-embeddings-and-rag/) · [③ 04 生产级 RAG](/blog/posts/agent-fullstack-roadmap-04-production-rag/) |
| 自然语言转受控分析计划 & 纠错 | [后端 05 · 分析计划](/blog/posts/ai-bi-be-05-plan/) · [后端 06 · 模型接入](/blog/posts/ai-bi-be-06-model/) | [① 05 结构化输出](/blog/posts/ai-app-roadmap-05-structured-output/) · [③ 07 B 端企业级 Agent](/blog/posts/agent-fullstack-roadmap-07-b-end-enterprise-agent/) |
| AST 只读校验与参数化 SQL | [后端 07 · SQL 编译](/blog/posts/ai-bi-be-07-sql/) | [③ 14 Agent 安全与模型运维](/blog/posts/agent-fullstack-roadmap-14-agent-security-and-model-ops/) |
| SSE 进度流、证据展开与追问状态 | [前端 03 · 流式交互](/blog/posts/ai-bi-fe-03-stream/) · [前端 06 · 证据核验](/blog/posts/ai-bi-fe-06-evidence/) | [② 01 SSE 与 ReadableStream](/blog/posts/agent-frontend-roadmap-01-sse-fetch-readable-stream/) · [② 09 信任、审批与控制](/blog/posts/agent-frontend-roadmap-09-trust-approval-and-control/) |
| 独立 CSV 复算与回归门禁 | [验收 02 · 原始订单回归](/blog/posts/ai-bi-ops-02-check/) | [③ 12 Agent 评测与可观测](/blog/posts/agent-fullstack-roadmap-12-agent-eval-and-observability/) |

---

[后端 01 · 用固定种子构造两家店铺的订单](/blog/posts/ai-bi-be-01-seed/) · [前端 01 · 搭建 React 数据分析工作区](/blog/posts/ai-bi-fe-01-state/) · [部署 01 · Docker 一键构建与子路径发布](/blog/posts/ai-bi-ops-01-docker/) · [理论对照：B 端企业级 Agent](/blog/posts/agent-fullstack-roadmap-07-b-end-enterprise-agent/)
