---
title: '前端 01 · 运营工作台骨架、双角色门禁与脏状态表单'
published: 2026-11-28T09:20:00+08:00
updated: 2026-12-15T20:58:00+08:00
description: '拆解零构建原生 ES Module 运营后台前端：用单飞锁管住异步操作，按角色与活动状态动态切换表单权限与动作按钮，并做好脏表单拦截和 409 冲突恢复。'
tags: [前端, JavaScript, 运营后台, 状态管理, 表单]
category: AI运营投放实战
draft: false
---

> [!NOTE]
> [项目总览](/blog/posts/ai-ops-workshop-00-overview/) · [下一篇：前端 02 预演对比与 AI 审计交互](/blog/posts/ai-ops-workshop-fe-02-preview-ai-and-audit/) · [对应后端 01](/blog/posts/ai-ops-workshop-be-01-schema-and-rules/) · [项目合集](/blog/ai-ops-workshop/)

这套运营后台刻意采用原生 HTML + ES Module（`index.html`、`styles.css`、`app.mjs`），没有打包黑盒，打开浏览器 DevTools 就能一步步看到每个 DOM 状态怎么与后端接口对应。前端第一篇聚焦工作台基础骨架：请求与单飞锁、双角色内存态门禁、表单序列化以及脏状态与修订号同步。

### 前端文件地图

| 文件 | 职责 |
| --- | --- |
| `index.html` | 登录表单、活动选择器、配置表单、AI 助手区、预演结果表、模拟客户端与审计面板 |
| `styles.css` | 后台多区卡片布局、禁用态与状态提示样式 |
| `app.mjs` | 全部内存态状态管理、`action()` 并发锁、`api()` 请求层、角色权限渲染与交互闭环 |

## 1. 统一请求封装与单飞执行锁 `action(run)`

后台表单最容易出现「用户连点两次提交，发出两条写请求触发竞态或重复报错」。`app.mjs` 在最顶层用不到 20 行代码立起两道统一保护：

1. **`api(path, method, payload, token)`**：统一注入 `Authorization: Bearer` 与 `Content-Type: application/json`，解析后端 JSON 响应；一旦 `!response.ok`，优先抛出后端业务错误码 `result.code`（例如 `STALE_REVISION`、`SAME_PRIORITY_WINDOW_CONFLICT`），让状态条直接展示可排查的错误原因。
2. **单飞锁 `action(run)`**：所有按钮点击和表单提交都经 `action()` 包装：

```js
function action(run) {
  return async (event) => {
    event?.preventDefault();
    if (working) return;
    working = true;
    $("status").textContent = "处理中…";
    try {
      $("status").textContent = await run() ?? "";
    } catch (error) {
      $("status").textContent = error.message;
    } finally {
      working = false;
    }
  };
}
```

任何时刻全局最多只有一条异步操作在执行，既避免了连点重入，也把加载提示和异常展示收口到同一个状态栏。

## 2. 内存态登录与元数据驱动初始化

登录表单提交时，前端先把用户输入的密钥 `supplied` 作为临时参数发给 `GET /api/catalog` 校验。只有接口返回成功，才把密钥存入模块级变量 `key` 并立刻清空密码框 `$("secret").value = ""`——密钥不进 `localStorage`，切换 `operator-local` 与 `reviewer-local` 只需重新输入密钥即可无刷新切换身份。

拿到 `catalog` 后，表单里所有受控选项都由服务端元数据动态渲染，避免前后端枚举漂移：
- 素材下拉框只填充 `catalog.materials.filter((item) => item.approved)`，从 UI 源头过滤未审核素材；
- 机型多选框填充 `catalog.models`，模拟客户端用户下拉框填充 `catalog.audience`；
- 预演时间框自动填入 `catalog.demoTime`，随后调用 `refresh()` 拉取活动列表并显示 `#workspace`。

## 3. 表单序列化 `read()` 与回填 `fill()`

表单与 JSON 契约之间的类型对齐集中在 `read()` 与 `fill()` 两个对称函数：

- **非编辑态直接读只读快照**：`read()` 第一行判断 `if (!editable()) return selected?.config ?? catalog.demo`。因为被禁用（`disabled`）的 HTML 表单控件不会出现在 `new FormData(form)` 里，这样审核员查看只读活动并点击「预演」时，拿到的依然是完整的冻结配置，而不是一堆 `null`。
- **精确类型转换**：`minAppVersion` 保持字符串（防止 `"2.10.0"` 被误转成数字），`models` 用 `data.getAll("models")` 读取多选数组，`activatedOnly` / `unguidedOnly` 用 `data.has(...)` 转布尔值，`priority` 转 `Number(...)`。
- **对称回填 `fill(values)`**：按控件类型分别处理多选 `HTMLSelectElement`、复选框 `checked` 与普通输入框 `value`，既服务于切换活动回填，也服务于后面一键应用 AI `proposal.patch`。

## 4. 角色×状态驱动的按钮矩阵与脏表单拦截

界面上的可编辑性与流转按钮严格由 `catalog.role` 与 `selected?.status` 两个变量推导，避免出现「能点但后端一定 403」的假按钮：

```js
function editable() {
  return catalog.role === "operator" && (!selected || selected.status === "draft");
}
```

`showActions()` 根据角色与状态动态生成流转按钮：
- 运营员 + `draft` → 「提交审核（`submit`）」
- 审核员 + `in_review` → 「退回（`return`）」「发布（`publish`）」
- 审核员 + `published`（且不是兜底 `baseline`） → 「下线（`offline`）」

同时对所有表单控件执行 `input.disabled = !editable()`，并仅向运营员开放 AI 助手按钮。

两条细节守住数据一致性：
1. **脏表单拦截**：监听 `$("config").oninput = () => { formChanged = true; }`。运营员修改表单但尚未保存就点「提交审核」时，前端直接抛出「请先保存当前表单中的修改」，防止提交出去的还是旧版本。
2. **修订号同步与 `409` 恢复**：保存与流转请求都带上 `selected.revision`，成功后立即 `await refresh(result.id)` 拉取最新列表、修订号与审计历史并重置 `formChanged = false`。若多窗口操作触发 `409 STALE_REVISION`，状态栏提示错误码，点击「刷新」按钮即可拉回服务端最新状态再做决策。

## 验收

- [ ] 用 `operator-local` 登录新建草稿并保存，状态栏显示「草稿已保存」，修订号变为 1；刷新页面重新登录后可从下拉框找回。
- [ ] 修改草稿任意字段不点保存直接点「提交审核」，前端拦下并提示先保存；保存后再提交成功。
- [ ] 切换 `reviewer-local` 登录后，所有配置输入框自动禁用、AI 助手禁用，待审活动只展示「退回」与「发布」按钮。
- [ ] 审核员在只读状态下点击「预演」，`read()` 仍能正确传出完整活动配置而非空表单。

参考源码：[index.html](/blog/ai-ops-workshop/index.html) · [app.mjs](/blog/ai-ops-workshop/app.mjs)

[下一篇 · 前端 02：六人预演对比、AI 建议应用与审计回溯交互](/blog/posts/ai-ops-workshop-fe-02-preview-ai-and-audit/)
