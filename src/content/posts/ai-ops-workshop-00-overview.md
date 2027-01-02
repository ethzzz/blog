---
title: '00 · 项目总览：AI 运营物料投放工作台（后端/前端双系列）'
published: 2026-11-28T09:00:00+08:00
updated: 2027-01-02T21:35:00+08:00
description: '围绕 App 首页 Banner 投放后台，按共享 API 契约拆成后端 3 篇（MySQL/规则引擎/事务锁/AI 评测）与前端 2 篇（双角色表单/六人预演对比/AI 建议与审计回溯）。'
tags: [项目实战, 运营后台, AI应用, MySQL, 总览]
category: AI运营投放实战
draft: false
---

> [!NOTE]
> 这是「AI 运营物料投放」共享总览。合集页：[AI 运营物料投放](/blog/ai-ops-workshop/) · [项目实践](/blog/projects/) · [理论对照：① 05 结构化输出](/blog/posts/ai-app-roadmap-05-structured-output/) · [③ 06 C 端 Agent 实践](/blog/posts/agent-fullstack-roadmap-06-c-end-agent-practice/) · [③ 08 产品 Sense 与数据迭代](/blog/posts/agent-fullstack-roadmap-08-product-sense-and-iteration/)

运营同学输入「只给已经激活 Link 2、还没完成新手引导的用户展示教程，App 至少 2.5.0，本周五下线」。系统先由 AI 生成附带原文证据和待确认项的投放建议，运营补全后对六名典型模拟用户做命中与获胜预演，再交由审核员审批发布，确保同一投放位不因并发发布冲突、线上模拟客户端始终只读已发布快照。

项目聚焦单个投放位 `home-banner`，使用 Node.js 24、MySQL 8.4 与原生浏览器 ES Module。本文按**共享总览 + 后端系列 + 前端系列**拆开，先固定表结构与接口契约，再分别整块讲透后端与前端的工程实现。

## 1. 系统分层与数据归属

```text
┌───────────────────────────────────────────────┐
│  浏览器工作台 (index.html + app.mjs)          │
│  双角色登录 / 活动表单 / 六人预演 / AI 提案    │
└──────────────────────┬────────────────────────┘
                       │ 同源 HTTP + Bearer Key
┌──────────────────────▼────────────────────────┐
│  Node.js 服务 (server.mjs)                    │
│  ├── rules.mjs      版本/排期/人群规则与预演   │
│  ├── assistant.mjs  AI 提案抽取与证据强校验    │
│  └── db.mjs         MySQL 连接池/投放位行锁    │
└──────────────────────┬────────────────────────┘
                       │
┌──────────────────────▼────────────────────────┐
│  MySQL 8.4 (placements/campaigns/audit/ai)    │
└───────────────────────────────────────────────┘
```

| 数据对象 | 保存位置 | 职责边界 |
| --- | --- | --- |
| 用户与素材目录 | `fixtures.mjs` | 六名正反样本用户、已审核/未审核素材清单与默认示例配置 |
| 投放位锁记录 | MySQL `placements` | `home-banner` 行用于并发发布时的 InnoDB 排他行锁 |
| 活动与修订快照 | MySQL `campaigns` | 活动状态、乐观修订号 `revision` 与 JSON 投放配置；客户端只读 `published` |
| 审核与变更审计 | MySQL `campaign_audit` | 每次写操作记录操作人、动作类型、修订快照及关联提案 ID |
| AI 提案 | MySQL `ai_proposals` | 独立保存原始需求与模型建议，只有运营点击应用并保存后才挂入活动修订 |

## 2. 前后端 API 契约

