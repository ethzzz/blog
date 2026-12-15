---
title: '前端 01 · React + Vite 请求层、鉴权门禁与查询表单'
published: 2026-12-01T09:20:00+08:00
updated: 2026-12-15T20:55:00+08:00
description: '从零搭起排障工作台前端工程：用 Vite 相对路径打包兼容根路径与子路径部署，实现统一 API 契约层、401 密钥解锁门禁与支持条件覆盖的排查表单。'
tags: [前端, React, TypeScript, Vite, AI应用]
category: AI日志排障实战
draft: false
---

> [!NOTE]
> [项目总览](/blog/posts/ai-log-workshop-00-overview/) · [下一篇：前端 02 诊断报告与证据时间线](/blog/posts/ai-log-workshop-fe-02-report-and-timeline/) · [对应后端 01](/blog/posts/ai-log-workshop-be-01-setup-and-sources/) · [项目合集](/blog/ai-log-workshop/)

前端系列只关心浏览器这一侧的工程与交互：如何不硬编码部署前缀就同时跑通本地开发与线上子路径，如何用最小状态管理完鉴权门禁和查询条件覆盖，以及如何把后端的排障编排过程诚实地呈现给排查人。

### 前端文件地图

| 文件 | 职责 |
| --- | --- |
| `ui/vite.config.ts` | `base: "./"` 相对资源构建与本地开发 `/api` 反向代理 |
| `ui/index.html`、`ui/tsconfig.json` | 挂载入口与严格 TypeScript 编译配置 |
| `ui/src/main.tsx` | 类型契约、`api()` 请求封装、解锁表单、排查表单与三栏结果视图 |
| `ui/src/styles.css` | 工作台栅格布局、状态色阶、窄屏堆叠与聚焦高亮样式 |

## 1. 本地开发与子路径部署的统一打包配置

很多独立工具站本地开发跑在 `http://127.0.0.1:5173/`，上线时又挂在 `https://haolo.cloud/ai-log-workbench/` 子路径下。如果把接口路径写死成 `/api/...` 或静态资源写死在根路径，打包产物换一个挂载路径就会 404。

工作台用两处配合彻底解决路径耦合：

1. **构建配置使用相对基准**：`ui/vite.config.ts` 设置 `base: "./"`，同时在本地开发时把 `/api` 代理到 Spring Boot 的 `8080` 端口。 [Vite 相对路径部署](https://vite.dev/guide/build#relative-base)

```ts
import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  css: { postcss: { plugins: [] } },
  server: {
    proxy: { "/api": "http://127.0.0.1:8080" },
  },
});
```

2. **请求路径锚定 `document.baseURI`**：`api()` 函数用 `new URL("./api/" + route, document.baseURI)` 拼接请求地址，并显式设置 `cache: "no-store"` 避免浏览器缓存排障结果。无论页面打开在 `/` 还是 `/ai-log-workbench/`，发出的请求都会自动对齐当前挂载目录。

## 2. 按契约建模前后端 TypeScript 类型

把总览定好的 JSON 契约直接映射成 `ui/src/main.tsx` 顶部的核心类型，所有 UI 渲染都以类型为边界，不靠猜测字段名：

- **`Metadata`**：承载 `environment`、`mode`（`"demo" | "local" | "loki"`）、`modelConfigured`、`referenceTime`、`services: string[]`。前端据此决定是否展示演练时钟与快捷样例按钮，并用服务端下发的白名单动态渲染「服务」下拉框。
- **`Scope` & `LogEntry`**：描述每一轮查询实际执行的筛选范围和单条脱敏日志。
- **`Investigation`**：承载 `modelStatus`（`"used" | "fallback" | "disabled"`）、查询轨迹 `steps`、合并时间线 `logs` 与诊断结论 `finding`。

请求错误统一包装为携带 HTTP 状态码的 `ApiError`：

```ts
class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}
```

当 `response.ok` 为假或响应体不是合法 JSON 时，优先透出后端提供的 `body?.detail`，否则落回统一的兜底提示。

## 3. 首屏探测与内存态访问密钥门禁

工作台支持「公开演练免登录」与「私有实例需密钥」两种模式，但前端代码**不需要用环境变量开关写死分支**，而是由首屏 `useEffect` 主动探测 `./api/metadata`：

1. 如果返回 `200`，直接写入 `metadata`；若 `data.mode === "demo"`，自动预填第一条演练问题，让访客点一下按钮就能看到完整链路。
2. 如果捕获到 `ApiError` 且 `status === 401`，将 `locked` 置为 `true`，渲染密码输入框构成的解锁表单。
3. 用户提交密钥后，前端用该密钥重新请求 `./api/metadata`。校验通过才将密钥存入 React 组件内存状态 `token`，并立即清空表单输入框 `keyInput`；**不写入 `localStorage` 或 `Cookie`**，关闭标签页即失效。

## 4. 查询表单、条件覆盖与防重复提交

排查表单围绕一个核心体验设计：**自然语言兜底，显式筛选优先**。

- **默认留空即交由后端识别**：`service` 与 `minutes` 下拉框默认值为空字符串（显示「从描述识别」），提交时将 `minutes` 转换为 `minutes ? Number(minutes) : null`，与后端契约严格对齐。
- **快捷演练按钮同步重置覆盖项**：点击「订单接口 502」「按请求 ID 查」「只有网关日志」三个样例按钮时，除替换 `question` 外还会把 `service` 和 `minutes` 重置为空，避免上一轮手选的覆盖条件污染新样例。
- **提交期清理旧态与按钮互斥**：发起 `investigate` 前先校验 `metadata` 已加载、非 `busy` 且 `question.trim()` 非空；进入请求后立即清空旧的 `error`、`result` 和 `selected` 选中行，禁用提交与样例按钮，直到 `finally` 恢复，防止旧报告与新排查混在一起误导判断。

## 验收

- [ ] 本地同时运行 Spring Boot（`:8080`）与 `npm run dev`（`ui/`），确认 Vite 正常代理 `/api/metadata` 与 `/api/investigations`。
- [ ] `npm run build` 后将 `dist/` 挂载到子路径下访问，HTML、JS、CSS 与 `./api/*` 请求全部走同一子路径且无 404。
- [ ] 私有模式下首屏收到 401 时自动切入解锁表单，输入错误密钥提示错误且不解锁，输入正确密钥后立即加载授权服务列表。
- [ ] 提交排查时按钮进入「正在查询…」禁用态，切换演练样例会同步重置服务与时间覆盖下拉框。

[下一篇 · 前端 02：查询轨迹、诊断报告与可定位证据时间线](/blog/posts/ai-log-workshop-fe-02-report-and-timeline/)
