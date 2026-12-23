---
title: "前端 08 · 坐席如何使用建议草稿、会话摘要和内部备注"
published: 2026-12-23T21:20:00+08:00
description: "把机器生成、人工发送和内部记录安排在不同位置，防止把未审阅的内容交给买家。"
tags: [项目实战, AI全栈, React, TypeScript]
category: AI电商智能客服实战
draft: false
---

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

面对一个已经发过多条消息的客户，坐席先看右侧摘要，再决定是否需要建议。摘要在浏览器即时计算，草稿由服务端生成，内部备注需要单独保存。这三个动作的数据去向各不相同。

## 从票据提取当前诉求

```ts
export function summary(t: Ticket) {
  const last = t.messages
    .filter((x) => x.who === "buyer")
    .slice(-2)
    .map((m) => m.text)
    .join("；");
  return (
    "订单" +
    t.stage +
    "，售后" +
    labels[t.refund] +
    "。" +
    (last ? "最近诉求：" + last : "暂无买家留言。") +
    (t.reason ? " 申请原因：" + t.reason : "")
  );
}
```

只取最近两条买家消息，避免把「已接入」这样的系统提示当成新问题。摘要同时列出运输、售后和申请原因。它是确定性拼接，定位原话仍应查看中间的会话时间线。

## 把建议放进可编辑输入框

```tsx
async function suggest() {
  set("生成建议中");
  try {
    const result = await api<{ text: string; citation: string }>(
      "suggest",
      "agent",
      t.buyer,
      { id: t.id },
    );
    edit(result.text.slice(0, 500));
    cite(result.citation);
  } catch (e) {
    message.error((e as Error).message);
  } finally {
    set("");
  }
}
```

请求只传单号，服务端查最后一条买家发言。返回的 citation 在草稿旁展示，建议文字截取到坐席的 500 字限制。生成会替换当前输入内容，若已有人工草稿应先保留。生成和实际发送之间可以更正措辞。未接管时允许生成，发送按钮仍受 human 状态限制。

## 做一次可见性检查

打开买家和客服页，买家问「能否保证今天送到」。客服点生成建议，阅读物流依据，把承诺式措辞改成「当前已到转运中心，我可以继续核实」。接管后发送，买家只能看到最终文本。

在右侧输入「下一班跟进承运方」并保存。刷新工作台，备注应存在。检查买家的 desk 返回体，note 应为空，公开消息里也不应有这句话。备注保存走 note 动作；把文字写入 reply 框并发送会立刻向买家公开。

---

[上一篇](/blog/posts/ai-support-fe-07-queue/) · [回到三端实战目录](/blog/ai-support/) · [下一篇](/blog/posts/ai-support-fe-09-admin/)
