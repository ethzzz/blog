---
title: '前端 04 · ECharts 趋势、对比和占比图'
published: 2026-12-23T18:34:00+08:00
description: '根据维度和指标选择图形，解决对齐、图例、切换时的残留和容器缩放。'
tags: [项目实战, AI全栈, React, TypeScript, ECharts]
category: AI智能数据分析实战
draft: false
---

[智能数据分析实战目录](/blog/ai-bi/) · [在线打开 Prism BI](https://haolo.cloud/ai-bi/) · [下载完整源码和电商 CSV](/blog/ai-bi/source.tar.gz)

时间趋势要看连续变化，地区对比要看柱高，品类占比要看整体构成。把这些规则写进一个 Plot 组件后，问数结果和看板就能共用相同的视觉口径。

## 1. 只注册实际使用的图形

`ui/src/Chart.tsx` 从 ECharts core 入口注册折线、柱状、饼图、坐标网格、图例、提示框和 Canvas 渲染器。按 report.plan.metric 从两期对象中取同一个键。所有系列共用 rows 的顺序。

```tsx
export function Plot({ report: r, type }: { report: Report; type: Chart }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    const chart = echarts.init(ref.current);
    const m = r.plan.metric;
    const labels = r.rows.map((row) =>
      r.plan.dimension === "day"
        ? row.name.slice(5).replace("-", "/")
        : row.name,
    );
    const now = r.rows.map((row) => row.current[m]);
    const old = r.rows.map((row) => row.previous[m]);
```

日期轴只显示月和日，完整日期仍可在表格中核对。服务端已把前期第一个交易日放到本期第一行，前端无需再按日期字符串做第二次关联。如果只拿两个原始日期相等的行匹配，两个不重合的窗口将完全配不上。

## 2. 让用户切换图形

在 `Result.tsx` 用 Segmented 提供切换。表格是一种阅读模式，离开表格后还应记得用户选择的图形。

```tsx
  <Segmented
    size="small"
    options={[
      { label: "折线", value: "line" },
      { label: "柱状", value: "bar" },
      ...(["gmv", "net", "orders"].includes(m) && r.rows.length <= 10
        ? [{ label: "饼图", value: "pie" }]
        : []),
      { label: "表格", value: "table" },
    ]}
    value={table ? "table" : chart}
    onChange={(v) => {
      toggle(v === "table");
      if (v !== "table") change(v as Chart);
    }}
  />
</div>
{table ? (
  <Details answer={answer} />
) : (
  <Plot report={r} type={chart} />
)}
```

只有销售额、订单量和净销售额允许画构成图，且分组不能超过十行。客单价和退款率不能直接相加。若表格只显示排名前三，饼图的分母也只取这三项，需要明确显示“占比按展示行计算”。

## 3. 两期对比与销毁清理

折线图把本期绘制成实线并添加渐变，前期使用虚线。柱状图共用同一根分类轴，前期改为浅色。饼图只编码本期。数据集或类型变化时，清理旧图再初始化，避免折线切成饼图后坐标轴仍然残留。

```tsx
  const observer = new ResizeObserver(() => chart.resize());
  observer.observe(ref.current);
  return () => {
    observer.disconnect();
    chart.dispose();
  };
}, [r, type]);
```

用 ResizeObserver 监听实际容器，处理侧栏、屏幕旋转和看板列宽变化。没有数据时直接渲染提示，避免对空容器初始化。

## 4. 连续切换验收

先问「各品类销售额占比」，依次切换柱状、表格和饼图，逐行比较名称与金额。再点「渠道退款率」，饼图选项应该消失。最后问「近 1 天每日订单量」，单点数据仍要有可见标记。若画布空白，检查容器高度和 ECharts 组件注册是否完整。

---

[前端 03 · 在浏览器中解码 POST 事件流](/blog/posts/ai-bi-fe-03-stream/) · [前端 05 · 经营指标卡、城市贡献和异常提醒](/blog/posts/ai-bi-fe-05-cards/)
