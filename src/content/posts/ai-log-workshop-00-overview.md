---
title: '00 · 项目总览：AI 日志排障工作台（后端/前端双系列）'
published: 2026-12-01T09:00:00+08:00
updated: 2027-01-02T21:35:00+08:00
description: '用 React、TypeScript 和 Spring Boot 打造自然语言日志排障工作台：按共享契约拆成后端 3 篇与前端 2 篇双系列，先定协议再分端实现与联调。'
tags: [项目实战, AI全栈, 总览, React, Java, Docker]
category: AI日志排障实战
draft: false
---

> [!NOTE]
> 这是「AI 日志排障实战」共享总览。合集页：[AI 日志排障实战](/blog/ai-log-workshop/) · [打开在线演练](https://haolo.cloud/ai-log-workbench/) · [下载完整源码](/blog/ai-log-workshop/source.tar.gz) · [理论对照：③ 03 Loop 工程](/blog/posts/agent-fullstack-roadmap-03-loop-engineering/) · [③ 07 B 端企业级 Agent](/blog/posts/agent-fullstack-roadmap-07-b-end-enterprise-agent/)

接口返回 502 时，研发通常先确认时间和环境，再看网关，找到请求标识后去下游服务继续查。这个项目把整套排障动作搬到一个同源工作台里：输入「最近 30 分钟，创建订单接口为什么返回 502」，系统先查网关，拿到 `traceId` 后自动追查授权范围内的下游服务，再输出带可点击证据按钮的诊断报告。

参考源码 `lab/ai-log-workshop/` 本身已经按 `service/`（Java 17 + Spring Boot）与 `ui/`（React + TypeScript + Vite）前后端分离。本系列文章也按**共享总览 + 后端系列 + 前端系列**组织，方便按岗位整块通读，或先签好接口契约后分端并行实现。

## 1. 系统架构与源码边界

```text
┌─────────────────────────────────────────────┐
│  ui/ (React + TypeScript + Vite)            │
│  密钥解锁 / 查询表单 / 轨迹 / 报告 / 时间线  │
└──────────────────────┬──────────────────────┘
                       │ 同源 HTTP (相对路径 ./api/*)
┌──────────────────────▼──────────────────────┐
│  service/ (Java 17 + Spring Boot)           │
│  WorkbenchController → Investigator         │
│    ├── ModelClient (JSON 规划与证据分析)     │
│    └── LogSource (demo / local JSONL / Loki)│
└─────────────────────────────────────────────┘
```

| 端侧 | 目录与技术栈 | 核心职责 |
| --- | --- | --- |
| 后端 | `service/`（Java 17、Spring Boot、Maven） | 鉴权与服务白名单、日志源读取与脱敏、两轮追查编排、模型调用与证据防幻觉校验、Docker 运行镜像 |
| 前端 | `ui/`（React、TypeScript、Vite） | 子路径兼容请求层、401 自动切解锁表单、查询覆盖控制、三栏诊断视图与证据按钮焦点定位 |
| 交付与验证 | `Dockerfile`、`compose.yaml`、`ops/nginx-workbench.conf`、`smoke.mjs` | 多阶段打包进单镜像、Nginx 子路径反代、6 类典型故障端到端冒烟回归 |

## 2. 前后端接口契约

前后端并行开发前先对齐三个端点，其余实现细节两端互不耦合：

| 端点 | 方法 | 鉴权 | 请求与响应核心字段 |
| --- | --- | --- | --- |
| `./api/health` | `GET` | 公开 | 返回 `status: "ok"`，供容器健康检查与 Nginx 探活 |
| `./api/metadata` | `GET` | 私有模式需 Bearer | 返回 `environment`、`mode`（`demo`/`local`/`loki`）、`modelConfigured`、`referenceTime`、`services` |
| `./api/investigations` | `POST` | 私有模式需 Bearer | 入参 `question`、`service`、`minutes`；返回 `modelStatus`（`used`/`fallback`/`disabled`）、`steps[]`、`logs[]`、`finding`（`status`、`title`、`summary`、`evidenceIds`、`nextStep`） |

关键约定：
- **相对路径同源**：前端一律基于 `document.baseURI` 访问 `./api/*`，使同一份打包产物同时兼容根路径 `/` 与线上子路径 `/ai-log-workbench/`。
- **权限显式探测**：前端首屏先请求 `./api/metadata`，若收到 `401` 自动进入访问密钥解锁界面，不在本地持久化明文密钥。
- **证据 ID 强一致**：后端确保 `finding.evidenceIds` 里的每一项都存在于同次响应的 `logs[]` 中，前端才能安全地滚动并定位到对应日志行。

## 3. 双系列目录

### 后端系列（Java / Spring Boot / Docker / 运维）

| 篇目 | 主题 | 对应核心文件 |
| --- | --- | --- |
| [后端 01 · Spring Boot 骨架、Docker 打包与本地/Loki 日志源](/blog/posts/ai-log-workshop-be-01-setup-and-sources/) | 多阶段镜像构建、本地 JSONL 只读挂载、Loki 范围查询与公网/私有部署 | `Dockerfile`、`compose.yaml`、`LogSource.java`、`nginx-workbench.conf` |
| [后端 02 · 自然语言转查询、两轮自动追查与证据校验](/blog/posts/ai-log-workshop-be-02-query-and-trace/) | `ModelClient.plan` 约束、覆盖优先级、沿 `traceId` 二次追查、证据 ID 核对与规则回退 | `WorkbenchController.java`、`Investigator.java`、`ModelClient.java`、`LogTypes.java` |
| [后端 03 · 权限边界、脱敏合规与故障回归验收](/blog/posts/ai-log-workshop-be-03-regression-and-ops/) | 密钥鉴权、服务白名单隔离、日志脱敏核对与 `smoke.mjs` 回归门禁 | `smoke.mjs`、`LogSource.java`、`dev.env.example` |

### 前端系列（React / TypeScript / Vite）

| 篇目 | 主题 | 对应核心文件 |
| --- | --- | --- |
| [前端 01 · React + Vite 请求层、鉴权门禁与查询表单](/blog/posts/ai-log-workshop-fe-01-app-and-auth/) | Vite 相对路径打包、类型契约、401 解锁流、覆盖筛选器与演练场景切换 | `ui/vite.config.ts`、`ui/src/main.tsx` |
| [前端 02 · 查询轨迹、诊断报告与可定位证据时间线](/blog/posts/ai-log-workshop-fe-02-report-and-timeline/) | 三栏工作台状态机、报告置信状态展示、证据点击定位与键盘无障碍焦点、纯文本防注入 | `ui/src/main.tsx`、`ui/src/styles.css` |

## 4. 第一次演练与联调顺序

1. **先看成品行为**：打开[在线演练](https://haolo.cloud/ai-log-workbench/)，先后运行「订单接口 502」与「只有网关日志」两个场景，直观对比「初步定位」与「证据不足」两种报告形态。
2. **后端先行或双端并行**：先按后端 01–02 启动 `:8080` 服务并用 `curl` 验通 `/api/metadata` 与 `/api/investigations`；前端同时在 `ui/` 下用 Vite 代理 `/api` 独立开发并验证三种报告状态与证据跳转。
3. **打包合流与回归**：通过后端 01 的 Docker 多阶段构建将 Vite 产物嵌入 Spring Boot `static` 目录，最后按后端 03 运行 `node smoke.mjs` 完成全链路交付验收。
4. **向自主 Agent 演进**：跑通 v1 受控两轮固定管线后，继续阅读 [迭代 01 · 从固定两轮管线演进到受控自主调查 Agent（Spring Boot v1→v2 实录）](/blog/posts/ai-log-workshop-iteration-01-fixed-pipeline-to-agent/)，对照量化数据理解何时保留固定管线、何时升级多工具 Agent。

[进入后端 01](/blog/posts/ai-log-workshop-be-01-setup-and-sources/) · [进入前端 01](/blog/posts/ai-log-workshop-fe-01-app-and-auth/) · [返回项目合集](/blog/ai-log-workshop/) · [理论深化：③ 03 Loop 工程](/blog/posts/agent-fullstack-roadmap-03-loop-engineering/) · [③ 12 Agent 评测与可观测](/blog/posts/agent-fullstack-roadmap-12-agent-eval-and-observability/)
