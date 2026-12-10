---
title: '04 · 实时遥测流与多行业主题切换'
published: 2026-12-10T09:20:00+08:00
description: '设计配置驱动的多行业大屏注册表，将真实后端数据与 2 秒滚动遥测流融合，实现一套大屏底座在 4 个行业主题间平滑切换。'
tags: [ECharts, 状态管理, 实时监控, 架构设计]
category: 3D大屏可视化实战
draft: false
---

> [!NOTE]
> [上一篇：数字孪生沙盘与拾取](/blog/posts/dataviz-3d-workshop-03-digital-twin/) · [下一篇：WebGL 性能与交付验收](/blog/posts/dataviz-3d-workshop-05-performance/) · [合集](/blog/dataviz-3d-workshop/)

大屏演示或交付客户时，经常需要复用同一套指挥中心布局去展示不同业务域（云原生运维、智慧城市、新能源调度、智能制造）。如果为每个方向复制一份 `App.tsx`，后续改一个 ECharts 字体大小或全屏按钮就得同步改四份代码。

## 1. 单一配置真源：`DomainConfig`

把行业差异全部收敛到纯数据数组 `DOMAIN_LIST`（[data.ts](/blog/posts/dataviz-3d-workshop-00-overview/) 对应的纯数据层），组件本身不写行业硬编码分支。每条 `DomainConfig` 声明 6 组属性：

| 字段 | 作用 |
| --- | --- |
| `title` / `subtitle` | 顶栏大屏标题与英文副标题 |
| `defaultScene` | 切到该行业时中央 Three.js 默认加载的 3D 场景 |
| `accent` / `secondary` / `bgGlow` | 全局主题主色、辅色与背景光晕（同步注入 ECharts 渐变与 CSS 变量） |
| `trendSeriesNames` / `radarIndicators` / `rankItems` | 左右 ECharts 面板的维度口径与基准排行 |
| `gaugeTitles` / `gaugeBadge` | 右下角双仪表盘语义与资源规格徽标 |
| `logTemplates` | 实时滚动事件流的行业语料模板 |

点击右上角的行业胶囊切换器时，只触发一次 `switchDomain(nextId)`，同步更新 `domainId`、3D 场景 `mode`、初始时序曲线、仪表盘基线与事件流，并清空旧场景残留的 `selected` 拾取卡。

## 2. 真实数据与实时流融合

大屏如果全是假数字，上线后就只是装饰品；如果所有指标都强依赖昂贵的实时聚合查询，一旦某个后端接口超时整个大屏就会白屏。稳妥的工程策略是**「真实底座指标异步灌入 + 高频遥测窗口平滑滚动」**：

1. 挂载时并行拉取轻量真实接口（如 `/api/c/brain/status` 拿真实博客索引数，读本地存储拿知识库条数），请求失败时静默回退到基线值，绝不阻塞 3D 与图表首帧；
2. 实时曲线用定长滑动窗口（固定保留最近 10 个时间点 `[...prev.slice(1), next]`），配合 ECharts `setOption(option, { notMerge: false, lazyUpdate: true })` 实现**不重建实例的原地增量动画**；
3. 真实生产接入后端推送时，只需把 `setInterval` 替换成 `EventSource('/api/telemetry/stream')` 或 WebSocket，滑动窗口与图表更新逻辑一行不用改。

```ts
// 替换为真实 SSE 流的最小接口形态
useEffect(() => {
  if (!streaming) return;
  const es = new EventSource(`/api/telemetry/stream?domain=${domainId}`);
  es.onmessage = (ev) => {
    const snap = JSON.parse(ev.data);
    setTimeLabels((prev) => [...prev.slice(1), snap.time]);
    setSeries1((prev) => [...prev.slice(1), snap.primary]);
    setSeries2((prev) => [...prev.slice(1), snap.secondary]);
  };
  return () => es.close();
}, [streaming, domainId]);
```

## 3. 巡航与实时流控制权

指挥大屏必须给操作员两个显式暂停开关：
- **巡航 / 定格**：通过 `autoRotateRef.current` 实时传给 `OrbitControls.autoRotate`，**不要把 `autoRotate` 放进初始化 WebGL 的 `useEffect` 依赖数组**，否则每次点一下「定格」就会销毁并重建整个 Three.js 场景！
- **实时流 / 暂停**：冻结 2 秒定时器，方便汇报演示时把曲线停在某个波峰节点上做讲解，点击「实时流」立即恢复滚动。

## 验收

- [ ] 点击右上角 4 个行业按钮（云原生态势 / 智慧城市 / 智慧能源 / 智能制造），标题、主色光晕、4 枚 KPI、4 张 ECharts 与中央 3D 场景在 1 次点击内全部同步切换，且旧场景的节点详情卡自动清空。
- [ ] 点击「已定格」暂停自动旋转，3D 画面不应闪烁重载，仍可用鼠标手动拖拽视角。
- [ ] 点击「已暂停」冻结实时流，趋势图与右下角事件流停止推进，再次点击后恢复。

[下一篇 · WebGL 性能预算、显存回收与交付验收](/blog/posts/dataviz-3d-workshop-05-performance/)
