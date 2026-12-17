---
title: '后端 01 · 零依赖 TS 底座、SQLite 迁移、密钥加密与多角色会话'
published: 2026-12-17T13:20:00+08:00
description: '拆解模型网关后端基础设施：用 Node.js 24 原生 TS 做到零第三方运行时依赖，落地 SQLite 版本化迁移、AES-256-GCM + AAD 凭据加密，以及三角色令牌与独立域名 Cookie 会话。'
tags: [后端, 模型网关, Node.js, SQLite, 安全, TypeScript]
category: 模型网关实战
draft: false
---

> [!NOTE]
> [项目总览](/blog/posts/model-gateway-00-overview/) · [下一篇：后端 02 多协议代理与智能调度](/blog/posts/model-gateway-be-02-proxy-and-smart-routing/) · [对应前端 01](/blog/posts/model-gateway-fe-01-console-and-contracts/) · [项目合集](/blog/model-gateway/)

模型网关直接托管着团队所有上游大模型的 API Key 和下游项目的访问密钥，属于高敏基础设施。后端第一篇先把底座、存储演进、加密边界和身份权限四件事做硬。

### 后端底座文件地图

| 文件 | 职责 |
| --- | --- |
| `main.ts`、`server/config.ts`、`server/core.ts` | 进程入口、环境变量校验、领域常量、统一 `HttpError` 与通用输入校验 |
| `server/db/index.ts`、`server/db/migrations.ts` | SQLite 连接初始化、WAL 模式与 `PRAGMA user_version` 版本化增量迁移 |
| `server/crypto.ts` | SHA-256 摘要、原子创建 `0600` 本地密钥文件、AES-256-GCM + AAD 加解密 |
| `server/auth/accounts.ts`、`admin-sessions.ts` | 三角色独立管理员令牌签发/停用、范围校验与独立 HTTPS 域名 8 小时 Cookie 会话 |
| `server/admin-contract.ts` | 前后端共享的管理端请求与响应契约类型定义 |

## 1. 零第三方运行时依赖的 Node.js 24 TS 底座

检查 `package.json` 的 `dependencies` 会发现只有 `react` 和 `react-dom`（供前端构建使用），**后端运行时零第三方包**。这依赖 Node.js 24 的三项原生能力：
- **原生 TypeScript 执行**：后端使用显式 `.ts` 扩展名、`import type` 与可擦除类型语法，开发与容器内直接 `node main.ts` 启动，省去后端编译产物同步问题；开发期靠 `tsc --noEmit` 跑严格全量类型检查。
- **内置 `node:sqlite` + `node:http` + `node:crypto`**：网关单实例体量不需要单独部署 MySQL/Redis 即可开箱运行，也避免把庞大的依赖树带进安全敏感的网关进程。
- **内置 `node:test`**：单元、契约和端到端集成测试全部零框架依赖跑通。

## 2. SQLite 版本化迁移（`PRAGMA user_version`）

模型网关从最初的基础代理演进到监控、成本账本、配置审计和多角色账号，数据库表结构历经十余次升级。与其在外部维护迁移表或手工执行 SQL，网关直接利用 SQLite 内置的整数头部字段 `PRAGMA user_version` 管理演进：

1. 启动时读取当前 `user_version`；
2. 按版本号顺序（`v1 → v2 → ... → v14+`）在独立事务内执行尚未应用的迁移步骤，并推进 `PRAGMA user_version`；
3. 任意一步迁移失败整笔回滚，避免数据库停在「表建了一半、列没加上」的脏状态；
4. 升级后新表（例如 v13 起的按目标成本归属表、v14 起的配置审计表）从升级点起平稳累加，不破坏既有实例的历史数据。

## 3. AES-256-GCM + AAD 凭据加密与密钥边界

上游供应商 API Key 需要明文发给上游，因此必须可逆加密存储；而下游项目密钥与管理员令牌只需要校验真伪，绝不应存明文。网关将两类凭据严格分层：

