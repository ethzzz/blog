---
title: "前端 05 · 用 Fetch 读取 SSE，正确处理中文和半帧"
published: 2026-12-23T21:17:00+08:00
description: "实现 POST 聊天、流式进度、输入法保护与异常后的消息核对。"
tags: [项目实战, AI全栈, React, TypeScript]
category: AI电商智能客服实战
draft: false
---

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

输入「耳机怎么配对」时按回车选字，消息不该提前发出。发送后，进度也不能因为网络把一个汉字切成两个包就出现乱码。先处理输入，再处理返回流。

## 一个发送入口处理两类消息

```tsx
async function submit(q: string) {
  if (!q.trim() || disabled || locked) return;
  try {
    set("正在发送");
    if (agent) await act({ op: "reply", id: t.id, text: q });
    else await sendChat(t.buyer, t.id, q, set);
    edit("");
    cite("");
  } catch (e) {
    message.error((e as Error).message);
  } finally {
    set("");
    await refresh();
  }
}
```

坐席发普通 reply 命令，买家调用 sendChat。请求中禁止重复发送，成功才清空文本和草稿依据。键盘事件只在 Enter、没有 Shift 且输入法未处于 composing 时触发。Shift 加回车允许换行。快捷问题同样复用 submit。

## 逐帧读取服务端进度

```ts
const response = await request("chat", "buyer", buyer, { id, text });
const reader = response
  .body!.pipeThrough(new TextDecoderStream())
  .getReader();
let buffer = "";
try {
  for (;;) {
    const { value, done } = await reader.read();
    const frames = (buffer + (value || ""))
      .replace(/\r\n/g, "\n")
      .split("\n\n");
    buffer = frames.pop()!;
    for (const frame of frames) {
      if (frame.startsWith("event:progress"))
        progress(frame.split("data:")[1]?.trim() || "处理中");
      if (frame.startsWith("event:done")) return;
    }
    if (done) throw Error("连接中断，请刷新核对消息");
  }
} finally {
  await reader.cancel().catch(() => {});
}
```

聊天需要 POST 和自定义头，所以在 fetch 响应中直接读流。TextDecoderStream 负责跨字节块解码。一个网络块可能包含半条或多条事件，先拼接上次余量，统一换行后以空行拆分，最后一段留到下次。这里只处理本项目约定的单行 data 和具名事件。

## 人为切开一条事件

把 `event:progress` 和下一行 `data:消息已送达` 分在两次读取中。第一次还没有双换行，界面应保持正在发送。第二次带上结尾空行后才触发进度回调。收到 done 后回读工单显示最终消息。

如果流先结束却没有 done，客户端提示中断。此时买家消息可能已经入库，所以 finally 仍然重新获取会话。检查最后一条发言再决定是否重试，自动重发容易给客服留下两条相同问题。

---

[上一篇](/blog/posts/ai-support-fe-04-orders/) · [回到三端实战目录](/blog/ai-support/) · [下一篇](/blog/posts/ai-support-fe-06-refund/)
