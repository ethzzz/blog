---
title: "前端 04 · 搭建订单卡片、商品插图和物流详情"
published: 2026-12-23T21:16:00+08:00
description: "按订单号关联会话与商品，复用 SVG 卡片，在窄屏保留聊天和详情两个入口。"
tags: [项目实战, AI全栈, React, TypeScript]
category: AI电商智能客服实战
draft: false
---

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

买家要先知道自己在问哪件商品。打开林夏的四笔交易，两笔可能都是已签收，但价格、型号和售后资格各不相同。订单列表、对话标题、右侧详情需要指向同一张票据。

## 一块商品卡片复用三次

```tsx
export function Goods({ item, t }: { item: Product; t: Ticket }) {
  return (
    <div className="goods">
      <Art sku={item.id} />
      <div>
        <strong>{item.name}</strong>
        <small>{item.spec}</small>
        <b>{money(t.cents)}</b>
      </div>
    </div>
  );
}
```

`Art` 根据 SKU 绘制本地 SVG，不依赖外部图片请求。名称和规格来自商品表，金额始终来自交易快照。相同的组件也用在右侧详情及退款确认框。即便管理员改了当前商品描述，这笔订单的金额仍保持不变。

## 最新节点排在前面

```tsx
<h3>
  <Truck />
  物流轨迹
</h3>
<div className="trail">
  {t.track
    .slice()
    .reverse()
    .map((line, i) => (
      <div key={line + i}>{line}</div>
    ))}
</div>
```

后端按时间追加节点，最后一条代表最新进度。reverse 会修改数组本身，先 slice 可以避免展示时改变共享缓存。对照快捷查询返回的地点，应该和列表第一行相同。遇到物流与退款并存时，列表突出售后，详情仍显示原来的运输轨迹。

## 宽度变化时保留输入内容

```css
@media (max-width: 970px) {
  .focus {
    display: block;
  }
  .focus > .info,
  .focus.showInfo > .thread {
    display: none;
  }
  .focus.showInfo > .info {
    display: block;
    height: 100%;
  }
  .thread {
    height: 100%;
  }
```

970 像素以下，订单详情与聊天通过 showInfo 切换显示。聊天组件仍保留在树中，所以查看轨迹不会清空草稿。740 像素以下订单列表改为横向滚动，避免四张卡片把输入区挤到长页面底部。

验证时在耳机对话中先输入一句话，打开详情再回来，文字应该保留。随后改选水杯，Chat 的 React key 随订单号变化，刚才的耳机草稿会被清除。这个区分可以阻止把一笔订单的咨询发给另一笔。

---

[上一篇](/blog/posts/ai-support-fe-03-sync/) · [回到三端实战目录](/blog/ai-support/) · [下一篇](/blog/posts/ai-support-fe-05-chat/)
