---
title: '前端 08 · 导出 Excel、打印 PDF 和适配手机'
published: 2026-12-23T18:38:00+08:00
description: '让金额在 Excel 中保持数值类型，移除打印页面的控件，在窄屏核对布局。'
tags: [项目实战, AI全栈, React, TypeScript, ECharts]
category: AI智能数据分析实战
draft: false
---

[智能数据分析实战目录](/blog/ai-bi/) · [在线打开 Prism BI](https://haolo.cloud/ai-bi/) · [下载完整源码和电商 CSV](/blog/ai-bi/source.tar.gz)

图表适合会议展示，财务要复算时需要能求和的数字。这里给同一份报告做两个出口，Excel 保存可见分组，PDF 保留图表、摘要和明细。

## 1. 用动态导入生成工作簿

打开 `ui/src/api.ts` 的 excel 函数。只有实际点击 Excel 按钮时才加载 write-excel-file。

```ts
export async function excel(r: Report) {
  const { default: write } = await import("write-excel-file");
  const m = r.plan.metric;
  const labels = [
    dims[r.plan.dimension],
    metrics[m] + "（本期）",
    "前期",
    "变化率",
    "订单量",
    "退款率（%）",
    "净销售额（元）",
  ];
  await write(
    [
      labels.map((value) => ({ value, fontWeight: "bold" as const })),
      ...r.rows.map((row) =>
        [
          row.name,
          row.current[m],
          row.previous[m],
          diff(row.current[m], row.previous[m]),
          row.current.orders,
          row.current.refund,
          row.current.net,
        ].map((value) =>
          typeof value === "string"
            ? { value, type: String }
            : { value, type: Number },
        ),
      ),
    ],
    {
      fileName: "经营分析_" + r.start + "_" + r.end + ".xlsx",
      columns: labels.map(() => ({ width: 20 })),
    },
  );
}
```

名称和变化率保留为文本，金额、订单量和退款率使用数值单元格。这里的退款率列已经标明单位为百分数，例如 6.34 就表示 6.34%。不要再套一层乘 100 的百分比格式。下载文件名包含本期首尾日期。

**验收**。选择「地区销售与城市下滑」，导出后打开工作簿。数据部分有五行，求和第二列应得到 1,278,455.80。若求和为 0，检查是否把带人民币符号的展示字符串写进了数值列。若只导出排名前三的城市，求和只代表这三个分组。

## 2. 给打印准备单独样式

PDF 按钮执行 `window.print()`。使用浏览器打印对话框的“另存为 PDF”，建议 A4 纸并先看预览。关键样式位于 style.css 的打印媒体查询。下面是最小规则，可用于定位分页问题。

```css
@media print {
  aside, header, .ask, .actions, .ant-segmented { display: none !important; }
  main { margin: 0; }
  .table { max-height: none; overflow: visible; }
  tr, .visual, .insight { break-inside: avoid; }
  canvas { max-width: 100% !important; }
}
```

打印前切到图形模式，下面的分组明细会一起打印。若页面正处于表格模式，主区域就只显示表格。长达 90 天的日报明细要重点检查分页后最后一行是否可见。

## 3. 在窄屏保留主要操作

宽度小于等于 820px 时，左侧导航改为横向滚动，指标卡改为两列，结果按钮换行。图表通过 ResizeObserver 自适应。下面是 390px 宽度的实际工作区。

![390 像素宽度下的智能问数与双列指标卡](/blog/prism-bi/narrow.png)

用手机宽度分别检查 1 天和 90 天趋势，尝试打开 SQL、滚动分组表、切换店铺。整个文档宽度应保持在视口内。若只有明细表需要横向滚动，应让 .table 自行处理，不要为整个页面隐藏溢出。

---

[前端 07 · 保存看板、回查历史与打开日报](/blog/posts/ai-bi-fe-07-board/) · [部署 01 · Docker 一键构建与子路径发布](/blog/posts/ai-bi-ops-01-docker/)
