---
title: "Three.js 01 · 画出第一帧"
published: 2026-12-07T09:00:00+08:00
description: "用 Vite 搭建独立实验，理解 Scene、Camera、Renderer，并实现自适应画布和生命周期清理。"
tags: ["Three.js","WebGL","Vite"]
category: Three.js学习路线
draft: false
---

本章交付一个会转动的立方体。完成后，你应该能把黑屏定位到容器尺寸、相机取景或图形上下文中的一层。

**这一步先看什么** · 在[参考工程](/blog/threejs-roadmap/lab.tar.gz)中切到 01，确认你能看到一个转动的蓝色立方体。然后创建自己的工程，先写 HTML 固定容器高度，再接渲染器。第一轮只通过「能画出来、缩放不变形」两项检查。

## 建立实验项目

使用 Node.js 24。在终端创建一个原生 JavaScript 项目，进入目录后安装依赖。使用 PowerShell 时，可用 `npm.cmd` 执行同样的命令。

```bash
npm create vite@latest inspection-viewer -- --template vanilla
cd inspection-viewer
npm install
npm install --save-exact three@0.187.0
npm run dev
```

把项目根目录的 `index.html` 改为下面这样，再创建 `src/main.js`。容器占据明确的高度，画布的 CSS 宽高与容器一致。

```html title="index.html"
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>设备面板查看器</title>
    <style>
      body { margin: 0; font: 16px system-ui; background: #eef2f7; color: #172033; }
      main { margin: auto; padding: 1rem; max-width: 72rem; }
      #viewport { height: min(65vh, 34rem); border: 1px solid #b6c4d3; }
      #stage { display: block; width: 100%; height: 100%; }
    </style>
  </head>
  <body>
    <main>
      <h1>设备面板查看器</h1>
      <div id="viewport"><canvas id="stage" aria-label="三维预览"></canvas></div>
      <p id="status" role="status"></p>
    </main>
    <script type="module" src="/src/main.js"></script>
  </body>
</html>
```

## 场景、相机和渲染器

`Scene` 保存物体层级，`PerspectiveCamera` 负责把相机视野内的物体投影到画布，`WebGLRenderer` 把这一帧交给 WebGL 2。立方体的 `Mesh` 由几何数据与材质组成。这里用 `MeshBasicMaterial`，可以先验证相机和几何，灯光留到第 03 篇。

```js title="src/main.js"
import * as THREE from "three"

const canvas = document.querySelector("#stage")
const viewport = document.querySelector("#viewport")
const status = document.querySelector("#status")

function mount() {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
  const scene = new THREE.Scene()
  scene.background = new THREE.Color("#e5edf7")
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 50)
  camera.position.set(2, 1.5, 4)
  camera.lookAt(0, 0, 0)

  const geometry = new THREE.BoxGeometry(1, 1, 1)
  const material = new THREE.MeshBasicMaterial({ color: "#2874a6" })
  const cube = new THREE.Mesh(geometry, material)
  scene.add(cube)

  const resize = () => {
    const { clientWidth: width, clientHeight: height } = viewport
    if (width === 0 || height === 0) return
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.setSize(width, height, false)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
  }

  const observer = new ResizeObserver(resize)
  observer.observe(viewport)
  resize()
  renderer.setAnimationLoop((time) => {
    cube.rotation.y = time / 1800
    renderer.render(scene, camera)
  })
  status.textContent = "三维预览已就绪"

  return () => {
    observer.disconnect()
    renderer.setAnimationLoop(null)
    geometry.dispose()
    material.dispose()
    renderer.dispose()
  }
}

try {
  const dispose = mount()
  import.meta.hot?.dispose(dispose)
} catch (error) {
  console.error(error)
  status.textContent = "无法启动三维预览。请检查浏览器的 WebGL 2 支持。"
}
```

## 练习与验收

1. 将容器临时改窄一半，立方体仍应保持比例。检查 `camera.aspect` 和实际容器宽高一致。
2. 将相机的 `far` 临时降到 `1`，确认立方体消失而背景依然可见。恢复后解释相机裁剪范围。
3. 将 `devicePixelRatio` 上限从 `2` 改为 `1`，在高 DPI 模拟下对比 `canvas.width` 与 `canvas.clientWidth`。记录绘图缓冲区像素数，CSS 尺寸保持一致。

**带到下一章** · 保留这个 `mount()`、尺寸观察器和销毁入口，下一章直接改 `src/main.js`。做完第 2 项后记得恢复相机裁剪范围。

[下一篇 · 坐标、变换和相机](/blog/posts/threejs-roadmap-02-transforms-camera/) · [创建场景](https://threejs.org/manual/pages/creating-a-scene.html) · [响应式画布](https://threejs.org/manual/pages/responsive.html)
