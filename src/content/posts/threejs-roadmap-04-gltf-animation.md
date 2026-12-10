---
title: "Three.js 04 · glTF 模型加载、替换与动画"
published: 2026-12-07T09:00:00+08:00
description: "加载一份自带部件信息和动画的模型，处理失败、过期请求、镜头取景及动画销毁。"
tags: ["Three.js","glTF","AnimationMixer"]
category: Three.js学习路线
draft: false
---

本章用路线附带的设备面板替换立方体。模型有两个部件，右侧盖板带一段往返动画。不依赖远程纹理或解码器。

**开始前的画面** · 上一章的立方体静止，鼠标可以拖动相机，地板上有阴影。本章会用设备面板替换立方体，并加入「重新加载」和「模拟加载失败」按钮。

## 准备资产和加载状态

在练习项目中建好 `public/models`。打开链接后另存为 `inspection-panel.gltf`，确认文件路径是 `public/models/inspection-panel.gltf`，扩展名没有多一层 `.txt`。开发服务器运行时，可在终端显示的网址后加 `/models/inspection-panel.gltf`，确认浏览器能取得 glTF 文件。 [练习面板模型](/blog/threejs-roadmap/models/inspection-panel.gltf)

随后打开根目录的 `index.html`，在第 02 篇添加的「复位视角」按钮后面新增两个按钮。

```html
<button id="reload-model" type="button">重新加载模型</button>
<button id="fail-model" type="button">模拟加载失败</button>
```

glTF 可能分开放 JSON、二进制和纹理。GLB 是二进制容器，常用来打包资源，但仍应检查实际资产的依赖。遇到压缩扩展时按声明配置解码器。Draco 和 Meshopt 用于网格数据，KTX2 处理纹理。先使用本章的无压缩样本，验证基础链路。 [GLTFLoader 官方接口](https://threejs.org/docs/pages/GLTFLoader.html)

## 实现可以反复替换的模型槽

新增 `src/model-slot.js`，把这段代码整份贴进去。它负责加载面板、启动模型自带的第一段动画，并管理当前模型的几何和材质。回调 `onModel` 把加载成功的场景根节点交回主页面。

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

## 把立方体替换成面板

回到 `src/main.js`，在文件顶部现有导入后新增这一行。

```js
import { createModelSlot } from "./model-slot.js"
```

在 `mount()` 中按下面的位置删掉立方体相关代码。做完这些删除和下面的替换再保存。

1. 从 `const geometry = new THREE.BoxGeometry(1, 1, 1)` 删到 `const controls = new OrbitControls(...)` 的前一行。这个范围包含材质、立方体、父组和两行坐标日志。保留 `const controls`。
2. 删掉 `controls.target.copy(cube.getWorldPosition(new THREE.Vector3()))` 和 `cube.castShadow = true`。灯、地板和控制器仍留在原位，模型槽会为新加载的网格开启阴影。
3. 在清理函数里删掉单独的 `geometry.dispose()` 和 `material.dispose()`，保留 `floor.geometry.dispose()`、`floor.material.dispose()` 和灯光清理。

找到 `observer.observe(viewport)` 后的 `resize()`，保留这一行。把它后面从 `frameObject(assembly, camera, controls)` 开始，到旧的 `status.textContent = "三维预览已就绪"` 为止，整段替换成下面的代码。这里用 Vite 的 `BASE_URL` 拼模型地址，部署到子路径时也能沿用同一条路径规则。

```js
const panelUrl = import.meta.env.BASE_URL + "models/inspection-panel.gltf"
const failUrl = import.meta.env.BASE_URL + "models/unavailable.gltf"
const resetViewButton = document.querySelector("#reset-view")
const reloadButton = document.querySelector("#reload-model")
const failButton = document.querySelector("#fail-model")
let modelRoot = null
const slot = createModelSlot(scene, {
  onModel(root) {
    modelRoot = root
    frameObject(root, camera, controls)
  },
  onStatus(message) {
    status.textContent = message
  },
})

const resetView = () => {
  if (modelRoot) frameObject(modelRoot, camera, controls)
}
const reloadModel = () => { void slot.load(panelUrl) }
const failModel = () => { void slot.load(failUrl) }
resetViewButton.addEventListener("click", resetView)
reloadButton.addEventListener("click", reloadModel)
failButton.addEventListener("click", failModel)
reloadModel()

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

在原清理函数里保留 `resetViewButton.removeEventListener("click", resetView)`。找到 `renderer.setAnimationLoop(null)`，紧接着新增这三行。

```js
slot.dispose()
reloadButton.removeEventListener("click", reloadModel)
failButton.removeEventListener("click", failModel)
```

**预期** · 刷新后状态先是「加载中」，随后显示「模型已就绪」。基板留在原处，盖板来回转动。点「模拟加载失败」时，状态显示「加载失败，可以重试」，上一次加载的面板仍在。点「重新加载模型」恢复状态。如果一直看不到模型，在浏览器 Network 中查看 `inspection-panel.gltf` 的请求结果，再核对文件路径。

`AnimationClip` 描述关键帧，`AnimationAction` 管某段动作的播放状态，`AnimationMixer` 根据时间推进并混合动作。本例限制单帧增量，回到后台标签页时减少突然跳跃。若是要求与真实时钟对齐的展示，需要另行计算目标播放时间。 [AnimationMixer 官方接口](https://threejs.org/docs/pages/AnimationMixer.html)

## 练习与验收

1. 检查模型的两个部件名和盖板运动，左侧基板在播放时保持静止。
2. 首次成功后换一个不存在的本地地址。原模型应留在画面里，错误区显示失败。恢复正确地址后可重试。
3. 用受控的两次加载验证慢结果最后返回的情况。画面只能采用最新一次加载，卸载后返回的结果也会清理。

**带到下一章** · 保留 `modelRoot`。下一章会把它作为鼠标拾取的范围，并在重新加载面板时清除旧选择。

[下一篇 · 射线拾取与交互](/blog/posts/threejs-roadmap-05-picking-ui/)
