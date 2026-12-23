---
title: "前端 03 · 用 TanStack Query 和 WebSocket 同步三端"
published: 2026-12-23T21:15:00+08:00
description: "设计分角色缓存键、连接首帧、重连与轮询，处理审核后状态在多个页面间的传播。"
tags: [项目实战, AI全栈, React, TypeScript]
category: AI电商智能客服实战
draft: false
---

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

运营通过退款，买家没做任何操作，页面如何从待审走到到账？我们只让 WebSocket 告知「这里有变化」，页面再读取完整状态。这样每个角色继续使用各自的视图。

## 先区分买家和坐席缓存

```ts
export function useDesk(role: Role, buyer: string) {
  const client = useQueryClient();
  const key = ["desk", role, buyer];
  const data = useQuery({
    queryKey: key,
    queryFn: () => api<Snapshot>("desk", role, buyer),
    refetchInterval: (q) => (q.state.error ? false : 12000),
  });
  const refresh = () => client.invalidateQueries({ queryKey: ["desk"] });
```

读缓存的键带角色和买家编号。切换身份后不会复用上一位买家的订单列表。工作区在页面生命周期内固定，若要支持不刷新页面切换店铺，应同时把 space 加入键。正常时每 12 秒校对一次，遇到错误暂停轮询。

## 连接建立和断开都可能丢事件

```ts
useEffect(() => {
  let stop = false,
    timer: number,
    socket: WebSocket;
  function open() {
    const u = url("events");
    u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
    socket = new WebSocket(u);
    socket.onopen = () => {
      socket.send(space);
      useSession.setState({ connected: true });
      void refresh();
    };
    socket.onmessage = () => {
      void refresh();
      void client.invalidateQueries({ queryKey: ["articles"] });
    };
    socket.onclose = () => {
      if (!stop) {
        useSession.setState({ connected: false });
        timer = window.setTimeout(open, 3500);
      }
    };
  }
  open();
  return () => {
    stop = true;
    clearTimeout(timer);
    socket.close();
  };
}, [role, buyer]);
```

HTTPS 页使用 wss。连接成功发送 UUID 并马上刷新，补上打开连接之前发生的变更。接到通知时还要让知识列表失效，因为后台可能刚改过文案。关闭 3.5 秒后重连。组件清理时先置 stop，再清定时器并关闭连接，避免切换角色后旧连接重新出现。

## 跑一次掉线恢复演练

在同一浏览器中保留买家和管理员两个标签。仅将买家页的开发者工具网络设为离线。管理员给 QJ23906 发货，买家页暂时看不到更新。恢复网络后看连接指示，重新读取 desk 后应出现新轨迹。测试结束记得恢复正常网络。

当按钮提交成功，本页的 act 也会主动让缓存失效。若买家只能靠轮询看到改变，可以在网络面板确认 WS 升级成功、首帧发出了工作区、随后收到 refresh。

---

[上一篇](/blog/posts/ai-support-fe-02-client/) · [回到三端实战目录](/blog/ai-support/) · [下一篇](/blog/posts/ai-support-fe-04-orders/)
