---
title: "后端 01 · 从 04 订单样本生成可复演的售后现场"
published: 2026-12-23T21:01:00+08:00
description: "保留模拟订单金额与渠道，补全买家、SKU、物流和历史会话，固定同一套验收条件。"
tags: [项目实战, AI全栈, Java, Spring Boot]
category: AI电商智能客服实战
draft: false
---

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

如果示例程序直接用今天减去下单日，过一个月再打开，所有可退款订单都可能过期。我们把演练业务日固定在 2026 年 12 月 22 日，把聊天消息的发生时刻保留为真实运行时间。

## 先核对输入，再补关联

`data/sample.csv` 选取自[项目 04](/blog/ai-bi/)的模拟电商数据。打开 `data/generate.mjs`，看表头顺序如何映射到数组解构。脚本按四行一组关联六名买家，每组内按位置指向商品目录。下列矩阵里的数字是商品数组下标。

```js
const tickets = sample.map(
  ([no, date, , city, , channel, amount, refunded], i) => {
    const sku = [
      [0, 1, 2, 4],
      [5, 3, 0, 1],
      [2, 1, 5, 4],
      [3, 0, 1, 2],
      [4, 1, 3, 5],
      [0, 2, 1, 4],
    ][Math.floor(i / 4)][i % 4];
    const item = products[sku];
    const days = Math.round(
      (Date.parse("2026-12-22") - Date.parse(date)) / 86400000,
    );
    const delivered = days >= 4,
      shipping = days >= 1;
```

这份矩阵服务于固定样本。重新排序 CSV 会改变买家与商品的对应关系。要扩成上千笔，先给原表加稳定的 buyer_id、sku 两列，再把矩阵替换为按键关联。金额沿用分，原始数值 82923 到展示层才转为 829.23。

## 让后台启动时就有可处理的业务

```js
const done = refunded === "1";
const ticket = {
  id: "QJ" + no,
  buyer: members[Math.floor(i / 4)].id,
  sku: item.id,
  city,
  date,
  channel,
  cents: +amount,
  days,
  stage,
  track,
  mode: "bot",
  refund: done ? "paid" : "none",
  reason: done ? "物流异常" : "",
  rating: 0,
  messages,
};
```

脚本用付款当天、次日到第三天、第四天以后分别演示待发货、运输中、已签收。退过款的订单仍保留签收轨迹。随后再给部分订单写入人工队列、待审申请与历史评分。这样三个角色第一次打开页面都能看到有意义的内容。

## 复算第一位买家的四笔订单

在源码根目录用 Node 24 执行下列命令。只运行 Docker 时可以直接使用随包提供的 JSON。

```bash
node data/generate.mjs
node -e "console.table(require('./data/seed.json').tickets.slice(0,4).map(({id,days,stage,cents})=>({id,days,stage,cents})))"
```

第一行 QJ23454 应为 3 天、运输中、82923 分。第二笔 QJ23906 适合测试发货，QJ23089 适合测试签收后申请，QJ21827 超出默认七天。物流字符串按本批 12 月样本拼接，跨月扩样时需改用日期加法。重建镜像并打开新的浏览器工作区，避免已有的 MySQL 快照覆盖你刚生成的样本。

---

[上一篇](/blog/posts/ai-support-00-overview/) · [回到三端实战目录](/blog/ai-support/) · [下一篇](/blog/posts/ai-support-be-02-schema/)
