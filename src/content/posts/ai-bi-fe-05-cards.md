---
title: '前端 05 · 经营指标卡、城市贡献和异常提醒'
published: 2026-12-23T18:35:00+08:00
description: '统一金额、比例与变化率格式，展示下降金额的两项贡献，让结论可以被复算。'
tags: [项目实战, AI全栈, React, TypeScript, ECharts]
category: AI智能数据分析实战
draft: false
---

[智能数据分析实战目录](/blog/ai-bi/) · [在线打开 Prism BI](https://haolo.cloud/ai-bi/) · [下载完整源码和电商 CSV](/blog/ai-bi/source.tar.gz)

同一个页面上，销售额上升通常值得关注，退款率上升却需要排查。如果只用正负号决定绿色和红色，很容易把后一种变化当成好消息。

## 1. 统一单位和精度

展示逻辑集中在 `ui/src/api.ts`。接口金额已经换算为元，前端不能再除以 100。退款率也已经按百分数返回，6.34 对应 6.34%。

```ts
export function fmt(n: number, m: Metric = "gmv") {
  return (
    (m === "orders" || m === "refund" ? "" : "¥") +
    n.toLocaleString("zh-CN", {
      minimumFractionDigits: m === "orders" ? 0 : 2,
      maximumFractionDigits: 2,
    }) +
    (m === "refund" ? "%" : "")
  );
}
export function diff(a: number, b: number) {
  return !b
    ? "无可比基数"
    : (a > b ? "+" : "") + ((a / b - 1) * 100).toFixed(1) + "%";
}
```

变化率取本期除以前期再减一，前期为零则显示“无可比基数”。例如退款率从 5% 变为 6%，相对变化是 +20%，绝对变化是 +1 个百分点。当前卡片使用前一种口径。遇到小分母时，要结合两期订单量判断变化是否值得跟进。

## 2. 定义卡片数据范围

`Result.tsx` 从 report.total 取四张卡片。默认展示销售额、订单量、客单价和退款率。若用户问净销售额，第一张改用 net。展示值和前期值取自同一个指标键。

```tsx
{cards.map((k, i) => {
  const Icon = icon[i],
    a = t.current[k],
    b = t.previous[k],
    good = k === "refund" ? a <= b : a >= b;
  return (
    <section key={k} className={"stat color" + i}>
      <div className="between">
        <span>{metrics[k]}</span>
        <i>
          <Icon size={17} />
        </i>
      </div>
      <strong>{fmt(a, k)}</strong>
      <small>
        较前期{" "}
        <b className={good ? "good" : "bad"}>
          {b !== 0 &&
            a !== b &&
            (a > b ? (
              <ArrowUpRight size={14} />
            ) : (
              <ArrowDownRight size={14} />
            ))}
          {diff(a, b)}
        </b>
      </small>
    </section>
  );
})}
```

箭头只说明数值方向，颜色再按业务含义区分。选择“销售额下降最明显的三个城市”时，表格只保留三行，卡片仍代表筛选范围内的全体订单。页面会明确告诉用户排名截取发生在分组阶段。

## 3. 解释城市的两项贡献

服务端 drops 返回的 loss 是减少额，因此界面展示负号。volume 和 price 同样按“减少”定义，传给 fmt 之前需要反转方向。成都是最好的验收样例。订单量影响为负 48,868.05 元，客单价影响为正 2,929.34 元，加起来净减少 45,938.71 元。

不要用模型重新计算这些数字。当前摘要由后端聚合值和前端模板共同生成，模型只负责解析查询计划。

## 4. 核对异常提醒

在旗舰店默认趋势下展开异常提醒。每一项都能在表格里找到对应日期和两期数值。用变化率公式选一行复算，判断绝对变化是否达到 30%。若某行变化很大却没有提醒，回到后端查看前期订单是否达到 10 笔。

---

[前端 04 · ECharts 趋势、对比和占比图](/blog/posts/ai-bi-fe-04-charts/) · [前端 06 · 对照分组表、SQL 和指标字典](/blog/posts/ai-bi-fe-06-evidence/)
