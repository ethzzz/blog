---
title: "Three.js 05 · Raycaster 拾取与可访问的部件选择"
published: 2026-12-07T09:00:00+08:00
description: "把画布坐标换成射线，从模型节点映射到业务部件，并让键盘与画布共用选择逻辑。"
tags: ["Three.js","Raycaster","可访问性"]
category: Three.js学习路线
draft: false
---

本章交付两个入口：点击画布中的设备面板，或用键盘操作部件按钮。两个入口都写同一份 `selectedPartId`，详情区域也从这份状态派生。

**从哪改** · 新建 `src/picking.js`，在 `src/main.js` 顶部导入 `pickPart`。先在 `mount()` 的 `onModel` 保存根节点，用一次点击在控制台确认 ID。然后在 `index.html` 加部件列表和详情区域，在 `mount()` 内用同一个选择函数连接两个入口。参考工程的 05 可对照结果。

## 从指针位置换算到相机射线

`clientX/Y` 与 `getBoundingClientRect()` 都是视口 CSS 像素。先减画布左上角，再除以画布宽高，映射到归一化设备坐标。Y 轴需要反向。画布绘图缓冲区的尺寸和 DPR 都不参与这步计算。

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

这个规则选择最近的可识别部件。若产品要求遮挡物挡住选择，遇到没有部件 ID 的最近命中点时应停止。把这一决定写进测试。对象背面是否命中也取决于材质的朝向设置。 [Raycaster 官方接口](https://threejs.org/docs/pages/Raycaster.html)

## 用业务 ID 对接页面

练习 glTF 的 `extras.partId` 会随节点进入 `userData`。两个部件的 ID 分别是 `base` 和 `cover`。在 `onModel(root)` 记录当前模型，将二者映射到持久的标签与详情。替换模型时清除旧选择，再用新模型重新生成列表。

- 在画布的 `pointerdown` 保存位置与指针 ID。只有同一主指针释放、位移小于约定阈值时才执行拾取。`pointercancel` 时清除本次候选操作。这样相机拖动结束后不会顺便选中部件。
- 为部件列表使用原生 `button`。通过 `aria-pressed` 表示选择状态，按钮按 Enter 或空格时执行同一个 `selectPart(id)`。
- 若要表现高亮，可先用边框或包围盒辅助对象。让它位于拾取根节点之外，切换部件及卸载时清理。共享材质的其他网格不受影响。
- 部件详情用 HTML 展示。即使 WebGL 预览不可用，用户仍可以通过列表阅读可用的静态说明。

## 练习与验收

1. 将画布放到有侧栏的页面，再滚动页面。点击两块面板应获得正确的 `partId`。分别在 DPR 1 和 DPR 2 下测试。
2. 先拖动相机再释放，原选择保持。随后轻点盖板会更新详情和按钮状态。
3. 用 Tab 与 Enter 完成一次选择，关闭 3D 预览后仍能从列表查看部件说明。

**带到下一章** · 保持模型加载、画布拾取和键盘选择都可用，再用第 06 篇的测量场景试优化，避免把功能变更和性能数据混在一起。

[下一篇 · 性能与资源生命周期](/blog/posts/threejs-roadmap-06-performance/)
