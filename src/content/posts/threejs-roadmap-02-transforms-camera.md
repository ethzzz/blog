---
title: "Three.js 02 · 坐标变换、相机与自动取景"
published: 2026-12-07T09:00:00+08:00
description: "用分组搭建设备部件，验证局部与世界坐标，再用包围盒为不同尺寸的模型取景。"
tags: ["Three.js","矩阵","相机"]
category: Three.js学习路线
draft: false
---

把第 01 篇的立方体当作设备部件。将它挂到一个用来搬动整台设备的父组，再为对象大小不同的资产提供聚焦功能。

**从哪改** · 打开上一章的 `src/main.js`。先用父组替换 `scene.add(cube)`，观察两种坐标。再加控制器，最后添加取景函数。每完成一步就刷新一次，参考工程切到 02 可以对照拖动和复位。

## 第 1 步 · 把立方体挂到父组

打开 `src/main.js`，在 `mount()` 中找到紧跟 `const cube = new THREE.Mesh(geometry, material)` 的 `scene.add(cube)`。只把 `scene.add(cube)` 这一行替换为下面的代码。`cube.position` 是相对父组的坐标，世界坐标还要经过父组的旋转和平移。

```js
const assembly = new THREE.Group()
scene.add(assembly)
assembly.add(cube)
assembly.position.set(2, 0, 0)
assembly.rotation.y = Math.PI / 2
cube.position.set(1, 0, 0)
console.log(cube.position.toArray())
console.log(cube.getWorldPosition(new THREE.Vector3()).toArray())
```

保存后打开浏览器控制台。预期两行依次是 `[1, 0, 0]` 和接近 `[2, 0, -1]` 的数组。若 Y 发生了变化，检查是否把 `assembly.rotation.y` 写成了 `assembly.position.y`。前者操作旋转，后者操作高度。

## 第 2 步 · 加上拖动视角

在 `src/main.js` 顶部的 Three.js 导入下面加一行。

```js
import { OrbitControls } from "three/addons/controls/OrbitControls.js"
```

回到 `mount()`，在刚才两行 `console.log()` 后面、`const resize` 前面新增控制器。这里把观察目标设为立方体的世界坐标。

```js
const controls = new OrbitControls(camera, renderer.domElement)
controls.target.copy(cube.getWorldPosition(new THREE.Vector3()))
controls.enableDamping = true
controls.update()
```

找到原来的 `renderer.setAnimationLoop(...)`，整段替换成下方代码。在 `mount()` 末尾的清理函数中，把 `controls.dispose()` 加在 `renderer.dispose()` 前面。

```js
renderer.setAnimationLoop((time) => {
  cube.rotation.y = time / 1800
  controls.update()
  renderer.render(scene, camera)
})
```

保存后按住鼠标左键拖动画布，再滚动滚轮。预期可以绕立方体转动和缩放，松手后有短暂的缓动。

## 第 3 步 · 按设备尺寸自动取景

把下列函数新增在 `function mount()` 的外面，例如紧挨着文件末尾的 `try { ... }` 上方。它根据设备的世界空间包围球估算相机距离。

```js
function frameObject(root, camera, controls) {
  const bounds = new THREE.Box3().setFromObject(root)
  if (bounds.isEmpty()) return
  const { center, radius } = bounds.getBoundingSphere(new THREE.Sphere())
  if (radius <= 0) return

  const vertical = THREE.MathUtils.degToRad(camera.getEffectiveFOV()) / 2
  const horizontal = Math.atan(Math.tan(vertical) * camera.aspect)
  const distance = 1.2 * radius / Math.sin(Math.min(vertical, horizontal))
  const direction = new THREE.Vector3(2, 1.3, 3).normalize()
  camera.position.copy(center).addScaledVector(direction, distance)
  camera.near = Math.max(0.001, distance - 2 * radius)
  camera.far = distance + 4 * radius
  camera.updateProjectionMatrix()
  controls.target.copy(center)
  controls.update()
  controls.saveState()
}
```

在 `mount()` 底部找到 `observer.observe(viewport)` 和下一行 `resize()`，在 `resize()` **后面**加入这次调用，动画循环留在其后。取景第一个参数是 Three.js 父组 `assembly`。传入页面上的 `canvas` 会让包围盒读取不到三维对象的世界矩阵，出现 `object.updateWorldMatrix is not a function`。

```js
observer.observe(viewport)
resize()
frameObject(assembly, camera, controls)
```

需要手动复位时，在 `index.html` 的 `<p id="status" role="status"></p>` 上方新增按钮。

```html
<button id="reset-view" type="button">复位视角</button>
```

在 `frameObject(assembly, camera, controls)` 后面接上按钮事件，并在 `mount()` 的清理函数中加入 `resetViewButton.removeEventListener("click", resetView)`。这里每次点击都按当前容器宽高重新取景。

```js
const resetViewButton = document.querySelector("#reset-view")
const resetView = () => frameObject(assembly, camera, controls)
resetViewButton.addEventListener("click", resetView)
```

保存后拖动画面，再点「复位视角」。预期立方体回到画面中央。相机的近远裁剪也随取景更新。后续给场景加地板或运动部件时，可根据需要给裁剪范围留余量。

## 练习与验收

1. 把子几何体换成宽 8、高 1 的矩形，再把视口改成竖屏比例。重新取景后能看到完整外轮廓。
2. 让设备偏离原点，再旋转相机。交互中心应跟随设备。点「复位视角」能回到完整取景。
3. 试着只改父组的旋转，验证子部件的局部坐标保持原值，世界坐标可预测。

**带到下一章** · 保留组、控制器和 `frameObject`，把实验里故意拉宽的立方体尺寸恢复。

[下一篇 · 材质、灯光和色彩](/blog/posts/threejs-roadmap-03-materials-light/) · [Object3D](https://threejs.org/docs/pages/Object3D.html) · [OrbitControls](https://threejs.org/docs/pages/OrbitControls.html)
