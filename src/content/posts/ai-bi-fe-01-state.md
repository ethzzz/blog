---
title: '前端 01 · 搭建 React 数据分析工作区'
published: 2026-12-23T18:31:00+08:00
description: '用 React 19、Ant Design、TanStack Query 和 Zustand 划分页面数据与本地状态。'
tags: [项目实战, AI全栈, React, TypeScript, ECharts]
category: AI智能数据分析实战
draft: false
---

[智能数据分析实战目录](/blog/ai-bi/) · [在线打开 Prism BI](https://haolo.cloud/ai-bi/) · [下载完整源码和电商 CSV](/blog/ai-bi/source.tar.gz)

前端第一步先让读者看见一张有数值的趋势图。如果首屏就触发一次模型调用，每次刷新都可能产生费用，而且服务抖动时整个工作区会空白。这里单独提供 overview 接口，固定计算最近 30 天趋势。

## 1. 接上现成 API

解压本页的源码包，使用 Docker 启动完整项目，再单独运行一个带热更新的前端。使用 Node.js 24 和源码里的锁文件。

```bash
cd ai-bi
docker compose up -d --build --wait
cd ui
npm ci
npm run dev
```

打开终端给出的本地地址。Vite 把 /api 转到 127.0.0.1:8797。若修改了 BI_PORT，请同步更改 ui/vite.config.ts 的代理目标。开发服务器和容器使用不同端口，因此浏览器里的工作区和看板数据也是独立的。

## 2. 从查询结果推导页面结构

在 `ui/src/api.ts` 里先定义 Metric 和 Dim 的合法键，所有统计值共用 Stats。这样表格与图表都可以按同一个键从 current 和 previous 取数。

```ts
export type Metric = keyof typeof metrics;
export type Dim = keyof typeof dims;
export type Chart = "line" | "bar" | "pie";
export type Stats = Record<Metric, number>;
export type Row = { name: string; current: Stats; previous: Stats };
export type Plan = {
  days: number;
  metric: Metric;
  dimension: Dim;
  sort: string;
  filters: Record<string, string>;
  chart: Chart;
  limit: number;
};
export type Report = {
  plan: Plan;
  start: string;
  end: string;
  query: { sql: string; parameters: string[] };
  total: Row;
  rows: Row[];
  drops: { name: string; loss: number; volume: number; price: number }[];
  alerts: string[];
};
export type Answer = {
  report: Report;
  id?: string;
  question: string;
  terms?: string[];
};
```

Report 是后端的计算结果，Answer 在它外面增加用户原话、可选运行编号与命中的指标说明。首屏和日报没有问数记录 id，不应显示需要 parent 的追问开关。

## 3. 把网络缓存和交互状态分开

打开 `main.tsx`。服务端数据使用 TanStack Query，店铺选择和持久看板使用 Zustand，输入框与当前结果保留在 Workspace 内。Ant Design 的 ConfigProvider 在根组件统一主色和圆角。

```tsx
const catalog = useQuery({
  queryKey: ["catalog", source],
  queryFn: () => api<Catalog>("catalog", source),
});
const overview = useQuery({
  queryKey: ["overview", source],
  queryFn: () => api<Report>("overview", source),
});
const history = useQuery({
  queryKey: ["history", source],
  queryFn: () => api<History[]>("history", source),
  enabled: page === 3,
  staleTime: 0,
});
const daily = useQuery({
  queryKey: ["daily", source],
  queryFn: () => api<{ report: string; generated: string }>("daily", source),
  enabled: page === 2,
});
const answer =
  active ||
  (overview.data && {
    report: overview.data,
    question: "近 30 天销售额趋势",
  });
const saved = pins.filter((x) => x.source === source);
```

每个 queryKey 都带 source。切换店铺时让 Workspace 的 React key 同步变化，避免旧店铺的结果和新店铺的标题同时出现。历史和日报只在进入各自页面时加载。查询失败禁止自动重试，便于观察入口权限或网络故障。

## 4. 验收首屏

打开网络面板。默认页应该依次出现健康检查、目录和概览请求，不能出现 ask。旗舰店显示 4,461 笔和 1,278,455.80 元。切换云集专营店，应显示 2,473 笔和 718,125.38 元。回到旗舰店检查卡片与标题一致，再执行 `npm run build` 验证 TypeScript 和生产构建。

如果看到 HTML 解析报错，先核对 Network 中实际 URL 是否指向代理。使用根路径绝对地址的页面部署到 /ai-bi/ 后，常会错误请求站点根目录的 /api。

---

[00 · 从一条电商问题到可复核的经营报告](/blog/posts/ai-bi-00-overview/) · [前端 02 · 实现自然语言输入和追问](/blog/posts/ai-bi-fe-02-question/)
