---
title: "Three.js 03 · 材质、灯光、色彩与阴影"
published: 2026-12-07T09:00:00+08:00
description: "用相同几何体对照颜色、光照、粗糙度和阴影，建立可复查的材质排查顺序。"
tags: ["Three.js","PBR","色彩管理"]
category: Three.js学习路线
draft: false
---

本章用同一块设备外壳做三个对照。固定相机和物体位置，每轮只调整一个变量。这样遇到模型偏暗、颜色偏灰或阴影缺失时，可以先缩小问题范围。

**从哪改** · 继续改 `src/main.js` 的 `mount()`。先暂停原来的自动旋转并保留视角控制，用标准材质替换原材质。确认变化后再加灯，最后才加地板与阴影。参考工程的 03 有「开关灯光」按钮可对照。

## 让几何体接收光照

在现有场景中给部件更换 `MeshStandardMaterial`，并加入两盏灯。把新材质和灯的生命周期纳入这一页的清理。第 01 篇的材质若没有其他使用者，可以在替换后释放。

```js
const litMaterial = new THREE.MeshStandardMaterial({
  color: "#2874a6",
  metalness: 0.15,
  roughness: 0.45,
})
cube.material = litMaterial

const fill = new THREE.HemisphereLight(0xebf3ff, 0x354e60, 1.4)
const keyLight = new THREE.DirectionalLight(0xffffff, 2.4)
keyLight.position.set(3, 4, 5)
scene.add(fill, keyLight)
```

`metalness` 描述表面往金属一侧的变化，`roughness` 影响反射的扩散范围。高金属度物体通常需要合适的环境照明才能表现出反射。用于产品外观时，应在同一套环境和曝光下比较材质。

## 让颜色经过正确的转换

Three.js 的光照计算在 Linear-sRGB 工作空间里进行。手动加载 PNG/JPEG 颜色贴图时，用 `texture.colorSpace = THREE.SRGBColorSpace` 标注基础颜色图；法线、粗糙度、金属度等贴图承载数值，通常保留 `NoColorSpace`。从 glTF 导入资源时，`GLTFLoader` 会按格式处理常见材质贴图。带后处理的管线再核对输出颜色转换的位置，避免应用两次。 [官方色彩管理手册](https://threejs.org/manual/pages/color-management.html)

图像暗时先验证贴图用途、灯光、曝光和输出转换。若只看个别材质，把它切成基础材质与其他部件对照；整场都变化时再查输出链。

## 加入能解释的阴影

在现有场景加入地板，启用渲染器阴影，让光源投射阴影、物体投射、地板接收。下面的地板大小适配入门立方体，放大设备时需要同步调整光源阴影相机的覆盖范围。

```js
renderer.shadowMap.enabled = true
keyLight.castShadow = true
cube.castShadow = true

const floor = new THREE.Mesh(
  new THREE.PlaneGeometry(8, 8),
  new THREE.MeshStandardMaterial({ color: "#ced9e3" }),
)
floor.rotation.x = -Math.PI / 2
floor.position.y = -0.75
floor.receiveShadow = true
scene.add(floor)
```

把地板的几何、材质和灯的阴影资源纳入销毁。阴影会额外渲染深度图，阴影相机过宽时同样大小的贴图分给每个局部的像素更少。出现锯齿时先收紧覆盖区域，再量化分辨率变化。

## 练习与验收

1. 保存三个相同角度的画面：基础材质、标准材质无灯、标准材质有灯。解释每个变化来自哪里。
2. 只改粗糙度，比较高光范围。固定光源、背景、曝光与设备朝向。
3. 分别关掉光源投影、物体投影、地板接收，再逐一恢复。指出每个开关负责哪一层。

**带到下一章** · 留下能照亮立方体的灯组、地板和取景函数。确认删除旧材质的清理项后，新的材质、地板和阴影资源都能在卸载时释放。

[下一篇 · glTF 模型与动画](/blog/posts/threejs-roadmap-04-gltf-animation/) · [官方阴影手册](https://threejs.org/manual/pages/shadows.html)
