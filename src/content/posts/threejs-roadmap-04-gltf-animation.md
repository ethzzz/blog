---
title: "Three.js 04 · glTF 模型加载、替换与动画"
published: 2026-12-07T09:00:00+08:00
description: "加载一份自带部件信息和动画的模型，处理失败、过期请求、镜头取景及动画销毁。"
tags: ["Three.js","glTF","AnimationMixer"]
category: Three.js学习路线
draft: false
---

本章用路线附带的设备面板替换立方体。模型有两个部件，右侧盖板带一段往返动画。不依赖远程纹理或解码器。

**从哪改** · 先移除上一章的立方体创建、挂载与旋转代码，并同步移除对应的清理项。灯光、地板、相机和尺寸观察器继续沿用。把模型加载与释放写进新文件 `src/model-slot.js`，再回到 `mount()` 把它接进去。先保证模型出现，再让右侧盖板动起来。

## 准备资产和加载状态

将 [练习面板模型](/blog/threejs-roadmap/models/inspection-panel.gltf) 保存为实验项目中的 `public/models/inspection-panel.gltf`。用 Vite 的 `import.meta.env.BASE_URL` 拼公开资源地址，后续部署到子路径时可保留资源前缀。浏览器的 Network 能分别帮助确认 HTTP 与解码问题，应用界面则保留可操作的重试入口。

glTF 可能分开放 JSON、二进制和纹理。GLB 是二进制容器，常用来打包资源，但仍应检查实际资产的依赖。遇到压缩扩展时按声明配置解码器。Draco 和 Meshopt 用于网格数据，KTX2 处理纹理。先使用本章的无压缩样本，验证基础链路。 [GLTFLoader 官方接口](https://threejs.org/docs/pages/GLTFLoader.html)

## 实现可以反复替换的模型槽

保留 03 的光照与相机。移除第一章的立方体并释放其专用资源。在 `src/model-slot.js` 写下这个模块。示例资源由单个槽独占，按几何和材质对象去重清理。回调 `onModel` 可以用来取景和更新部件列表。

```js title="src/model-slot.js"
import { AnimationMixer } from "three"
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js"

function releasePanel(root) {
  const geometries = new Set()
  const materials = new Set()
  root.traverse((node) => {
    if (!node.isMesh) return
    geometries.add(node.geometry)
    for (const material of [node.material].flat()) materials.add(material)
  })
  root.removeFromParent()
  for (const geometry of geometries) geometry.dispose()
  for (const material of materials) material.dispose()
}

export function createModelSlot(scene, { onModel, onStatus }) {
  const loader = new GLTFLoader()
  let revision = 0
  let closed = false
  let root
  let mixer

  function clear() {
    if (!root) return
    mixer?.stopAllAction()
    mixer?.uncacheRoot(root)
    releasePanel(root)
    root = undefined
    mixer = undefined
  }

  async function load(url) {
    if (closed) return
    const request = ++revision
    onStatus("加载中")

    let gltf
    try {
      gltf = await loader.loadAsync(url)
    } catch (error) {
      if (!closed && request === revision) onStatus("加载失败，可以重试", error)
      return
    }

    if (closed || request !== revision) {
      releasePanel(gltf.scene)
      return
    }

    clear()
    root = gltf.scene
    root.traverse((node) => {
      if (node.isMesh) node.castShadow = true
    })
    scene.add(root)
    if (gltf.animations.length) {
      mixer = new AnimationMixer(root)
      mixer.clipAction(gltf.animations[0]).play()
    }
    onModel(root)
    onStatus("模型已就绪")
  }

  return {
    load,
    update: (delta) => mixer?.update(delta),
    dispose() {
      closed = true
      revision++
      clear()
    },
  }
}
```

版本号只决定哪个结果有权替换画面。未被采用的结果仍要释放。当前请求失败时保留原模型，界面可告知用户本次切换未成功。如果应用支持带贴图、骨骼或多个共享场景的资产，继续用下一阶段的所有权规则扩展清理。

## 挂到现有的一条渲染循环

将导入放在 `src/main.js` 顶部，在 `mount()` 中创建槽。加载完成后取景，帧时间用秒更新 mixer。用下方回调替换原帧回调，卸载时先停止动画循环，再调用 `slot.dispose()`。

```js
import { createModelSlot } from "./model-slot.js"

const slot = createModelSlot(scene, {
  onModel: (root) => frameObject(root, camera, controls),
  onStatus: (message) => { status.textContent = message },
})
const panelUrl = import.meta.env.BASE_URL + "models/inspection-panel.gltf"
void slot.load(panelUrl)

let previousTime
renderer.setAnimationLoop((time) => {
  const delta = previousTime === undefined
    ? 0
    : Math.min((time - previousTime) / 1000, 0.05)
  previousTime = time
  slot.update(delta)
  controls.update()
  renderer.render(scene, camera)
})
```

`AnimationClip` 描述关键帧，`AnimationAction` 管某段动作的播放状态，`AnimationMixer` 根据时间推进并混合动作。本例限制单帧增量，回到后台标签页时减少突然跳跃。若是要求与真实时钟对齐的展示，需要另行计算目标播放时间。 [AnimationMixer 官方接口](https://threejs.org/docs/pages/AnimationMixer.html)

## 练习与验收

1. 检查模型的两个部件名和盖板运动，左侧基板在播放时保持静止。
2. 首次成功后换一个不存在的本地地址。原模型应留在画面里，错误区显示失败。恢复正确地址后可重试。
3. 用受控的两次加载验证慢结果最后返回的情况。画面只能采用最新一次加载，卸载后返回的结果也会清理。

**带到下一章** · 在 `onModel(root)` 留下保存当前模型的入口。参考工程的 04 可以试一次「模拟加载失败」，确认旧模型留在画面上。

[下一篇 · 射线拾取与交互](/blog/posts/threejs-roadmap-05-picking-ui/)
