---
title: '前端 06 · 对照分组表、SQL 和指标字典'
published: 2026-12-23T18:36:00+08:00
description: '把本期与前期明细、SQL 参数、计划和检索结果放在同一条核对路径上。'
tags: [项目实战, AI全栈, React, TypeScript, ECharts]
category: AI智能数据分析实战
draft: false
---

[智能数据分析实战目录](/blog/ai-bi/) · [在线打开 Prism BI](https://haolo.cloud/ai-bi/) · [下载完整源码和电商 CSV](/blog/ai-bi/source.tar.gz)

运营同事问“为什么这张图只统计了华东”，第一反应应该是还原查询口径。工作区提供三类线索，分别是当前结果的分组、它对应的查询和指标定义。

## 1. 让表格和图表复用同一个对象

`ui/src/Result.tsx` 的 Details 直接读取 report.rows。不同指标改变的是取值键，展示顺序保持和图表一致，表格不再发第二次聚合请求。

```tsx
function Details({ answer: { report: r } }: { answer: Answer }) {
  const m = r.plan.metric;
  return (
    <div className="table">
      <table>
        <thead>
          <tr>
            {[
              dims[r.plan.dimension],
              metrics[m],
              "前期",
              "变化率",
              "订单量（笔）",
              "净销售额（元）",
            ].map((t) => (
              <th key={t}>{t}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {r.rows.map(({ name, current: a, previous: b }) => (
            <tr key={name}>
              <td>{name}</td>
              <td>{fmt(a[m], m)}</td>
              <td>{fmt(b[m], m)}</td>
              <td>{diff(a[m], b[m])}</td>
              <td>{a.orders}</td>
              <td>{fmt(a.net)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!r.rows.length && <div className="empty">没有匹配的分组</div>}
    </div>
  );
}
```

前期值能帮助判断增长基数。订单量与净销售额作为辅助列，即使当前主指标是客单价，也可以看到样本量和退款后的金额。表格在窄容器内横向滚动，不让整个页面被长金额撑宽。

## 2. 把查询依据放在 Modal 里

点击「查看 SQL」后先展示参数化模板，再展示参数数组、七字段计划和本次问数的词典候选。回查记录只重算计划，未保留原来的向量候选，不应补造证据。

例如输入“近 7 天华东各品类销售额”。在页面逐项核对下表。

| 位置 | 应有的内容 |
| --- | --- |
| 结果标题 | 本期从 2026-12-16 开始 |
| SQL 参数 | 2026-12-09、2026-12-22、华东 |
| plan.filters | region 对应华东 |
| plan.dimension | category |
| 图表和表格 | 同一组品类名称与本期数值 |

只展示语句和参数，避免在页面把字符串重新拼成可运行语句。这也提醒使用者，问题里的词不会直接进入 SQL 标识符。

## 3. 用数据字典解释指标差异

在「数据字典」查看当前店铺、五项指标和四种筛选范围。先问“各渠道销售额”，再问“改看净销售额”。两次分组口径一致，金额差应等于对应渠道全额退款的订单总额。可以在 MySQL 侧只读复查。

```sql
SELECT channel, SUM(amount_cents * refunded)/100 AS refunded_amount
FROM sales
WHERE paid_day BETWEEN '2026-11-23' AND '2026-12-22'
GROUP BY channel;
```

如果无法对上，先检查店铺、周期与筛选条件。确认这三项后，再比较数据类型和小数精度。

---

[前端 05 · 经营指标卡、城市贡献和异常提醒](/blog/posts/ai-bi-fe-05-cards/) · [前端 07 · 保存看板、回查历史与打开日报](/blog/posts/ai-bi-fe-07-board/)
