---
title: '前端 01 · React 19 控制台骨架、共享契约客户端与多角色视图隔离'
published: 2026-12-17T13:40:00+08:00
description: '拆解模型网关 React 19 + Vite 8 控制台底座：直接复用后端共享 TS 契约并叠加运行时响应校验，实现 CSRF 防护、401 会话过期统一回收、并发刷新防竞态与受限角色视图硬收口。'
tags: [前端, 模型网关, React, TypeScript, Vite, 架构]
category: 模型网关实战
draft: false
---

> [!NOTE]
> [项目总览](/blog/posts/model-gateway-00-overview/) · [下一篇：前端 02 路由预览、成本与审计面](/blog/posts/model-gateway-fe-02-routing-cost-and-audit-ui/) · [对应后端 01](/blog/posts/model-gateway-be-01-foundation-and-auth/) · [项目合集](/blog/model-gateway/)

模型网关管理台有 10 个核心业务模块，却依然保持极简、零 UI 重框架依赖的工程体量（只装 `react` 和 `react-dom`）。前端第一篇拆解它的底座设计：**如何用一套零代码生成的共享契约管住 26 个管理接口、怎样防止慢响应覆盖新状态，以及如何把三角色权限干净地落到视图层**。

### 前端底座文件地图

| 文件 | 职责 |
| --- | --- |
| `src/main.tsx`、`src/app/App.tsx` | 启动入口、自动探测独立域名 Cookie 会话、登录态与过期回收 |
| `src/app/Console.tsx`、`ConsoleLayout.tsx`、`ConsoleDialogs.tsx` | 全局 `state`、Hash 视图路由、统一弹窗编排、受限角色视图锁定与 Toast 通知 |
| `src/shared/adminClient.ts`、`gatewayApi.ts` | 强类型管理端请求客户端、CSRF 自定义头与 401 统一触发 `expire()` |
| `src/shared/adminResponse.ts` | 零依赖运行时响应结构校验器，与 `AdminResponses` 键值一一对应 |
| `src/shared/ui/` | 自研轻量按钮、弹窗、表单与内容容器基础组件 |

## 1. 零代码生成共享契约 + 运行时响应校验

前后端同仓 TypeScript 最大的红利不是少写几个 `interface`，而是把「接口改了字段、前端编译期立刻红灯、运行期还能兜住脏 JSON」串成闭环。

在 `server/admin-contract.ts` 里，每个管理端响应直接由后端真实 `Store` 返回类型推导而成（如 `costs: ReturnType<Store["costs"]["report"]>`），请求工厂 `api.*` 返回带响应键名 `key: K` 的 `AdminCall<K>`。前端 `src/shared/adminClient.ts` 直接消费这份类型：

```ts
export interface Request {
  <K extends ResponseKey>(operation: AdminCall<K>, options?: Options): Promise<AdminResponses[K]>;
  (path: "/playground", options: RawOptions): Promise<Response>;
}
```

这里有四处非常扎实的工程设计：
1. **编译期 + 运行期双保险**：`adminClient` 拿到响应后并不直接 `return await response.json()` 强转，而是交给 `readAdminResponse(response, operation.key)`。`adminResponse.ts` 针对每个 `ResponseKey` 编写了极轻量的结构断言（校验关键数组、数字安全整数范围、嵌套对象字段），即便反代配置错位返回了异常 JSON 或代理错误页，前端也会立刻报明确的契约异常，而不是在深层 JSX 里炸出 `Cannot read properties of undefined`。
2. **双模式同源鉴权 + CSRF 防线**：同时支持独立域名 Cookie 会话（`credentials: "same-origin"`）和传统 Bearer 令牌（内存态持有，不落 `localStorage`），并给每一个请求强制附带 `X-Model-Gateway-Console: 1` 自定义头，拦住跨站表单/简单请求伪造。
3. **相对基准 URL 兼容子路径**：请求路径通过 `new URL("admin" + path, gatewayRoot)` 拼接，确保控制台部署在根路径 `/` 或子路径 `/ai-gateway/` 时无需重新硬编码路径。
4. **401 全局过期回收**：只要任意接口收到 `401`，客户端自动触发 `expire?.()` 切回登录页并清理内存状态，避免用户在过期会话下对着一排失败弹窗手忙脚乱。

