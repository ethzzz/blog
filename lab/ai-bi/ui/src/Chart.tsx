import { useEffect, useRef } from "react";
import * as echarts from "echarts/core";
import { BarChart, LineChart, PieChart } from "echarts/charts";
import {
  GridComponent,
  LegendComponent,
  TooltipComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import { fmt, type Chart, type Report } from "./api";
echarts.use([
  BarChart,
  LineChart,
  PieChart,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  CanvasRenderer,
]);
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
    const colors = [
      "#5855e6",
      "#28b6a5",
      "#ffa752",
      "#849cfa",
      "#ea759e",
      "#63bde2",
      "#b68af6",
      "#a9c764",
      "#f48163",
      "#5b769a",
    ];
    chart.setOption({
      animation: false,
      color: colors,
      textStyle: { fontFamily: "inherit", color: "#8290a7" },
      tooltip: {
        trigger: type === "pie" ? "item" : "axis",
        confine: true,
        valueFormatter: (n: number) => fmt(n, m),
      },
      legend: {
        show: type !== "pie",
        right: 0,
        top: 0,
        icon: "roundRect",
        itemWidth: 14,
        itemHeight: 5,
        textStyle: { color: "#6d7890" },
      },
      ...(type === "pie"
        ? {
            series: [
              {
                name: "本期",
                type: "pie",
                radius: ["43%", "72%"],
                center: ["50%", "50%"],
                avoidLabelOverlap: true,
                label: { formatter: "{b} {d}%", color: "#505b74" },
                itemStyle: {
                  borderColor: "#fff",
                  borderWidth: 3,
                  borderRadius: 6,
                },
                data: now.map((value, i) => ({ value, name: labels[i] })),
              },
            ],
          }
        : {
            grid: {
              left: 8,
              right: 16,
              top: 45,
              bottom: 12,
              containLabel: true,
            },
            xAxis: {
              type: "category",
              data: labels,
              boundaryGap: type === "bar",
              axisLine: { show: false },
              axisTick: { show: false },
              axisLabel: { hideOverlap: true, margin: 15 },
            },
            yAxis: {
              type: "value",
              splitNumber: 4,
              splitLine: { lineStyle: { color: "#edf0f6", type: "dashed" } },
              axisLabel: {
                formatter: (n: number) =>
                  n >= 10000
                    ? n / 10000 + "万"
                    : n + (m === "refund" ? "%" : ""),
              },
            },
            series: [
              {
                name: "本期",
                type,
                data: now,
                smooth: 0.28,
                showSymbol: now.length < 3,
                symbolSize: 7,
                barMaxWidth: 37,
                itemStyle: { color: colors[0], borderRadius: [5, 5, 0, 0] },
                lineStyle: { width: 3 },
                areaStyle:
                  type === "line"
                    ? {
                        color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                          { offset: 0, color: "#b9baff88" },
                          { offset: 1, color: "#e9ebff0d" },
                        ]),
                      }
                    : undefined,
              },
              {
                name: "前期",
                type,
                data: old,
                smooth: 0.28,
                showSymbol: old.length < 3,
                barMaxWidth: 37,
                itemStyle: { color: "#aab9d8", borderRadius: [5, 5, 0, 0] },
                lineStyle: { type: "dashed", width: 2 },
              },
            ],
          }),
    });
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(ref.current);
    return () => {
      observer.disconnect();
      chart.dispose();
    };
  }, [r, type]);
  return r.rows.length ? (
    <div className="plot" ref={ref} />
  ) : (
    <div className="empty">没有符合条件的分组，请调整筛选条件</div>
  );
}
