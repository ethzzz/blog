---
title: '00 · 项目总览：AI 模型网关（架构、双协议与共享契约）'
published: 2026-12-17T13:15:00+08:00
updated: 2027-01-02T21:35:00+08:00
description: '用零外部运行时依赖的 Node.js 24 TypeScript + SQLite + React 19 打造企业级 AI 模型网关：对齐双协议代理、共享管理契约，并按后端 4 篇与前端 3 篇拆开讲透。'
tags: [模型网关, AI全栈, 项目实战, 总览, TypeScript]
category: 模型网关实战
draft: false
---

> [!NOTE]
> 这是「模型网关实战」的共享总览（v1 架构基线）。合集页：[模型网关实战](/blog/model-gateway/) · [开源仓库（GitHub）](https://github.com/ethzzz/AI-Model-Gateway) · [项目实践](/blog/projects/) · [理论对照：① 11 网关与基础设施](/blog/posts/ai-app-roadmap-11-gateway-and-infra/) · [③ 14 Agent 安全与模型运维](/blog/posts/agent-fullstack-roadmap-14-agent-security-and-model-ops/)

团队里只要同时跑着两三个 AI 应用，很快就会撞上同一组麻烦：每家业务代码都硬编码了不同的模型供应商 API Key；切模型要改代码发版；主上游偶发 `429` 或超时直接把线上功能拖垮；月底看到供应商账单却不知道是哪个项目、哪条路由烧掉了预算；想把新旧模型做一轮 A/B 回归评测还得临时写脚本。

**模型网关（Model Gateway）** 把这些问题收口到一个轻量单实例服务里：上游集中纳管 DeepSeek、OpenAI、Gemini、Anthropic 等兼容供应商，下游为每个业务项目签发独立密钥并绑定稳定的**模型别名**（如 `chat-default`、`claude-default`），让业务侧用同一份 SDK 代码无感切换模型、享受主备/轮询/智能调度容灾，并配套完整的 React 19 管理台与批量 A/B 回归评测台。

本系列按 **共享总览 + 后端 4 篇 + 前端 3 篇** 拆成前后端独立整体，并在合集页底部预留「项目迭代」区——后续新里程碑将按增量迭代篇持续追加，基线主干保持稳定可复现。

## 1. 整体架构与技术选型

```text
┌────────────────────────────────────────────────────────────────┐
│  React 19 管理控制台 (src/)                                    │
│  概览拓扑 / 供应商 / 路由预览 / 项目配额 / 调试与 A/B 回归     │
│  调用诊断 / 健康监控 / 成本预算 / 配置审计与多角色账号          │
└───────────────────────────────┬────────────────────────────────┘
                                │ /admin/*（共享 TS 契约 + CSRF 头 + 会话）
┌───────────────────────────────▼────────────────────────────────┐
│  Node.js 24 原生 TS 网关服务 (main.ts + server/)               │
│  ├── auth/       独立域名 Cookie 会话 + 三角色独立管理员令牌    │
│  ├── http/       /admin/* 管理接口 + /v1/* 项目代理 + 静态托管  │
│  ├── proxy/      OpenAI / Anthropic 适配、SSE、冷却、智能调度   │
│  │               与 RPM / Token / 金额预算拦截钩子              │
│  ├── probes.ts   供应商定时主动探测与恢复 Webhook               │
│  └── store/ + db/ SQLite 版本化迁移 + AES-256-GCM 密文存储     │
└───────────────────────────────┬────────────────────────────────┘
                                │ HTTPS (OpenAI / Anthropic 兼容协议)
┌───────────────────────────────▼────────────────────────────────┐
│  多上游大模型供应商（DeepSeek / OpenAI / Gemini / Anthropic）  │
└────────────────────────────────────────────────────────────────┘
```

核心技术取舍：
- **后端零外部运行时依赖**：基于 Node.js 24 原生类型擦除直接运行 `main.ts`，内置 `node:http`、`node:crypto`、`node:sqlite` 与 `node:test`，不引入重量级框架或 ORM，镜像极小、启动快、攻击面低。
- **单进程同源部署，也支持独立管理域名**：默认一个进程同时托管构建好的 React 管理台与 `/v1/*`、`/admin/*` 接口；生产环境可通过反代将 `/v1/*` 暴露给业务服务，而将管理台隔离到独立 HTTPS 域名并启用 8 小时 Cookie 会话。
- **前后端零代码生成共享契约**：`server/admin-contract.ts` 与 `server/route-preview.ts` 被前后端直接共同导入——路由策略本地预览与线上智能调度跑的是**同一份纯函数**，彻底消灭前后端口径漂移。

## 2. 两套核心接口契约

### 业务代理面（`/v1/*`，项目密钥鉴权）

| 端点 | 方法 | 协议兼容与核心行为 |
| --- | --- | --- |
| `/v1/models` | `GET` | 仅返回当前项目获准访问的模型别名列表 |
| `/v1/models/:alias` | `GET` | 查询单个已授权模型别名元数据 |
| `/v1/chat/completions` | `POST` | OpenAI 聊天补全，支持 JSON 与 SSE 透传、TTFT 采集 |
| `/v1/responses` | `POST` | OpenAI Responses 接口，支持 JSON 与 SSE |
| `/v1/embeddings` | `POST` | 向量生成（禁止 `stream: true`） |
| `/v1/messages` | `POST` | Anthropic Messages 接口，同时兼容 `x-api-key` 与 `Bearer` 鉴权 |

关键响应头契约：
- 故障切换发生时附带 `X-Gateway-Fallback: 1`；
- 配置配额与预算时返回 `X-RateLimit-*`、`X-Quota-*`、`X-Budget-Daily-Status`、`X-Budget-Monthly-Status`（`normal` / `warning` / `exceeded`），超限拦截统一返回 HTTP `429` 与 `Retry-After`。

### 管理控制面（`/admin/*`，管理员令牌或独立域名会话）

| 领域 | 代表端点 | 角色权限边界 |
| --- | --- | --- |
| 会话与总览 | `GET /admin/session`、`GET /admin/state`、`GET /admin/export`、`POST /admin/import` | 全局管理员（`admin` / `@root`） |
| 资源配置 | `/admin/providers*`、`/admin/routes*`、`/admin/projects*` | 全局管理员（路由健康轮询 `GET /admin/route-health`） |
| 调试与回归 | `POST /admin/playground`、`/admin/playground/cases*`、`/admin/playground/batches*` | 全局管理员（调试请求独立冷却、不计入生产配额） |
| 监控与成本 | `GET /admin/monitoring`、`PATCH /admin/probes`、`GET /admin/costs`、`PATCH /admin/projects/:id/budget` | `viewer` 仅读单项目成本；`operator` 可改单项目预算与拦截开关 |
| 审计与账号 | `GET /admin/audit`、`POST /admin/accounts`、`DELETE /admin/accounts/:id` | 账号签发与停用仅限 `@root` 原始管理员 |

## 3. 双系列目录

### 后端系列（Node.js 24 / SQLite / 代理管线 / 运维测试）

| 篇目 | 主题 | 核心源码模块 |
| --- | --- | --- |
| [后端 01 · 零依赖 TS 底座、SQLite 迁移、密钥加密与多角色会话](/blog/posts/model-gateway-be-01-foundation-and-auth/) | Node 24 原生 TS、版本化数据库迁移、AES-256-GCM + AAD 凭据加密、独立域名 Cookie 会话与三角色权限边界 | `main.ts`、`server/db/`、`server/crypto.ts`、`server/auth/` |
| [后端 02 · 多协议代理、SSE 透传、故障冷却与智能自动调度](/blog/posts/model-gateway-be-02-proxy-and-smart-routing/) | OpenAI/Anthropic 适配器、首包前安全重试边界、主备/轮询冷却状态、共享纯函数驱动的可用率/延迟/成本自动调度 | `server/proxy/`、`server/route-preview.ts` |
| [后端 03 · 滑动窗口限流、成本预算拦截、同事务审计与无密钥拓扑](/blog/posts/model-gateway-be-03-quota-cost-and-audit/) | 60 秒 RPM 滑动窗口、UTC 日/月 Token 与金额预算、同事务配置差异审计、脱敏拓扑导入导出 v2 | `server/proxy/quota.ts`、`server/store/costs.ts`、`audit.ts`、`topology.ts` |
| [后端 04 · 尝试级健康监控、主动探测、契约测试与独立域名部署](/blog/posts/model-gateway-be-04-monitoring-testing-and-deploy/) | 尝试级统计与分批裁剪、定时单飞探测与防 SSRF Webhook、`node --test` 模拟上游测试体系与 Docker/Nginx 部署 | `server/probes.ts`、`server/store/monitor.ts`、`test/`、`Dockerfile` |

### 前端系列（React 19 / TypeScript / Vite 8 管理台）

| 篇目 | 主题 | 核心源码模块 |
| --- | --- | --- |
| [前端 01 · React 19 控制台骨架、共享契约客户端与多角色视图隔离](/blog/posts/model-gateway-fe-01-console-and-contracts/) | `adminClient` + 运行时响应校验器、CSRF 防护头、过期自动登出、Hash 视图路由与受限角色强制收口 | `src/app/`、`src/shared/adminClient.ts`、`adminResponse.ts` |
| [前端 02 · 路由策略实时预览、成本异常看板与配置差异审计交互](/blog/posts/model-gateway-fe-02-routing-cost-and-audit-ui/) | 复用服务端纯函数的本地策略预览、成本 7/30 日环比与异常翻倍告警、配置审计差异展开与一次性令牌弹窗 | `src/features/routes/`、`costs/`、`monitoring/`、`audit/`、`overview/` |
| [前端 03 · 多轮调试台、双模型 A/B 对比、批量回归与质量趋势看板](/blog/posts/model-gateway-fe-03-playground-and-regression/) | 按项目隔离的会话工作区、取消竞态与路由变更 409 校验、双模型并行 A/B、断言/性能阈值批量回归引擎与质量看板 | `src/features/playground/`、`src/features/activity/` |

## 4. 演进与持续同步规则

模型网关仍在持续演进。为了避免「代码每改一次就要推翻重写全套文章」，本系列约定：
- 以上 8 篇构成 **v1 完整架构基线**，正文只讲契约、核心机制、边界与可验证断言，不搬运整文件源码；
- 后续每落地一个独立里程碑并同步开源版本时，以 `model-gateway-iteration-NN-*` 追加到合集页下方的「项目迭代」区，并同步更新本文目录：
  - [迭代 01 · 面向 Agent 场景升级：Run 级成本聚合、死循环熔断与 Tool Call 健康监控](/blog/posts/model-gateway-iteration-01-agent-observability/)

[进入后端 01](/blog/posts/model-gateway-be-01-foundation-and-auth/) · [进入前端 01](/blog/posts/model-gateway-fe-01-console-and-contracts/) · [返回项目合集](/blog/model-gateway/) · [理论深化：① 11 网关与基础设施](/blog/posts/ai-app-roadmap-11-gateway-and-infra/) · [③ 14 Agent 安全与模型运维](/blog/posts/agent-fullstack-roadmap-14-agent-security-and-model-ops/)