## 2. `Console.tsx` 的并发刷新防竞态与弹窗编排

打开 `src/app/Console.tsx`，整个管理台的顶层状态非常克制，只有五个核心状态：`state`（全局网关快照）、`view`（当前 Hash 页签）、`dialog`（单一全局弹窗状态机）、`feedback`（3.5 秒自动消隐的提示条）以及跨页签保活的 `playgroundWorkspace`（切到别页再切回调试台不丢多轮对话草稿）。

两条细节值得直接复用：
- **递增序号防并发 `refresh()` 乱序覆盖**：用户连续保存并手动点刷新时，先发出的慢请求可能比后发出的快请求晚回来。`Console` 用 `refreshCount` ref 守住顺序：

```ts
async function refresh() {
  const id = ++refreshCount.current;
  const updated = await request(api.state());
  if (id === refreshCount.current) setState(updated);
}
```

- **单弹窗状态机 + `key={dialog.kind}` 自动重置**：所有新建/编辑供应商、路由、项目密钥、拓扑导入弹窗统一收口在 `ConsoleDialogs.tsx`，同一时间只存在一个活跃弹窗；挂载 `<ConsoleDialogs key={dialog.kind} ... />` 保证切换不同类型弹窗时内部表单状态自然干净重建，杜绝脏值串台。

## 3. 受限角色的视图硬收口（`viewer` / `operator` / `admin`）

后端 01 已经用 `access()` 在接口层守住了三角色权限边界；前端侧的职责是让受限角色一进来就只看到自己有权操作的界面，且不会因为手动改 URL Hash 看到报错空壳：

- `state.scope` 存在时（即当前为单项目 `viewer` 或 `operator` 令牌）：
  1. `Console.tsx` 强制锁定 `const activeView = state.scope ? "costs" : view;`——哪怕手动把地址栏改去 `#providers` 或 `#routes`，渲染层也始终收口到成本与预算视图；
  2. 同步屏蔽全局管理弹窗（`dialog && !state.scope`），导航栏隐藏无关入口；
  3. 在 `CostsPage` 内进一步按 `state.scope.role === "operator"` 区分是否展示金额预算编辑与拦截开关，而 `viewer` 只见只读看板；
  4. 在「配置审计」页，只有后端返回 `accounts !== null`（即 `@root` 原始管理员）时才渲染「独立管理员」签发与停用面板，普通 `admin` 只看审计流，不出现必然 403 的入口。

## 4. 开发期代理与构建期环境注入

本地开发时启动后端（`:4178`）后运行 `npm run dev`（`:5173`），Vite 自动将 `/admin/`、`/v1/`、`/healthz` 转发给 `GATEWAY_DEV_TARGET`（默认 `http://127.0.0.1:4178`）。

当生产环境采用「独立域名部署管理台 + 主站子路径暴露项目 API」时，只需在构建前端时注入 `VITE_GATEWAY_PROJECT_API_URL=https://api.example.com/ai-gateway/v1`，控制台里展示的 Python / cURL 接入代码片段就会自动指向真实的业务 API 地址，而管理台自身接口依然走独立管理域名。

## 验收

- [ ] 启动本地网关与 `npm run dev`，打开 `:5173` 核对 `/admin/state` 请求携带 `X-Model-Gateway-Console: 1` 且成功渲染概览页。
- [ ] 在 `server/admin-contract.ts` 故意改一个字段名，运行 `npm run typecheck` 验证前端消费处立刻报错。
- [ ] 使用单项目 `viewer` 令牌登录，手动把地址栏 Hash 改为 `#providers` 或 `#audit`，验证界面仍稳定停留在受限的成本只读视图且无报错。
- [ ] 停用当前管理员令牌或重启网关清除 Cookie 会话后，在界面触发任意操作，验证前端自动回落到登录页。

[下一篇 · 前端 02：路由策略实时预览、成本异常看板与配置差异审计交互](/blog/posts/model-gateway-fe-02-routing-cost-and-audit-ui/)
