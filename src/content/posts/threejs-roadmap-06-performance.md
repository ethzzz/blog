---
title: "Three.js 06 · 性能测量、实例化与资源释放"
published: 2026-12-07T09:00:00+08:00
description: "在固定条件下对照绘制次数和帧时间，处理重复实例、按需渲染与 GPU 资源生命周期。"
tags: ["Three.js","InstancedMesh","性能"]
category: Three.js学习路线
draft: false
---

本章先回答一个具体问题：当查看器里有 300 个重复标记时，卡在 JavaScript、提交绘制，还是像素填充？先保存基线，再各自改变一个变量。画面必须保持同样的标记数量和视角，性能数字才可比较。

**开始前的状态** · 第 05 篇的设备面板仍能加载和选择部件。本章在同一项目新增 `perf.html` 和 `src/performance.js`。测完以后，回到原来的首页继续做第 07 篇。

## 记录有上下文的基线

| 观察项 | 记录方式 | 能回答的问题 |
|---|---|---|
| 帧时间 | 预热后按帧记录时间差，报告中位数和 P95 | 是否存在持续卡顿或偶发长帧 |
| Calls / triangles | 在相同渲染配置下读取 `renderer.info.render` | 绘制提交量或几何工作是否变化 |
| 像素 | 记录绘图缓冲宽高与 DPR | 降分辨率是否明显影响帧时间 |
| 资源数 | 记录重复加载、替换、卸载后的 textures / geometries | 是否随次数持续增长 |

`renderer.info.memory` 是对象计数。GPU 耗时与显存字节需要专门工具或能力支持。用 `performance.now()` 从调用前后测到的首先是 CPU 侧观测，别把它当成 GPU 已完成画面的时间。

## 用实例化对照绘制次数

### 第 1 步 · 建立独立的实验页

在项目根目录新增 `perf.html`，与原来的 `index.html` 并排。把下方内容整份贴进去。

```html title="perf.html"
<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Three.js 性能对照</title>
  <style>
    body { margin: 1rem; font: 16px system-ui; }
    #perf-stage { width: 100%; height: min(65vh, 32rem); display: block; }
  </style>
</head>
<body>
  <h1>300 个标记的绘制对照</h1>
  <button id="normal-mesh" type="button">普通网格</button>
  <button id="instanced-mesh" type="button">实例化</button>
  <button id="toggle-dpr" type="button">将 DPR 上限设为 1</button>
  <p><output id="perf-stats">正在初始化</output></p>
  <canvas id="perf-stage" aria-label="标记对照画布"></canvas>
  <script type="module" src="/src/performance.js"></script>
</body>
</html>
```

### 第 2 步 · 在同一位置画两组标记

新增 `src/performance.js`，完整内容如下。`showMarkers(false)` 会创建 300 个 Mesh，`showMarkers(true)` 会创建一个包含 300 个实例的 Mesh。两种模式使用同一份几何、材质和位置计算。切换时只移除上一组，最后卸载页面时统一释放共享资源。