| 端点 | 方法 | 角色权限 | 作用与核心返回 |
| --- | --- | --- | --- |
| `/api/health` | `GET` | 公开 | 服务健康检查，返回 `ok: true` |
| `/api/catalog` | `GET` | 运营 / 审核 | 返回当前 `role`、已审核 `materials`、`models`、`audience`、`demo`、`demoTime` |
| `/api/campaigns` | `GET` / `POST` | 读双角色 / 写运营 | 查询活动列表；新建 `draft` 草稿（可附带 `proposalId`） |
| `/api/campaigns/:id` | `PATCH` | 运营 | 携带 `revision` 更新草稿配置，旧修订返回 `409 STALE_REVISION` |
| `/api/campaigns/:id/transition` | `POST` | 按状态校验 | 执行 `submit` / `return` / `publish` / `offline` 状态流转与冲突检测 |
| `/api/campaigns/:id/audit` | `GET` | 运营 / 审核 | 读取该活动历史修订轨迹及关联原始需求与 AI 建议 |
| `/api/preview` | `POST` | 运营 / 审核 | 对当前表单配置按指定 `at` 计算六人命中/预计获胜及排期冲突 |
| `/api/compare` | `POST` | 运营 / 审核 | 对比 `before` 与当前 `config` 的预计获胜人群增减（`delta.added` / `removed`） |
| `/api/ai/suggest` | `POST` | 运营 | 根据运营需求 `brief` 生成经证据校验的 `patch`、证据与待确认项 |
| `/api/resolve` | `GET` | 运营 / 审核 | 模拟 App 客户端按 `user` 与 `at` 读取实际已发布获胜 Banner |

## 3. 双系列目录

### 后端系列（Node.js / MySQL / 规则引擎 / AI 评测）

| 篇目 | 主题 | 核心文件 |
| --- | --- | --- |
| [后端 01 · MySQL 建模、鉴权与投放规则引擎](/blog/posts/ai-ops-workshop-be-01-schema-and-rules/) | 环境初始化、表结构、双角色鉴权、严格 UTC/版本比较与六人规则预演 | `compose.yaml`、`db.mjs`、`fixtures.mjs`、`rules.mjs`、`rules.test.mjs` |
| [后端 02 · 双角色状态机、修订号与 MySQL 投放位锁](/blog/posts/ai-ops-workshop-be-02-workflow-and-locking/) | 完整审批流转、修订号防覆盖、投放位行锁解并发发布冲突与审计快照 | `db.mjs`、`server.mjs`、`smoke.mjs` |
| [后端 03 · AI 提案证据契约、固定语料评测与内测交付](/blog/posts/ai-ops-workshop-be-03-ai-contract-and-eval/) | 证据与字段强一致性校验、真实模型切换、5 条语料回归评测与备份恢复 | `assistant.mjs`、`eval-cases.json`、`eval.mjs` |

### 前端系列（原生 ES Module 工作台 / 交互状态机）

| 篇目 | 主题 | 核心文件 |
| --- | --- | --- |
| [前端 01 · 运营工作台骨架、双角色门禁与脏状态表单](/blog/posts/ai-ops-workshop-fe-01-workbench-and-form/) | 单飞锁 `action()`、内存态双角色登录、表单序列化/反序列化、脏检查与 409 冲突恢复 | `index.html`、`styles.css`、`app.mjs` |
| [前端 02 · 六人预演对比、AI 建议应用与审计回溯交互](/blog/posts/ai-ops-workshop-fe-02-preview-ai-and-audit/) | 命中与获胜双口径表格、AI 两阶段应用与 `before` 快照对比、模拟客户端与审计追溯 | `index.html`、`app.mjs` |

## 4. 源码获取与联调顺序

参考源码位于博客仓库 `lab/ai-ops-workshop/`，也可以在独立练习目录运行安装脚本拉取，随后先按后端 01 启动 MySQL 与 `:8790` 服务，再对照前端两篇核对每一条表单提交、预演与审核交互。

[进入后端 01](/blog/posts/ai-ops-workshop-be-01-schema-and-rules/) · [进入前端 01](/blog/posts/ai-ops-workshop-fe-01-workbench-and-form/) · [返回项目合集](/blog/ai-ops-workshop/) · [理论深化：① 05 结构化输出](/blog/posts/ai-app-roadmap-05-structured-output/) · [③ 08 产品 Sense 与数据迭代](/blog/posts/agent-fullstack-roadmap-08-product-sense-and-iteration/)
