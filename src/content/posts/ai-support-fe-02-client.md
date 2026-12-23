---
title: "前端 02 · 封装三端共享的请求与错误处理"
published: 2026-12-23T21:14:00+08:00
description: "从票据类型到请求头、角色口令与超时，为普通 JSON 和流式请求保留各自的消费方式。"
tags: [项目实战, AI全栈, React, TypeScript]
category: AI电商智能客服实战
draft: false
---

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

部署地址是 `/ai-support/`，而本地调试地址是根目录。直接 fetch 绝对路径 /api/desk，线上请求就会发给另一个服务。先把 URL 和请求头集中在 `ui/src/api.ts`。

## 让请求跟随当前页面目录

```ts
export const space = localStorage.getItem("qiji.space") || crypto.randomUUID();
localStorage.setItem("qiji.space", space);
const secrets: Partial<Record<Role, string>> = {};
export function secret(role: Role, key: string) {
  secrets[role] = key;
}
export function url(path: string) {
  return new URL("./api/" + path, document.baseURI);
}
```

相对 URL 根据 document.baseURI 计算。访问带井号的管理员页面也能得到相同的 API 路径。角色口令只在当前页面内存按角色保存，刷新私有体验时要重新输入。客户端没有模型供应商密钥。

## 统一网络错误与业务错误

```ts
async function request(
  path: string,
  role: Role,
  buyer: string,
  body?: unknown,
) {
  const res = await fetch(url(path), {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      "X-Workspace": space,
      "X-Role": role,
      "X-Buyer": buyer,
      "X-Access-Key": secrets[role] || "",
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
    signal: AbortSignal.timeout(65000),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "服务连接失败，请稍后重试");
  }
  return res;
}
```

请求体存在时走 POST。读请求关闭 HTTP 缓存，交给 TanStack Query 管理。服务端拒绝时优先取 detail；反向代理返回非 JSON 错误页时给用户统一提示。65 秒超时为服务端的 60 秒事件流留出余量。

返回 Response 让上层自己决定消费方式。普通 `api<T>` 解析 JSON，聊天的 sendChat 直接拿 body 读事件。TypeScript 泛型能约束调用方，无法在运行时验证第三方输入，扩展外部接口时要补数据校验。

## 做一次对照验证

浏览器网络面板中打开消费者的 desk 请求，检查工作区 UUID 和 buyer 头。林夏的 tickets 长度应为 4，切到管理员后同一空间是 24。提交一次申请，确认请求体只有动作、单号、原因等参数，金额仍来自后端工单。若返回 401，检查对应角色口令，若返回 429，稍后再试，避免自动连续重放写操作。

---

[上一篇](/blog/posts/ai-support-fe-01-shell/) · [回到三端实战目录](/blog/ai-support/) · [下一篇](/blog/posts/ai-support-fe-03-sync/)
