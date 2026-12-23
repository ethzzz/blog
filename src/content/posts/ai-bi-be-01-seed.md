---
title: '后端 01 · 用固定种子构造两家店铺的订单'
published: 2026-12-23T18:21:00+08:00
description: '设计订单粒度、单位与日期，复现深圳订单量下降和北京客单价下滑，给测试准备准确答案。'
tags: [项目实战, AI全栈, Java, Spring AI, 数据分析]
category: AI智能数据分析实战
draft: false
---

[智能数据分析实战目录](/blog/ai-bi/) · [在线打开 Prism BI](https://haolo.cloud/ai-bi/) · [下载完整源码和电商 CSV](/blog/ai-bi/source.tar.gz)

为了检验问数是否准确，需要先知道正确答案。这里把三个可解释的变化写进模拟订单生成器，之后分别用 CSV、数据库和浏览器交叉核对。

## 1. 固定事实表的粒度

打开 `data/mall.csv`，每行代表一笔已支付订单。只有一个分类和一个渠道，未引入订单明细表。这样直接 COUNT 就能得到订单数。若未来把商品明细联进来，一张订单可能展开成多行，必须先按订单聚合金额。

```csv
id,paid_day,region,city,category,channel,amount_cents,refunded
1,2026-06-26,华东,上海,数码,小程序,53781,0
```

53781 表示 537.81 元。refunded 为 1 时整笔退回，销售额仍包含这笔支付，净销售额才扣除它。两家店分别编号，跨店做并集时要用店铺加订单号作业务键。

## 2. 固定种子与日历

`data/generate.mjs` 为每个店铺设置独立种子，用整数状态推进伪随机序列。生成 180 个连续支付日，避免在不同电脑上运行得到不同的月份。

```js
for (const [shop, base] of [
  ["mall", 20261222],
  ["outlet", 20260618],
]) {
  let seed = base;
  const rand = () =>
    (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
  const rows = [
    "id,paid_day,region,city,category,channel,amount_cents,refunded",
  ];
  for (let d = 0; d < 180; d++) {
    const date = new Date(Date.UTC(2026, 11, 22 - 179 + d))
      .toISOString()
      .slice(0, 10);
    const traffic =
      0.85 +
      (0.22 * d) / 180 +
      0.2 * Math.cos((d * 2 * Math.PI) / 7) +
      rand() * 0.24;
```

日期用 UTC 计算后截取 YYYY-MM-DD。这里的日历只表示业务日。若改成订单时间戳，应先统一店铺的业务时区再分日，否则一天交界处的订单会落进不同分组。

## 3. 在最后 30 天植入对照事件

```js
for (const [region, city] of cities) {
  const event = d >= 150 && shop === "mall";
  const demand = event
    ? ({ 深圳: 0.35, 成都: 0.52, 北京: 0.71 }[city] ?? 1.25)
    : 1;
  const count = Math.round(
    traffic * demand * (shop === "mall" ? 12 : 7) * (0.7 + rand() * 0.65),
  );
  for (let j = 0; j < count; j++) {
    const [category, price] = goods[Math.floor(rand() * goods.length)];
    const channel = channels[Math.floor(rand() * channels.length)];
    const amount = Math.round(
      price *
        100 *
        (0.6 + rand() * 0.9) *
        (event && city === "北京" ? 0.66 : 1),
    );
    rows.push(
      [
        rows.length,
        date,
        region,
        city,
        category,
        channel,
        amount,
        rand() < (event && city === "成都" ? 0.18 : 0.054) ? 1 : 0,
      ].join(","),
    );
  }
}
```

循环索引达到 150 后，旗舰店深圳和成都的单量减少，北京的需求与价格同时下降，其他城市的流量增加。成都还提高了退款概率。专营店保留另一组波动。保留自然噪声能检验排序和阈值，实际排名仍需计算。

## 4. 用 Node 24 复现

源码包已有数据。若想修改实验，先在副本中执行下面的命令，再选择新的 Compose 项目名启动，避免把重新生成的 CSV 与旧数据卷混用。

```bash
node data/generate.mjs
wc -l data/mall.csv data/outlet.csv
```

脚本应报告 mall 24010、outlet 13940。wc 还会计入各一行表头。给自己留一道练习，把北京的价格乘数改回 1，保留种子和下单次数，再观察销售额差额中单量贡献是否保持不变。

---

[00 · 从一条电商问题到可复核的经营报告](/blog/posts/ai-bi-00-overview/) · [后端 02 · 初始化 MySQL 和 PostgreSQL](/blog/posts/ai-bi-be-02-storage/)
