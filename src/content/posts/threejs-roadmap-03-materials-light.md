---
title: "Three.js 03 · 材质、灯光、色彩与阴影"
published: 2026-12-07T09:00:00+08:00
description: "用相同几何体对照颜色、光照、粗糙度和阴影，建立可复查的材质排查顺序。"
tags: ["Three.js","PBR","色彩管理"]
category: Three.js学习路线
draft: false
---

本章用同一块设备外壳做三个对照。固定相机和物体位置，每轮只调整一个变量。这样遇到模型偏暗、颜色偏灰或阴影缺失时，可以先缩小问题范围。

**开始前的画面** · 打开上一章的 `inspection-viewer`。确认立方体会自己转，鼠标拖动能改变视角，「复位视角」能重新取景。下面先改成固定物体、可拖动相机，再分别验证换材质、加灯和投影。

## 第 1 步 · 停止立方体自转，保留鼠标控制

在 `src/main.js` 的 `mount()` 底部找到 `renderer.setAnimationLoop((time) => { ... })`。**整段替换**成下面的代码。原来的 `cube.rotation.y = time / 1800` 会逐帧改变物体方向。删掉这一行后，`controls.update()` 仍负责相机缓动，`renderer.render()` 仍然出图。

```js
renderer.setAnimationLoop(() => {
  controls.update()
  renderer.render(scene, camera)
})
```

**预期** · 保存并刷新后，松开鼠标时立方体保持静止。拖动和缩放仍然有效。点「复位视角」，把相机放回可重复比较的位置。

## 第 2 步 · 直接替换立方体的材质

在同一个 `mount()` 中找到 `const material = new THREE.MeshBasicMaterial({ color: "#2874a6" })`。**只替换这条材质声明**，下方的 `const cube = new THREE.Mesh(geometry, material)` 保留。新旧声明都叫 `material`，所以清理函数里的 `material.dispose()` 同样保留。

```js
const material = new THREE.MeshStandardMaterial({
  color: "#2874a6",
  metalness: 0.15,
  roughness: 0.45,
})
```

**预期** · 立方体会明显变暗，相机仍能转动。`MeshBasicMaterial` 直接显示颜色，`MeshStandardMaterial` 用光照计算表面的亮度。改动已经生效，下一步给它补灯。 [MeshStandardMaterial](https://threejs.org/docs/pages/MeshStandardMaterial.html)

## 第 3 步 · 加两盏灯，验证材质会受光

在 `mount()` 里找到 `const resize = () => {`。在整个 `resize` 函数前面新增两盏灯。半球光给物体提供柔和的底光，方向光从右上方照出亮暗差别。

```js
const fill = new THREE.HemisphereLight(0xebf3ff, 0x354e60, 1.4)
const keyLight = new THREE.DirectionalLight(0xffffff, 2.4)
keyLight.position.set(3, 4, 5)
scene.add(fill, keyLight)
```

**预期** · 蓝色立方体重新亮起来，不同朝向的面有不同亮度。画面仍暗时，先看最后一行有没有把灯加进当前的 `scene`。保持同一视角，把 `roughness` 从 `0.45` 改为 `0.9` 对照表面反射，再恢复原值。

## 第 4 步 · 添加地板和阴影

把下面代码接在 `scene.add(fill, keyLight)` 后面。这里让方向光和立方体投射阴影，地板负责接收。地板旋转后铺在 XZ 平面上，`y = -0.5` 对应单位立方体的底面。

```js
renderer.shadowMap.enabled = true
keyLight.castShadow = true
cube.castShadow = true

const floor = new THREE.Mesh(
  new THREE.PlaneGeometry(8, 8),
  new THREE.MeshStandardMaterial({ color: "#ced9e3" }),
)
floor.rotation.x = -Math.PI / 2
floor.position.y = -0.5
floor.receiveShadow = true
scene.add(floor)
```

在 `mount()` 末尾的清理函数里，找到 `material.dispose()`。紧接着加上这三行，再保留后面的控制器与渲染器清理。

```js
floor.geometry.dispose()
floor.material.dispose()
keyLight.shadow.dispose()
```

**预期** · 地板出现，立方体下方出现阴影。试着临时改成 `floor.receiveShadow = false`，阴影消失但立方体仍然受光。验证后把它改回 `true`。 [官方阴影手册](https://threejs.org/manual/pages/shadows.html)

## 读到贴图颜色时再回来看

Three.js 在 Linear-sRGB 工作空间内进行光照计算。手动加载 PNG/JPEG 颜色贴图时，用 `texture.colorSpace = THREE.SRGBColorSpace` 指定颜色空间。法线、粗糙度等数据贴图通常保留 `NoColorSpace`。下一章用 `GLTFLoader` 加载随工程提供的模型，由加载器处理 glTF 的贴图语义。 [官方色彩管理手册](https://threejs.org/manual/pages/color-management.html)

## 练习与验收

1. 保存三个相同角度的画面：基础材质、标准材质无灯、标准材质有灯。解释每个变化来自哪里。
2. 只改粗糙度，比较高光范围。固定光源、背景、曝光与设备朝向。
3. 分别关掉光源投影、物体投影、地板接收，再逐一恢复。指出每个开关负责哪一层。

**带到下一章** · 保留灯、地板、相机控制和 `frameObject()`。下一章会用设备面板替换立方体，并指出要删掉的创建和清理代码。

[下一篇 · glTF 模型与动画](/blog/posts/threejs-roadmap-04-gltf-animation/) · [官方阴影手册](https://threejs.org/manual/pages/shadows.html)
