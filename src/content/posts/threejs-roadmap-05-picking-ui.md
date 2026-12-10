---
title: "Three.js 05 · Raycaster 拾取与可访问的部件选择"
published: 2026-12-07T09:00:00+08:00
description: "把画布坐标换成射线，从模型节点映射到业务部件，并让键盘与画布共用选择逻辑。"
tags: ["Three.js","Raycaster","可访问性"]
category: Three.js学习路线
draft: false
---

本章交付两个入口：点击画布中的设备面板，或用键盘操作部件按钮。两个入口都写同一份 `selectedPartId`，详情区域也从这份状态派生。

**开始前的画面** · 上一章的面板已能加载，盖板在动，可以拖动视角。下面先创建拾取函数，再接画布和按钮。每次选择都能在画布下方看到结果。

## 第 1 步 · 创建拾取函数

创建 `src/picking.js`，把下面的代码整份贴进去。`clientX/Y` 和 `getBoundingClientRect()` 都使用视口的 CSS 像素。减去画布左上角，再除以宽高，就能知道点击位于画布的哪个比例位置。`ndc.set()` 将比例映射到相机使用的 `-1` 到 `1`，同时把屏幕向下的 Y 转为向上。

```js title="src/picking.js"
import { Raycaster, Vector2 } from "three"

const raycaster = new Raycaster()
const ndc = new Vector2()

export function pickPart(event, canvas, camera, modelRoot) {
  if (!modelRoot) return null
  const box = canvas.getBoundingClientRect()
  if (!box.width || !box.height) return null

  const x = (event.clientX - box.left) / box.width
  const y = (event.clientY - box.top) / box.height
  if (x < 0 || x > 1 || y < 0 || y > 1) return null

  ndc.set(x * 2 - 1, 1 - y * 2)
  camera.updateWorldMatrix(true, false)
  modelRoot.updateWorldMatrix(true, true)
  raycaster.setFromCamera(ndc, camera)

  for (const hit of raycaster.intersectObject(modelRoot, true)) {
    let current = hit.object
    while (current) {
      if (typeof current.userData.partId === "string") return current.userData.partId
      if (current === modelRoot) break
      current = current.parent
    }
  }
  return null
}
```

命中网格后，函数沿它的父节点查找 `userData.partId`，因此标在整个盖板组上的 ID 也能被找到。练习模型提供 `base` 和 `cover` 两个 ID。 [Raycaster 官方接口](https://threejs.org/docs/pages/Raycaster.html)

## 第 2 步 · 放上部件按钮和详情

打开根目录的 `index.html`，找到 `<p id="status" role="status"></p>`。在它下方、`</main>` 前新增这段。

```html
<section aria-labelledby="parts-title">
  <h2 id="parts-title">设备部件</h2>
  <div id="parts">
    <button type="button" data-part-id="base" aria-pressed="false">基板</button>
    <button type="button" data-part-id="cover" aria-pressed="false">检修盖板</button>
  </div>
  <p id="selection" aria-live="polite">未选中部件</p>
</section>
```

打开 `src/main.js`，在顶部导入区新增这一行。

```js
import { pickPart } from "./picking.js"
```

在 `mount()` 中找到上一章的 `let modelRoot = null`，把下方代码新增在它后面、`const slot = createModelSlot(...)` 前面。两个按钮和画布将共用 `selectPart()`。

```js
const partDescriptions = {
  base: "基板，固定在设备上。",
  cover: "检修盖板，可以打开检查内部。",
}
const partButtons = document.querySelectorAll("#parts button")
const selection = document.querySelector("#selection")
const partEvents = new AbortController()
let selectedPartId = null

function selectPart(id) {
  selectedPartId = id
  selection.textContent = id ? partDescriptions[id] : "未选中部件"
  for (const button of partButtons) {
    button.setAttribute("aria-pressed", String(button.dataset.partId === selectedPartId))
  }
}

for (const button of partButtons) {
  button.addEventListener("click", () => selectPart(button.dataset.partId), {
    signal: partEvents.signal,
  })
}
```

保存并点「基板」。预期能看到「基板，固定在设备上。」按 Tab 聚焦「检修盖板」，再按 Enter，应切换到盖板详情。

## 第 3 步 · 把画布点击接到同一个选择函数

在上一步的 `for` 循环后、`const slot` 前新增这段。按下时记录位置，抬起时确认指针相同且移动少于 8 个 CSS 像素，才把它当作点击。

```js
let pointerStart = null
const pointerOptions = { signal: partEvents.signal }

canvas.addEventListener("pointerdown", (event) => {
  if (event.isPrimary && event.button === 0) {
    pointerStart = { id: event.pointerId, x: event.clientX, y: event.clientY }
  }
}, pointerOptions)

canvas.addEventListener("pointercancel", () => {
  pointerStart = null
}, pointerOptions)

canvas.addEventListener("pointerup", (event) => {
  const start = pointerStart
  pointerStart = null
  if (!start || start.id !== event.pointerId) return
  if (Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 8) return
  selectPart(pickPart(event, canvas, camera, modelRoot))
}, pointerOptions)
```

在现有 `onModel(root)` 里，紧接着 `frameObject(root, camera, controls)` 加上 `selectPart(null)`，模型替换时就会清空上一份选择。清理函数里紧接着 `slot.dispose()` 加上 `partEvents.abort()`，一次移除本章添加的监听。

**预期** · 点击 3D 盖板和点击下方盖板按钮会显示同一段文字。先选基板，再拖动相机，基板详情应保持。点画布上的空白处会清除选择。

## 练习与验收

1. 将画布放到有侧栏的页面，再滚动页面。点击两块面板应获得正确的 `partId`。分别在 DPR 1 和 DPR 2 下测试。
2. 先拖动相机再释放，原选择保持。随后轻点盖板会更新详情和按钮状态。
3. 用 Tab 与 Enter 完成一次选择，关闭 3D 预览后仍能从列表查看部件说明。

**带到下一章** · 保持模型加载、画布拾取和键盘选择都可用，再用第 06 篇的测量场景试优化，避免把功能变更和性能数据混在一起。

[下一篇 · 性能与资源生命周期](/blog/posts/threejs-roadmap-06-performance/)
