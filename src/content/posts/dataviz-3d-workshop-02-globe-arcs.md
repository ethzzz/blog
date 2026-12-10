---
title: '02 · 3D 地理飞线与 Mapbox / Deck.gl 分层实战'
published: 2026-12-10T09:10:00+08:00
description: '实现经纬度到球面三维坐标的精准转换、Fibonacci 点阵地球与贝塞尔飞线数据包，并对照讲解如何用 Mapbox GL JS + Deck.gl 承载真实街道底图与十万级地理图层。'
tags: [Three.js, Mapbox, Deck.gl, WebGL, 地理可视化]
category: 3D大屏可视化实战
draft: false
---

> [!NOTE]
> [上一篇：全视口骨架与隔离](/blog/posts/dataviz-3d-workshop-01-setup/) · [下一篇：数字孪生沙盘与拾取](/blog/posts/dataviz-3d-workshop-03-digital-twin/) · [合集](/blog/dataviz-3d-workshop/)

3D 地理飞线是跨区域监控大屏（全球 CDN、跨境支付、航空物流、安全攻防）最核心的视觉表达。工程上存在两条主流技术路线：**纯 Three.js 程序化数字地球** 与 **Mapbox GL JS + Deck.gl 真实 GIS 图层**。这一章先把数学模型跑通，再把两条路线的落法与切换条件写清楚。

## 1. 经纬度到三维球面坐标

球体半径为 `R`，纬度 `lat ∈ [-90, 90]`、经度 `lon ∈ [-180, 180]`，在 Three.js 右手坐标系（Y 轴朝北极）下转换为球面坐标：

```js
// lab/dataviz-3d-workshop/geo-math.mjs
export function latLonToVec3(lat, lon, radius) {
  const phi = (90 - lat) * (Math.PI / 180);
  const theta = (lon + 180) * (Math.PI / 180);
  return {
    x: -radius * Math.sin(phi) * Math.cos(theta),
    y: radius * Math.cos(phi),
    z: radius * Math.sin(phi) * Math.sin(theta),
  };
}
```

验证边界最直接的办法是写单测：北极 `(90, 0)` 必须落在 `(0, R, 0)`，赤道上任意一点到球心的距离 `hypot(x, y, z)` 必须严格等于 `R`。

## 2. 飞线拱高与流动数据包

两点 `A`、`B` 如果直接连直线，线段会穿进地球内部。做法是取中点 `M = (A + B) / 2`，归一化后沿法线抬升高度，构造成 `THREE.QuadraticBezierCurve3(A, M, B)`：

```js
export function arcMidpoint(a, b, radius) {
  const mx = (a.x + b.x) * 0.5;
  const my = (a.y + b.y) * 0.5;
  const mz = (a.z + b.z) * 0.5;
  const len = Math.hypot(mx, my, mz) || 1;
  const dist = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  // 两地距离越远，弧顶抬升越高，避免跨洲飞线贴地穿模
  const lift = radius + 0.35 + dist * 0.24;
  return {
    x: (mx / len) * lift,
    y: (my / len) * lift,
    z: (mz / len) * lift,
  };
}
```

每条飞线挂一个发光粒子球，在 `requestAnimationFrame` 里按 `t = (t + dt * speed) % 1` 调用 `curve.getPoint(t, mesh.position)`，就能以极低的 Draw Call 得到持续流动的数据包效果。地面节点再叠加三层信息：**球形信标 + 沿法线朝外的 QPS 能量柱 + 呼吸脉冲光环**（用 `quaternion.setFromUnitVectors((0,1,0), normal)` 让柱体始终垂直于球面）。

## 3. 什么时候该换 Mapbox GL JS + Deck.gl

当业务从「全球抽象飞线」下钻到「具体城市路网、省市边界、十万条实时轨迹」时，纯 Three.js 维护瓦片金字塔和地理投影成本太高。市面上大屏的成熟方案是 **Mapbox GL JS（或免 Token 的 MapLibre GL）做矢量底图 + Deck.gl `MapboxOverlay` 做 GPU 数据层**：

| 维度 | Three.js 程序化地球 | Mapbox/MapLibre + Deck.gl |
| --- | --- | --- |
| 首包与外部依赖 | 零底图 Token、完全离线可用 | 需矢量瓦片源（Mapbox Token 或自建 TileServer） |
| 真实街道与行政区 | 需手写贴图或投影 | 原生支持 3D 建筑拉伸、路网、中文地名标注 |
| 万级~百万级点线 | 需手动写 `InstancedMesh` / Shader | 内置 GPU 实例化 `ArcLayer` / `ScatterplotLayer` / `HexagonLayer` |
| 机械与自定义动画 | 极自由（风机、机械臂、粒子） | 受限于图层语义，复杂动画需借助 `CustomLayer` 混入 Three.js |

配套代码 `lab/dataviz-3d-workshop/deckgl-mapbox-layers.mjs` 给出了直接可用的 Deck.gl 图层组合：

```js
// 关键图层声明（完整代码见 lab/dataviz-3d-workshop/deckgl-mapbox-layers.mjs）
export function buildDeckLayerSpecs(nodes, arcs) {
  return [
    {
      type: 'ArcLayer',
      id: 'global-flight-arcs',
      data: arcs,
      getSourcePosition: (d) => [d.from.lon, d.from.lat],
      getTargetPosition: (d) => [d.to.lon, d.to.lat],
      getSourceColor: [56, 189, 248, 220],
      getTargetColor: [167, 139, 250, 220],
      getWidth: (d) => Math.max(2, Math.min(6, d.qps / 300)),
      greatCircle: true,
    },
    {
      type: 'ColumnLayer',
      id: 'edge-node-columns',
      data: nodes,
      diskResolution: 12,
      radius: 45000,
      extruded: true,
      elevationScale: 80,
      getPosition: (d) => [d.lon, d.lat],
      getElevation: (d) => d.qps,
      pickable: true,
    },
  ];
}
```

把这两个图层塞进 `@deck.gl/mapbox` 的 `MapboxOverlay({ interleaved: true, layers })`，就能在 Mapbox 的 3D 建筑和地名标注之间正确完成深度遮挡（不会浮在文字上方）。

## 验收

在仓库目录运行配套数学与图层单测：

```bash
node --test lab/dataviz-3d-workshop/geo-math.test.mjs
```

- [ ] 极点、赤道与北京/硅谷经纬度转换误差 `< 1e-6`，球面半径守恒。
- [ ] 任意跨洲飞线中点半径严格大于 `R + 0.35`，不存在穿入地球内部的现象。
- [ ] 在 [在线大屏](https://haolo.cloud/tools/dataviz) 拖转 3D 地球，所有节点能量柱均垂直于球面，无偏斜。

[下一篇 · 数字孪生沙盘与射线拾取交互](/blog/posts/dataviz-3d-workshop-03-digital-twin/)
