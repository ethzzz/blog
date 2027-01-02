---
title: "部署 02 · 把三端发布到 HTTPS 子路径并完成验收"
published: 2026-12-23T21:24:00+08:00
updated: 2027-01-02T21:30:00+08:00
description: "处理路径尾斜杠、WebSocket 升级、SSE 缓冲，使用同一套脚本对比本地和公网。"
tags: [项目实战, AI全栈, Docker, Nginx]
category: AI电商智能客服实战
draft: false
---

> [!TIP]
> **教材学习卡 · 智能客服三端上线与终局验收**
> - **前置依赖**：已完成后端 01–12、前端 01–10 与 [部署 01](/blog/posts/ai-support-ops-01-docker/)。
> - **核心目标**：打通 HTTPS 子路径下的静态资源、SSE 零缓冲与 WebSocket 升级，并用自动化脚本 + 业务四步法完成本地与公网双端一致性回归。
> - **理论对照**：[③ 06 C 端 Agent 实践](/blog/posts/agent-fullstack-roadmap-06-c-end-agent-practice/) · [③ 14 Agent 安全与模型运维](/blog/posts/agent-fullstack-roadmap-14-agent-security-and-model-ops/)

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

根路径下能问答，换到 HTTPS 子目录却出现首屏空白、进度一次性冒出或只能手动刷新。把这三种现象分开看，分别对应资源定位、流式传输和 WebSocket 升级。

## 配置子路径代理

应用默认监听主机回环地址 8798。将 `ops/nginx.conf` 放入已有 HTTPS 虚拟主机的 server 块，先确认路径和端口未被占用。若 Nginx 也运行在独立容器中，需要把目标改为它能访问的应用服务地址。

```nginx
location = /ai-support {
    return 308 /ai-support/;
}
location ^~ /ai-support/ {
    client_max_body_size 16k;
    proxy_pass http://127.0.0.1:8798/;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_buffering off;
    proxy_read_timeout 75s;
    gzip on;
    gzip_types application/javascript text/css application/json;
    add_header Cache-Control "no-store" always;
    add_header X-Content-Type-Options nosniff always;
    add_header X-Frame-Options DENY always;
}
```

入口无尾斜杠时重定向，确保相对路径计算正确。proxy_pass 末尾的斜杠让上游收到 /api/chat。HTTP/1.1 与 Upgrade 支持长连接，关闭缓冲让进度及时到达。先备份站点配置，执行 `nginx -t` 通过后再平滑重载。

## 从客户端验证

在默认规则演练环境、Node 24 下，先跑本机，再跑自己部署的地址。脚本会创建独立的模拟工作区并修改其中的数据。下面第二条指向本项目的公开演练站。

```bash
node smoke.mjs http://127.0.0.1:8798/
node smoke.mjs https://haolo.cloud/ai-support/
```

```js
const wsUrl = new URL("api/events", root);
wsUrl.protocol = root.protocol === "https:" ? "wss:" : "ws:";
const socket = new WebSocket(wsUrl);
let changed = 0;
socket.onmessage = (e) => {
  if (e.data === "refresh") changed++;
};
await new Promise((ok, fail) => {
  const timer = setTimeout(() => fail(Error("WebSocket timeout")), 12000);
  socket.onopen = () => {
    socket.send(space);
    clearTimeout(timer);
    ok();
  };
  socket.onerror = () => fail(Error("WebSocket error"));
});
```

握手成功还要收到 refresh。脚本还会检查 SSE、角色限制、备注、审核冲突、异步到账、评分、发货和知识更新。私有模式请先用后端第七篇的模拟网关步骤验证口令和工具回填。

## 交付前按业务走一遍

| 检查 | 成功表现 | 失败时先看 |
| --- | --- | --- |
| 买家查物流 | 回复与详情都是上海 | 消息与票据单号 |
| 客服接管 | 同一会话进入人工接待 | WS 帧与工作区 |
| 管理员通过 | 先通过，最终一次到账 | refund_jobs、RabbitMQ |
| 买家评价 | 管理页评分同步 | desk 查询和缓存键 |

公开演练仅适合虚构订单。用于真实商店之前需要接入登录、店铺权限、操作审计及支付对账。部署变更时先保留旧镜像和配置，若健康检查或长连接失败，恢复原代理与上个应用版本，保留数据卷用于排查。

## C 端智能客服上线最容易踩的两个反例

- **反例 1 · 把退款执行工具直接开放给大模型调用**：一旦买家在对话里诱导「我赶时间直接给我全额退吧」，让 LLM 直接触发资金流转就是生产事故。本项目将 AI 严格限定在**只读查询 + 回复建议**，而真正改钱的状态链（买家显式确认 → 管理员审核 → Outbox 事务 + RabbitMQ 幂等消费）完全不依赖大模型是否在线。
- **反例 2 · Nginx 漏配 `proxy_buffering off` 或 `Upgrade/Connection`**：本地 `8798` 跑得丝滑，一上 HTTPS 子路径就变成进度条卡住最后一口气吐完（SSE 被缓存），或者客服端必须手动 F5 才能看到新消息（WebSocket 升级头被吞）。上线后务必在浏览器 Network 面板同时确认 `EventStream` 与 `101 Switching Protocols`。

## 三端端到端交付验收清单

- [ ] **子路径资源与重定向正确**：访问无尾斜杠 `/ai-support` 精确返回 `308` 到 `/ai-support/`，静态资源相对路径无 404 白屏。
- [ ] **SSE 流式进度实时到达**：买家提问后流式进度逐帧渲染，Nginx 代理层未缓冲攒包。
- [ ] **WebSocket 双向刷新在线**：客户端连上 `wss://.../api/events` 成功握手并收到 `refresh` 信号，客服端与管理端无需手动刷新。
- [ ] **查单与知识库只读边界**：买家查询 `QJ23454` 物流准确显示上海节点；AI 回复只给依据，不凭空承诺派送时间，也不越权创建退款单。
- [ ] **人机无缝接管与内部备注隔离**：客服接管会话后 AI 自动静默，客服保存的内部备注仅处理端可见、买家端严格不可见。
- [ ] **退款审批冲突保护**：两个管理标签页同时操作同一笔待审售后时，乐观锁/状态机防止重复审批与重复入队。
- [ ] **Outbox + RabbitMQ 一次到账**：审核通过后经异步队列完成最终一致的模拟到账，重复投递消费保持幂等不双退。
- [ ] **评价闭环与缓存刷新**：退款完成后买家可打分，管理页评分立即同步且无旧缓存脏读。
- [ ] **本地与公网脚本双通过**：`node smoke.mjs http://127.0.0.1:8798/` 与公网地址运行全部断言通过。
- [ ] **生产上线前置清点**：对照 [③ 06 C 端 Agent 实践](/blog/posts/agent-fullstack-roadmap-06-c-end-agent-practice/) 与 [③ 14 Agent 安全与模型运维](/blog/posts/agent-fullstack-roadmap-14-agent-security-and-model-ops/)，明确接入真实业务前需补齐的鉴权、店铺隔离与支付对账回滚预案。

---

[上一篇](/blog/posts/ai-support-ops-01-docker/) · [回到三端实战目录](/blog/ai-support/) · [理论对照：③ 06 C 端 Agent 实践](/blog/posts/agent-fullstack-roadmap-06-c-end-agent-practice/) · [② 09 信任、审批与控制](/blog/posts/agent-frontend-roadmap-09-trust-approval-and-control/)
