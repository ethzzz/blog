---
title: '05 · WebGL 性能预算、显存回收与交付验收'
published: 2026-12-10T09:25:00+08:00
description: '排查 3D 大屏最常见的显存泄漏、切标签页飞帧与高分屏卡顿问题，建立可量化的 WebGL 性能预算与上线验收清单。'
tags: [WebGL, Three.js, 性能优化, 显存管理, 交付验收]
category: 3D大屏可视化实战
draft: false
---

> [!NOTE]
> [上一篇：实时遥测与多行业切换](/blog/posts/dataviz-3d-workshop-04-realtime-telemetry/) · [项目总览](/blog/posts/dataviz-3d-workshop-00-overview/) · [合集](/blog/dataviz-3d-workshop/)

监控大屏常在电视墙或中控台连续跑 7×24 小时。哪怕每次切换场景只漏掉 2 MB 显存，或者高分屏按 3 倍 DPR 渲染，几小时后浏览器就会触发 `WebGL: CONTEXT_LOST_WEBGL` 直接黑屏。上线前必须把下面五条底线逐一验过。

## 1. 显存回收：Three.js 不会靠 GC 释放 GPU 资源

JavaScript 垃圾回收器只管堆内存，不管显卡里的 `BufferGeometry`、材质和纹理。切换 3D 场景或离开页面时，必须在 `useEffect` cleanup 里按固定顺序回收：

```ts
function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const mat = mesh.material;
    if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
    else if (mat) mat.dispose();
  });
}

// useEffect cleanup
return () => {
  cancelAnimationFrame(rafId);
  ro.disconnect();
  controls.dispose();
  disposeObjectTree(scene);
  renderer.dispose();
};
```

> 排查技巧：在开发期把 `renderer.info.memory`（包含 `geometries` 与 `textures` 计数）打印到控制台，连续在 4 个行业场景之间来回切 10 次，计数必须保持平稳，不能线性上涨。

## 2. 四条硬性能预算

| 风险点 | 症状 | 强制守卫写法 |
| --- | --- | --- |
| 高分屏过采样 | 4K/Mac Retina 屏 GPU 占用飙升到 90% | `renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))` |
| 后台切回飞帧 | 切走浏览器标签 1 分钟再切回，`dt` 变成 60 秒导致粒子瞬间飞出视野 | `const dt = Math.min(0.05, (now - lastTime) / 1000)` |
| 过多 Draw Call | 城市建筑群或海量光点逐个 `new Mesh` 导致帧率跌破 30 FPS | 超过 200 个同构网格改用 `THREE.InstancedMesh` 或 Deck.gl GPU 图层 |
| 帧率黑盒 | 出了卡顿不知道是 WebGL 还是 ECharts 拖慢 | 在渲染循环里每秒统计真实帧数，直接在舞台右上角展示 `WebGL XX FPS` |

## 3. ECharts 与 WebGL 共存时的防抖原则

- ECharts 实例选择 `renderer: 'canvas'`（避免 SVG 模式在大屏高频刷新下反复重建 DOM 节点）；
- 当一屏同时存在 4~6 张动态图表时，刷新节奏控制在 `1.5s ~ 3s` 一跳即可，没必要 60 FPS 重绘折线图；
- 监听 `document.visibilitychange`，页面不可见时可自动暂停非必要的遥测定时器，减少后台笔记本发热。

## 4. 完整交付验收清单

先运行配套逻辑与图层校验单测：

```bash
node --test lab/dataviz-3d-workshop/geo-math.test.mjs
```

再在浏览器对照 [在线大屏](https://haolo.cloud/tools/dataviz) 逐项打勾：

- [ ] **首屏打包**：首页未加载 `three` 与 `echarts`；进入 `/tools/dataviz` 正常懒加载并渲染。
- [ ] **全视口布局**：桌面端铺满 `100vw × 100vh` 无滚动条；全屏与退出全屏后图表与 3D 比例无畸变。
- [ ] **地理与孪生场景**：云原生 3 子模式 + 智慧城市 + 智慧能源 + 智能制造全部可流畅旋转、缩放与点击拾取。
- [ ] **交互防误触**：拖拽旋转松手不误弹详情卡；定格与暂停实时流不触发 WebGL 重建。
- [ ] **长稳与显存**：在 4 个行业间连续切换 10 轮以上，控制台零 `WebGL` 警告、无 `CONTEXT_LOST`，桌面端帧率稳定在 `50~60 FPS`。

[返回项目总览](/blog/posts/dataviz-3d-workshop-00-overview/) · [3D 大屏实战合集](/blog/dataviz-3d-workshop/) · [项目实践](/blog/projects/)
