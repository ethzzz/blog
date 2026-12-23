---
title: "部署 02 · 把三端发布到 HTTPS 子路径并完成验收"
published: 2026-12-23T21:24:00+08:00
description: "处理路径尾斜杠、WebSocket 升级、SSE 缓冲，使用同一套脚本对比本地和公网。"
tags: [项目实战, AI全栈, Docker, Nginx]
category: AI电商智能客服实战
draft: false
---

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

---

[上一篇](/blog/posts/ai-support-ops-01-docker/) · [回到三端实战目录](/blog/ai-support/)
