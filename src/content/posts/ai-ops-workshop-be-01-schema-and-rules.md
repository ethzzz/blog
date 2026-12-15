---
title: '后端 01 · MySQL 建模、鉴权与投放规则引擎'
published: 2026-11-28T09:05:00+08:00
updated: 2026-12-15T20:58:00+08:00
description: '用 Node.js 24 与 MySQL 8.4 搭起投放后台底座：建好投放位、活动与审计表，实现角色鉴权与数据校验，并用纯函数写出可单测的版本、排期和六人预演规则引擎。'
tags: [后端, Node.js, MySQL, 规则引擎, 自动化测试]
category: AI运营投放实战
draft: false
---

> [!NOTE]
> [项目总览](/blog/posts/ai-ops-workshop-00-overview/) · [下一篇：后端 02 状态机与投放位锁](/blog/posts/ai-ops-workshop-be-02-workflow-and-locking/) · [对应前端 01](/blog/posts/ai-ops-workshop-fe-01-workbench-and-form/) · [项目合集](/blog/ai-ops-workshop/)

后端第一篇把数据底座和投放裁决引擎立住。先做到「数据库可重复启动、双角色边界清晰、草稿保存自带事务和审计」，再把「谁会看到这条 Banner、为什么被排除、改规则会新增谁」抽成无副作用的纯规则模块 `rules.mjs`。

### 后端文件地图

| 文件 | 职责 |
| --- | --- |
| `compose.yaml`、`dev.env.example`、`init-dev.sql` | MySQL 8.4 容器（默认主机端口 `3308`）、开发库 `ops_workshop` 与测试库 `ops_workshop_test` |
| `fixtures.mjs` | 六名正反演练用户、已审核/未审核素材、通用引导种子与示例活动配置 |
| `db.mjs` | `mysql2` 连接池、建表初始化、通用引导幂等 seed 与创建事务 |
| `rules.mjs`、`rules.test.mjs` | 时间校验、版本号比较、排除原因、优先级裁决、预演与人群差异对比 |
| `server.mjs` | 同源 HTTP 服务、Bearer 密钥→角色鉴权、参数校验与路由分发 |

## 1. 准备源码与 MySQL 底座

从博客仓库复制 `lab/ai-ops-workshop/` 到独立练习目录，或执行在线拉取脚本：

```powershell
mkdir ai-ops-lab
cd ai-ops-lab
Invoke-WebRequest https://haolo.cloud/blog/ai-ops-workshop/setup.mjs -OutFile setup.mjs
node setup.mjs
npm.cmd ci
Copy-Item dev.env.example .env
```

