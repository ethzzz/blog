---
title: '00 · 项目总览：3D 实时监控与数字孪生大屏'
published: 2026-12-10T09:00:00+08:00
description: '围绕实时监控指挥中心，用 Three.js、WebGL、Mapbox/Deck.gl 与 ECharts 逐章落地 3D 地理飞线、多行业数字孪生沙盘、实时遥测联动与 GPU 显存验收。'
tags: [项目实战, 数据可视化, Three.js, WebGL, Deck.gl, ECharts]
category: 3D大屏可视化实战
draft: false
---

监控大屏最容易做成「两张皮」：四周贴满写死的 ECharts 假图，中间放一个只转不动的 3D 模型，既点不动、切换视角会卡顿，关页面还会漏显存。这个项目把真实工程拆成五章：从全视口响应式骨架和打包隔离做起，再把 3D 地理飞线、Mapbox/Deck.gl 矢量图层、智慧城市 / 智慧能源 / 智能制造三套数字孪生沙盘、2 秒实时遥测流和显存回收验证完整串起来。

[打开在线大屏演练](https://haolo.cloud/tools/dataviz) · [返回项目合集](/blog/dataviz-3d-workshop/) · [项目实践](/blog/projects/)

## 第一次演练

打开 [在线大屏演练](https://haolo.cloud/tools/dataviz)，先观察默认进入的「云原生态势」视图：屏幕四周无留白铺满 `100vw × 100vh`，中央是可拖拽旋转的 3D 全球飞线地球，左右四块 ECharts 面板每 2 秒推进一次数据。点击地球上任意发光节点（如北京核心或法兰克福），右下角应弹出该节点的实时 QPS、P99 延迟与经纬度遥测卡。

接着依次点击右上角的行业切换栏：**智慧城市**、**智慧能源**、**智能制造**。每次切换应同时替换中央 3D 沙盘（高楼车流光轨 / 旋转风力发电机与光伏阵列 / 双传送带机械臂）、顶部 4 枚 KPI、四周图表口径与右下角事件流，并保持 WebGL 帧率稳定且无显存持续上涨。

## 技术选型与分层边界

| 层 | 推荐技术 | 职责与边界 |
| --- | --- | --- |
| 通用 3D 沙盘 | Three.js + WebGL | 飞线地球、城市地标、风机/产线机械动画、自定义灯光与射线拾取 |
| 真实底图与海量点线 | Mapbox GL JS + Deck.gl | 街道级矢量底图、十万级 `ArcLayer` / `ScatterplotLayer` / `ColumnLayer` GPU 批量渲染 |
| 业务统计图表 | ECharts 6（Canvas） | 折线面积图、六维雷达、TOP 排行、双仪表盘，`ResizeObserver` 驱动自适应 |
| 状态与数据源 | 纯 TS 配置层 + SSE/轮询 | `DomainConfig` 统一驱动主题与指标，不把 Three.js 对象塞进 React 状态 |
| 打包隔离 | `next/dynamic({ ssr: false })` | 将 Three.js 与 ECharts 切出独立异步 chunk，避免拖慢站点首屏 |

**选型判据**：如果需求是「脱离具体道路细节的抽象地球、设备剖面、园区/产线机械动画」，直接用 **Three.js** 最灵活；如果需求必须「缩放到真实城市街道、叠加 GeoJSON 行政区划与十万级轨迹点」，应采用 **Mapbox GL JS + Deck.gl `MapboxOverlay`**，不要在 Three.js 里手撸瓦片地图。

## 章节与交付

| 章节 | 做完后能验收什么 | 核心文件 / 模块 |
| --- | --- | --- |
| [01 · 全视口大屏骨架与按需打包隔离](/blog/posts/dataviz-3d-workshop-01-setup/) | `100vw × 100vh` 无留白、全屏切换不形变、首屏 chunk 零 WebGL 依赖 | `DataVizTool.tsx`、`EChartPanel.tsx`、`dataviz.module.css` |
| [02 · 3D 地理飞线与 Mapbox / Deck.gl 分层实战](/blog/posts/dataviz-3d-workshop-02-globe-arcs/) | 经纬度精准落球面、贝塞尔飞线数据包、Deck.gl `ArcLayer` 对照接入 | `geo-math.mjs`、`deckgl-mapbox-layers.mjs`、`ThreeStage.tsx` |
| [03 · 数字孪生沙盘与射线拾取交互](/blog/posts/dataviz-3d-workshop-03-digital-twin/) | 城市/风电/产线三套动态 3D 沙盘、拖拽不误触点击的 Raycaster 拾取 | `ThreeStage.tsx`、`data.ts` |
| [04 · 实时遥测流与多行业主题切换](/blog/posts/dataviz-3d-workshop-04-realtime-telemetry/) | 真实接口与实时流融合、右上角切换 4 大行业零重挂闪烁 | `DataVizApp.tsx`、`data.ts` |
| [05 · WebGL 性能预算、显存回收与交付验收](/blog/posts/dataviz-3d-workshop-05-performance/) | 切换 20 次场景 `geometries/textures` 不泄漏、FPS 监控与上线清单 | `disposeObjectTree`、`geo-math.test.mjs` |

[开始第一章 · 全视口大屏骨架与按需打包隔离](/blog/posts/dataviz-3d-workshop-01-setup/)