```js title="src/performance.js"
import * as THREE from "three"

const canvas = document.querySelector("#perf-stage")
const stats = document.querySelector("#perf-stats")
const dprButton = document.querySelector("#toggle-dpr")
const events = new AbortController()
const eventOptions = { signal: events.signal }

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
const scene = new THREE.Scene()
scene.background = new THREE.Color("#e5edf7")
const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 60)
camera.position.set(4, 6, 7)
camera.lookAt(0, 0, 0)

const geometry = new THREE.BoxGeometry(0.12, 0.2, 0.12)
const material = new THREE.MeshBasicMaterial({ color: "#0e7490" })
const markerCount = 300
let markerRoot
let instances
let pixelRatioCap = 2
let previousTime
let warmupFrames = 0
let frameTimes = []

function restartMeasurement() {
  previousTime = undefined
  warmupFrames = 0
  frameTimes = []
  stats.textContent = "正在预热并采样"
}

function showMarkers(instanced) {
  markerRoot?.removeFromParent()
  instances?.dispose()
  markerRoot = new THREE.Group()
  instances = instanced ? new THREE.InstancedMesh(geometry, material, markerCount) : null
  const transform = new THREE.Matrix4()

  for (let i = 0; i < markerCount; i++) {
    const x = ((i % 20) - 9.5) * 0.24
    const z = (Math.floor(i / 20) - 7) * 0.24
    if (instances) {
      transform.makeTranslation(x, 0.1, z)
      instances.setMatrixAt(i, transform)
    } else {
      const marker = new THREE.Mesh(geometry, material)
      marker.position.set(x, 0.1, z)
      markerRoot.add(marker)
    }
  }

  if (instances) {
    instances.instanceMatrix.needsUpdate = true
    instances.computeBoundingSphere()
    markerRoot.add(instances)
  }
  scene.add(markerRoot)
  restartMeasurement()
}

function resize() {
  const { clientWidth: width, clientHeight: height } = canvas
  if (!width || !height) return
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, pixelRatioCap))
  renderer.setSize(width, height, false)
  camera.aspect = width / height
  camera.updateProjectionMatrix()
  restartMeasurement()
}

renderer.setAnimationLoop((time) => {
  const interval = previousTime === undefined ? 0 : time - previousTime
  previousTime = time
  renderer.render(scene, camera)

  if (warmupFrames < 30) {
    warmupFrames++
    return
  }
  if (frameTimes.length >= 60 || interval <= 0) return
  frameTimes.push(interval)
  if (frameTimes.length === 60) {
    const sorted = [...frameTimes].sort((a, b) => a - b)
    const median = (sorted[29] + sorted[30]) / 2
    const p95 = sorted[56]
    const { calls, triangles } = renderer.info.render
    stats.textContent = `Calls ${calls} · triangles ${triangles} · ${canvas.width} × ${canvas.height} · 中位数 ${median.toFixed(1)} ms · P95 ${p95.toFixed(1)} ms`
  }
})

document.querySelector("#normal-mesh").addEventListener("click", () => showMarkers(false), eventOptions)
document.querySelector("#instanced-mesh").addEventListener("click", () => showMarkers(true), eventOptions)
dprButton.addEventListener("click", () => {
  pixelRatioCap = pixelRatioCap === 2 ? 1 : 2
  dprButton.textContent = `将 DPR 上限设为 ${pixelRatioCap === 2 ? 1 : 2}`
  resize()
}, eventOptions)

const observer = new ResizeObserver(resize)
observer.observe(canvas)
showMarkers(false)
resize()

import.meta.hot?.dispose(() => {
  observer.disconnect()
  events.abort()
  renderer.setAnimationLoop(null)
  markerRoot?.removeFromParent()
  instances?.dispose()
  geometry.dispose()
  material.dispose()
  renderer.dispose()
})
```

### 第 3 步 · 看数字并解释它

打开 Vite 开发地址下的 `/perf.html`，例如 `http://localhost:5173/perf.html`。保持页面在前台，稍等一会儿让预热和采样完成。先记「普通网格」的 Calls，再点「实例化」并记录新数字。预期绿色标记的位置和数量一致，Calls 从数百次降到约 1 次，三角面数量相近。帧间隔可能都在显示器的刷新周期附近。 [InstancedMesh 官方接口](https://threejs.org/docs/pages/InstancedMesh.html)

静止展品可采用按需渲染，首次挂载、控制器变化、尺寸变化、加载完成和选择变化都要安排重绘。只有动画、阻尼或自动旋转需要继续调度时，才让后续帧继续运行。多个事件合并为一帧，避免在 `change` 的同步回调里递归触发控制器更新。 [官方按需渲染指南](https://threejs.org/manual/pages/rendering-on-demand.html)

## 为资源指定所有者

| 持有方 | 卸载时要做什么 |
|---|---|
| 页面与控制器 | 结束动画循环，取消待执行的帧，解绑事件和观察器，销毁控制器 |
| 当前模型 | 停止 mixer，取消缓存引用，移出场景，释放独占几何和材质 |
| 贴图、阴影、后处理 | 单独释放实际持有的 Texture、阴影与 RenderTarget，或让创建它们的组件清理 |
| 共享资源仓库 | 等最后一个使用者离开再释放，缓存或引用计数要能解释这一点 |

第 04 篇的样本只拥有几何和材质。换成带纹理的 glTF 时，要把实际使用的贴图纳入所有权。自定义 shader uniforms、共享环境纹理、ImageBitmap 和骨骼资源按实际来源处理。`scene.remove()` 只改场景树，材料释放也不会替你清理纹理。渲染器可能保留内部缓存，检查重复操作后的趋势。 [官方资源销毁说明](https://threejs.org/manual/pages/how-to-dispose-of-objects.html)

## 练习与验收

1. 记录普通 Mesh 与实例化版的 Calls、triangles 和帧时间。解释结果对当前设备意味着什么。
2. 保持当前模式，点「将 DPR 上限设为 1」。在高 DPR 屏幕或 DevTools 的高 DPR 模拟下比较像素尺寸、Calls 和帧间隔，普通 DPR 1 屏幕上的结果可能相同。
3. 来回切换模式，再刷新页面。每次只看到一组绿色标记，Calls 回到当前模式的范围。沿代码找出哪一行会移除上一组，哪两行会释放整页共用的几何和材质。

**带到下一章** · 记下两种模式的数据，关闭 `/perf.html`，回到原来的首页。第 07 篇继续改 `index.html` 和 `src/main.js`。

[下一篇 · 交付 3D 查看器](/blog/posts/threejs-roadmap-07-viewer-project/)