Bash 可用 `curl -fSLo setup.mjs https://haolo.cloud/blog/ai-ops-workshop/setup.mjs`、`npm ci` 与 `cp dev.env.example .env` 替换。为 `.env` 中的 `MYSQL_ROOT_PASSWORD` 和 `DB_PASSWORD` 分别填入练习密码，然后启动数据库与后端服务（MySQL 默认映射在 `3308` 端口，避免与本机 `3306` 冲突）： [MySQL 官方容器说明](https://hub.docker.com/_/mysql)

```bash
docker compose up -d --wait
npm run dev
```

首次启动会自动种下优先级为 `10` 的已发布「通用引导」作为兜底投放。用命令行直接校验健康接口、401/403 边界与草稿创建：

```powershell
$base = 'http://127.0.0.1:8790'
Invoke-RestMethod "$base/api/health"
$headers = @{ Authorization = 'Bearer operator-local' }
Invoke-RestMethod "$base/api/campaigns" -Headers $headers |
  Select-Object id, status, revision
```

## 2. 鉴权、校验与创建事务

在 `server.mjs` 与 `db.mjs` 中，一次草稿写入必须同时通过三道闸门：

1. **密钥映射角色**：请求头 `Authorization: Bearer ...` 映射出 `operator` 或 `reviewer`。无有效密钥统一返回 `401`；审核员调用 `POST /api/campaigns` 或 `PATCH /api/campaigns/:id` 返回 `403`。
2. **业务配置硬校验**：`validate(config, materials)` 检查必填字段、优先级为数字、结束时间严格晚于开始时间，且 `assetId` 必须存在于**已审核素材**清单（传入未审核的 `draft-sale` 直接拒绝）。
3. **活动与审计同事务落盘**：`db.mjs` 从 `mysql2` 连接池借出单条连接开启事务，依次插入 `campaigns` 记录与修订号 `1` 的 `campaign_audit` 快照；任何一条失败整笔回滚，杜绝「活动存下来了却没有创建审计」。 [mysql2 Promise 连接池](https://sidorares.github.io/node-mysql2/docs/documentation/promise-wrapper)

## 3. 投放规则引擎与六人预演计算

同一时点可能有多条活动同时满足某位用户的条件，因此规则引擎必须把**「匹配当前草稿」**与**「发布后能否赢过现有已发布活动」**拆开计算，避免把候选人数误当成最终曝光人数。

默认预演时点 `2026-12-03T04:00:00Z` 下，示例草稿面向「Link 2、最低 App 版本 `2.5.0`、已激活、未完成新手引导、优先级 `20`」，而兜底通用引导优先级为 `10`，六名演练用户的理论预期如下：

| 用户 | 机型 | App 版本 | 激活 / 引导完成 | 草稿预期 |
| --- | --- | --- | --- | --- |
| `u01` | LINK2 | `2.5.0` | 是 / 否 | 命中并预计获胜 |
| `u02` | LINK2 | `2.4.9` | 是 / 否 | 排除（版本过低） |
| `u03` | LINK2 | `2.10.0` | 是 / 否 | 命中并预计获胜 |
| `u04` | LINK2 | `2.5.0` | 否 / 否 | 排除（未激活） |
| `u05` | LINK2 | `2.5.0` | 是 / 是 | 排除（已完成引导） |
| `u06` | LINK2C | `2.5.0` | 是 / 否 | 排除（机型不符） |

`rules.mjs` 用四个纯函数把这组裁决做扎实：

- **`instant(str)` 与半开排期 `[startsAt, endsAt)`**：只接受标准 UTC 时间戳，并用 `toISOString()` 反向核对拦住类似 `2026-02-30` 被 JS `Date` 自动进位的非法日期。排期采用左闭右开区间，当预演时点恰好等于 `endsAt`（`2026-12-04T12:00:00Z`）时命中数为 0，方便下一档活动无缝接续。
- **`compareVersions(a, b)`**：按 `.` 拆分逐段转整数比较，保证 `2.10.0 > 2.5.0`（字符串字典序会把 `2.10.0` 误判成更小）。
- **`reasons(config, user, at)`**：收集所有未命中原因组成固定顺序的数组（例如同时不满足机型与激活状态时返回两条理由），供接口和前端表格直接渲染。
- **`resolve` / `preview` / `compare`**：线上客户端接口 `GET /api/resolve` 与预演接口 `POST /api/preview` 复用同一套匹配与优先级裁决逻辑；`POST /api/compare` 接收 `{ before, config, at, excludeId }`，返回改规则后预计获胜人群的精确增量：

```js
const at = instant("2026-12-03T04:00:00Z");
const live = [{ id: "baseline", config: fallback }];
const before = preview(demo, audience, live, at);
const after = preview({ ...demo, minAppVersion: "2.4.0" }, audience, live, at);
console.log(compare(before, after));
// { added: ["u02"], removed: [] }
```

编辑已有活动时传入 `excludeId`，可以防止当前活动已发布的旧版本在预演里「和自己竞争」。

## 验收

```bash
npm test
```

- [ ] `GET /api/health` 返回 `ok: true`，初始活动列表含「通用引导」，草稿保存返回 `201` 且重启服务后可查回。
- [ ] 无密钥返回 `401`，审核员写接口返回 `403`，使用未审核素材 `draft-sale` 或结束早于开始返回校验错误。
- [ ] `npm test` 全部通过：版本边界（`2.10.0` vs `2.5.0`）、半开排期边界与六人预演结果与上表一致。
- [ ] 将优先级改为 `10` 调 `POST /api/preview`，响应 `conflicts` 标出与通用引导存在同优先级排期冲突。

参考源码：[compose.yaml](/blog/ai-ops-workshop/compose.yaml) · [db.mjs](/blog/ai-ops-workshop/db.mjs) · [fixtures.mjs](/blog/ai-ops-workshop/fixtures.mjs) · [rules.mjs](/blog/ai-ops-workshop/rules.mjs) · [rules.test.mjs](/blog/ai-ops-workshop/rules.test.mjs)

[下一篇 · 后端 02：双角色状态机、修订号与 MySQL 投放位锁](/blog/posts/ai-ops-workshop-be-02-workflow-and-locking/)
