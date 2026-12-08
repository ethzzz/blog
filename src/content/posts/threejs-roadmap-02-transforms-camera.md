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

## 从局部坐标算到世界坐标

在场景中加入父组，并用控制台验证下面的实验。`cube.position` 是相对父组的坐标。父组平移和旋转后，子部件局部坐标仍为 `(1, 0, 0)`，世界坐标则需要经过整条父子链变换。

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

世界坐标预期接近 `(2, 0, -1)`。用浮点误差范围比较。将世界坐标转回局部坐标时先明确坐标属于哪个节点，例如 `assembly.worldToLocal(world.clone())` 得到相对父组的位置。可编辑枢轴通常用一层组表示，在组内调整几何体的位置。

## 让相机绕设备转动

把 `OrbitControls` 的导入放在 `src/main.js` 顶部，将创建控制器的代码放在 `mount()` 的父组实验后面。将目标设为设备中心，在现有动画回调内加入 `controls.update()`。在原来的销毁函数里加上 `controls.dispose()`。

```js
import { OrbitControls } from "three/addons/controls/OrbitControls.js"

const controls = new OrbitControls(camera, renderer.domElement)
controls.target.copy(assembly.getWorldPosition(new THREE.Vector3()))
controls.enableDamping = true
controls.update()
```

透视相机适合视距感明显的预览。正交相机适合尺寸对照与工程视图，物体的投影大小与深度无关。切换投影时各自维护视野参数，再更新投影矩阵。

## 用包围球做保守取景

把下列 `frameObject` 放在 `mount()` 外面。在 `mount()` 里的首次 `resize()` 后调用它，此时相机已有正确的宽高比。它通过世界空间包围球和较窄的一侧视角估算距离。切换或缩窄容器后可以重新聚焦。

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

裁剪范围要同时照顾场景的地板、远景与允许缩放的范围。这里先服务于单个设备预览。动画会改变边界时，应选择业务认可的取景时刻，或者为运动部件预留空间。

## 练习与验收

1. 把子几何体换成宽 8、高 1 的矩形，再把视口改成竖屏比例。重新取景后能看到完整外轮廓。
2. 让设备偏离原点，再旋转相机。交互中心应跟随设备。按钮触发 `controls.reset()` 时回到上次保存的取景。
3. 试着只改父组的旋转，验证子部件的局部坐标保持原值，世界坐标可预测。

**带到下一章** · 保留组、控制器和 `frameObject`，把实验里故意拉宽的立方体尺寸恢复。

[下一篇 · 材质、灯光和色彩](/blog/posts/threejs-roadmap-03-materials-light/) · [Object3D](https://threejs.org/docs/pages/Object3D.html) · [OrbitControls](https://threejs.org/docs/pages/OrbitControls.html)
