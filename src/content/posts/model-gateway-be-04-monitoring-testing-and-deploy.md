---
title: '后端 04 · 尝试级健康监控、主动探测、契约测试与独立域名部署'
published: 2026-12-17T13:35:00+08:00
description: '补齐模型网关最后一块后端工程拼图：尝试级上游健康指标、防 SSRF 定时主动探测与 Webhook、基于本地模拟上游的零密钥测试体系，以及 Docker 与双入口 Nginx 独立域名部署。'
tags: [后端, 模型网关, 可观测性, 自动化测试, Docker, Nginx]
category: 模型网关实战
draft: false
---

> [!NOTE]
> [上一篇：后端 03 限流、成本与审计](/blog/posts/model-gateway-be-03-quota-cost-and-audit/) · [项目总览](/blog/posts/model-gateway-00-overview/) · [对应前端系列：前端 01](/blog/posts/model-gateway-fe-01-console-and-contracts/) · [项目合集](/blog/model-gateway/)

后端收官篇解决上线后每天都会遇到的三个工程问题：**怎么在业务报警前知道某个上游快挂了？怎么在不花一分钱真实模型费用的前提下做全量回归测试？以及怎么把业务 API 和管理台安全地拆开部署到公网？**

### 可观测与交付文件地图

| 文件 | 职责 |
| --- | --- |
| `server/store/monitor.ts` | 按生产/调试隔离存储最近 50,000 条上游尝试记录，聚合可用率、平均延迟、P95 与切换成功率 |
| `server/probes.ts` | 定时主动探测 worker、连续失败阈值判定、首次恢复单次通知与 Webhook 发送 |
| `test/*.test.ts` | 覆盖迁移、协议、故障切换、限流预算、智能路由、审计、监控与前端契约的自动化套件 |
| `Dockerfile`、`compose.yaml`、`ops/nginx-*.example.conf` | 多阶段容器构建、数据卷持久化与子路径/独立域名反代模板 |

## 1. 尝试级健康监控（Attempt-Level Analytics）

普通的「请求级」日志看不到主上游的隐性抖动——只要备用上游兜住了，请求整体状态依然是 200，团队直到备选也挂掉才发现主上游已经坏了三天。

`server/store/monitor.ts` 按 **单次上游尝试**（attempt）记账：
- 主路由失败后备用成功，会留下两条尝试记录（主失败 + 备成功），而项目用量账本仍只按原请求结算一次；
- 生产环境与调试环境分别保留最近 50,000 条，写入时分批清理，**只保存请求 ID、路由目标、状态与耗时指标，绝不存消息正文、请求头或密钥**；
- 指标口径严格去噪：
  - **可用率**排除客户端主动断开和 400 无效请求，只反映上游真实健康度；
  - **平均延迟与 P95** 仅统计成功尝试，避免秒级快速失败把平均延迟拉低制造假象；
  - **切换成功率**按最终接单结果统计（包含主路由已处于冷却态时直接由备选接单的场景），同时直接向后端 02 的智能自动调度提供近 24 小时生产样本。

## 2. 定时主动探测与安全 Webhook（`server/probes.ts`）

对于低频但关键的备用供应商，等到真实流量打上去才发现密钥过期或域名不通已经太晚。网关提供默认关闭、按供应商开启的主动探测 worker：

1. **轻量非推理探测**：按 5 / 15 / 30 / 60 分钟周期调用上游适配器 `listModels(provider, 10000)` 检查连通性与凭据有效性，**不发起推理调用、不产生模型费用、也不改变在线调度状态**。
2. **抗抖动告警与单次恢复通知**：支持配置连续失败 1–10 次才触发 `down` 告警；之后上游恢复正常时只发一次 `recovered` 通知，避免每 5 分钟狂发恢复消息。
3. **三处防御性细节**：
   - 模块级 `busy` 标志实现单飞锁，防止某次慢探测重叠拉起多轮 `tick()`；
   - 发送 `GATEWAY_PROBE_WEBHOOK` 时显式设置 `redirect: "error"` 阻断 302 跳转到内网地址的 SSRF 风险，叠加 `AbortSignal.timeout(5000)` 5 秒超时与 `await response.body?.cancel()` 及时归还连接池；
   - Webhook 失败只打警告日志，绝不影响网关主进程。

## 3. 零外部密钥的本地模拟测试与质量门禁

模型网关的整套验证流水线收口在一条 `npm run check` 命令里，依次串起五道关：

```bash
npm run lint           # eslint . --max-warnings 0（零警告容忍）
npm run format:check   # prettier 覆盖前后端、测试、运维脚本与工作流
npm run typecheck      # tsc --noEmit 严格全量检查
vite build             # React 19 管理台生产构建
node --test test/*.test.ts
```

所有集成测试均在临时目录建独立 SQLite 数据库，并用 `node:http` 在本地回环随机端口拉起**可控模拟上游**——精确复现 `429`、5xx、流式半途断开、高延迟 P95、Anthropic/OpenAI 差异响应与 Webhook 回调，因此 PR 和 CI 无需配置任何真实模型 API Key 就能在几秒内全量回归。

## 4. Docker 容器化与双入口 Nginx 部署

容器通过 `Dockerfile` 多阶段构建（先编译 React 管理台，再装配 Node.js 24 运行环境），默认绑定宿主机回环地址 `127.0.0.1:4178`，SQLite 数据库与密钥目录挂载到独立命名卷 `model-gateway-data`。

生产推荐将**业务 API** 与 **管理台** 做清晰的网络分层：

| 入口 | 示例地址 | 反代要点 |
| --- | --- | --- |
| 业务项目 API | `https://api.example.com/ai-gateway/v1` | 剥离 `/ai-gateway/` 前缀，保留 `Authorization` / `x-api-key`，**关闭 `proxy_buffering`** 以透传 SSE |
| 独立管理台域名 | `https://gateway-admin.example.com/` | 设置 `GATEWAY_ADMIN_SESSION_ORIGIN` 为该 HTTPS 源，反代保留 `Host` 与 `Cookie` 头，构建时通过 `VITE_GATEWAY_PROJECT_API_URL` 保持控制台内的接入示例指向业务 API 地址 |

日常备份只需保留 SQLite 数据库与对应的 `GATEWAY_MASTER_KEY`；长期运行时将主密钥与管理员令牌托管在独立的密钥管理系统中，避免和数据库文件放在同一目录。

## 后端交付验收

- [ ] 在干净环境执行 `npm ci && npm run check`，五道门禁全部 0 警告通过。
- [ ] `docker compose up -d --build --wait` 启动成功，读取自动生成的管理员令牌登录并完成一次转发后，执行 `docker compose down && docker compose up -d` 验证数据卷持久化。
- [ ] 模拟主路由失败、备选成功，核对 `GET /admin/monitoring` 记录两次尝试且可用率、P95 与切换成功率计算准确。
- [ ] 为模拟上游开启主动探测并指向不可达地址，核对达到连续失败阈值后触发一次 `down` 日志/Webhook，恢复后仅触发一次 `recovered`。

[继续阅读前端系列 · 前端 01：React 19 控制台骨架、共享契约客户端与多角色视图隔离](/blog/posts/model-gateway-fe-01-console-and-contracts/) · [返回项目合集](/blog/model-gateway/)