- **不可逆凭据（项目密钥、管理员令牌）**：仅在创建或轮换瞬间展示一次完整密钥，数据库只存 SHA-256 摘要。停用、删除或轮换后直接清除或替换摘要，旧密钥立刻失效。
- **可逆凭据（供应商 API Key）**：在 `server/crypto.ts` 中采用 AES-256-GCM 认证加密，并强制传入 **AAD（Additional Authenticated Data）** 将密文绑定到具体的业务实体上下文：

```ts
export function encryptSecret(key: Buffer, plaintext: string, aad: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad));
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
}
```

每条加密记录都生成独立的 12 字节随机 IV，拼接 16 字节认证标签与密文；即便有人直接改库把供应商 A 的密文复制到供应商 B 的记录里，也会因 AAD 不匹配在解密阶段直接失败。

首次本地启动时，若未通过环境变量注入 `GATEWAY_MASTER_KEY` 和 `GATEWAY_ADMIN_TOKEN`，`localSecret()` 用 `{ flag: "wx", mode: 0o600 }` 原子创建密钥文件，既防止并发竞态覆盖已有密钥，又收紧文件权限。生产环境则建议由外部密钥管理服务经环境变量注入，使主密钥与数据库文件物理分离。

## 4. 三角色独立管理员令牌与独立域名会话

原始根令牌 `@root` 适合冷启动，但多人协作下存在两个问题：所有操作都记在同一个共享令牌头上分不清是谁改的，且无法把某个业务项目的成本看板只开放给该项目负责人。

`server/auth/accounts.ts` 引入可随时停用的实名独立令牌，划分三个清晰角色：

| 角色 | 作用域 | 允许能力 | 限制 |
| --- | --- | --- | --- |
| `@root`（原始管理员） | 全局 | 全部配置、审计、签发与停用管理员账号 | 共享根令牌，日常建议少用 |
| `admin` | 全局（`projectId = null`） | 全部项目与网关配置、审计查看 | 不可管理管理员账号 |
| `operator`（预算运维） | 单个 `projectId` | 查看授权项目用量/成本，修改该项目金额预算与达额拦截 | 不可看其他项目、不可改路由与供应商 |
| `viewer`（项目只读） | 单个 `projectId` | 只读查看授权项目的用量、成本与预算 | 任何写操作全部 403 |

几处细致的安全实现：
- **令牌格式与前缀隔离**：签发 `admin_` 加 32 字节 `base64url` 随机串，受限角色摘要落库时带 `scoped:` 前缀；停用时执行 `UPDATE admin_accounts SET active=0, hash=NULL`，立断所有新请求并失效关联会话。
- **范围不可原地热改**：`access(store, identity)` 每次请求实时校验账号激活态与目标项目是否存在；删除项目会自动停用其下受限账号，账号名称永久不可复用，确保历史审计归属不会错位。
- **独立域名 Cookie 会话**：配置 `GATEWAY_ADMIN_SESSION_ORIGIN` 后，管理员首次用令牌换取 8 小时 `HttpOnly` Cookie 会话，仅在专用管理域名有效，退出登录、超时或进程重启立即清除，同时强制要求管理端写请求携带自定义头 `X-Model-Gateway-Console: 1` 抵御 CSRF。

## 验收

- [ ] Node.js 24 下执行 `npm run typecheck` 与 `npm test`，确认 `migrations.test.ts` 覆盖从空白库到最新版本迁移无报错。
- [ ] 检查 SQLite 数据库中的供应商表与管理员账号表，确认无明文 API Key 与明文管理员令牌。
- [ ] 分别签发 `viewer` 与 `operator` 令牌，验证跨项目查询返回 403、`viewer` 修改预算返回 403、停用令牌后原会话与 Bearer 请求立即 401。
- [ ] 在独立管理域名模式下，不带 `X-Model-Gateway-Console: 1` 发起写请求被拒绝。

[下一篇 · 后端 02：多协议代理、SSE 透传、故障冷却与智能自动调度](/blog/posts/model-gateway-be-02-proxy-and-smart-routing/)
