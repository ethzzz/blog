---
title: '01 · 全视口大屏骨架与按需打包隔离'
published: 2026-12-10T09:05:00+08:00
description: '搭建 100vw × 100vh 铺满视口的科幻 HUD 大屏框架，用 ResizeObserver 统一驱动 ECharts 与 WebGL 缩放，并通过动态导入守住站点首屏体积。'
tags: [数据可视化, CSS Grid, ECharts, Next.js, 性能优化]
category: 3D大屏可视化实战
draft: false
---

> [!NOTE]
> [项目总览](/blog/posts/dataviz-3d-workshop-00-overview/) · [下一篇：3D 地理飞线与 Deck.gl](/blog/posts/dataviz-3d-workshop-02-globe-arcs/) · [合集](/blog/dataviz-3d-workshop/)

大屏项目的第一个常见事故不是 WebGL 报错，而是**布局撑不满屏幕或全屏后图表错位**。把图表写死 `height={200}`，在 1080p 显示器下方就会留出一大块黑边；把大屏直接静态导入进公共路由，整个站点的首页首屏会凭空多出超过 1 MB 的 `three` 与 `echarts` 体积。

## 1. 一条打包红线：薄壳动态加载

在 Next.js 或 Vite 多路由应用中，工具注册表通常被首页公共外壳静态引用。如果大屏组件直接 `import * as THREE from 'three'`，打包器会把整个 3D 引擎打进公共 chunk。正确做法是保留一个**零重依赖的薄壳入口**，只用 `dynamic(..., { ssr: false })` 懒加载真正的大屏主体：

```tsx
// DataVizTool.tsx —— 薄壳入口，不 import three 或 echarts
'use client';
import dynamic from 'next/dynamic';
import styles from './dataviz.module.css';

const DataVizApp = dynamic(() => import('./DataVizApp'), {
  ssr: false, // WebGL 仅存在于浏览器，关闭 SSR 避免无意义的 window 判空
  loading: () => <div className={styles.skeleton}>正在初始化 WebGL 3D 引擎与 ECharts 大屏…</div>,
});

export default function DataVizTool() {
  return <DataVizApp />;
}
```

## 2. 100vw × 100vh 全视口铺满布局

大屏和普通后台表单不同，桌面端要求**一屏看完、零滚动条、四周元素随视口同比拉伸**。核心 CSS 约束只有三条：

1. 根容器用 `position: fixed; inset: 0; width: 100vw; height: 100vh; display: flex; flex-direction: column; overflow: hidden;` 覆盖全视口，左上角提供显式「返回」按钮，右上角挂 Fullscreen API 全屏切换；
2. 顶栏 `header` 与 `kpiGrid` 设为 `flex: 0 0 auto`，中间三栏主体 `mainGrid` 设为 `flex: 1 1 0; min-height: 0;`（**漏写 `min-height: 0` 是 Flex/Grid 子项撑爆视口的头号原因**）；
3. 左右侧栏的每张 HUD 面板同样设 `flex: 1 1 0; min-height: 0;`，内部图表包裹层 `.chartBody` 设 `flex: 1 1 0; min-height: 0;`，图表本体传 `height="100%"`。

```css
.screen {
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
  overflow: hidden;
}

.mainGrid {
  flex: 1 1 0;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(270px, 1fr) minmax(420px, 1.75fr) minmax(270px, 1fr);
  gap: 0.75rem;
}

.hudPanel {
  flex: 1 1 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
```

> 移动端（`< 1080px`）自动退化为单列纵向排版并开启 `overflow-y: auto`，避免小屏把图表压成一条线。

## 3. 用 ResizeObserver 替代 window.resize

只监听 `window.resize` 在大屏里不够用：切换浏览器全屏、展开/收起侧栏或改变面板高度时，容器尺寸变了但 `window` 事件可能滞后。ECharts 封装层与 Three.js 舞台都应该直接观察各自的挂载 DOM：

```tsx
// EChartPanel.tsx 核心片段
useEffect(() => {
  const el = elRef.current;
  if (!el) return;
  const chart = echarts.init(el, undefined, { renderer: 'canvas' });
  chartRef.current = chart;

  const ro = new ResizeObserver(() => chart.resize());
  ro.observe(el);

  return () => {
    ro.disconnect();
    chart.dispose();
    chartRef.current = null;
  };
}, []);
```

WebGL 舞台同理：在 `ResizeObserver` 回调里同步更新 `camera.aspect = w / h`、`camera.updateProjectionMatrix()` 和 `renderer.setSize(w, h)`，就能保证从普通窗口切到 4K 全屏时地球依然是正圆、不会拉伸变形。

## 验收

- [ ] 打开站点首页（`/`），Network 面板不应下载 `three` 与 `echarts` 的 chunk；进入 `/tools/dataviz` 后才按需加载。
- [ ] 在 `1440×900` 与 `1920×1080` 两种分辨率下，大屏四周均无白边、无垂直滚动条，四块 ECharts 面板与中央 3D 舞台高度完全对齐。
- [ ] 点击右上角「全屏」与按 `Esc` 退出，3D 地球无压扁变形，ECharts 坐标轴标签无裁切。

[下一篇 · 3D 地理飞线与 Mapbox / Deck.gl 分层实战](/blog/posts/dataviz-3d-workshop-02-globe-arcs/)
