---
title: "Three.js 06 · 性能测量、实例化与资源释放"
published: 2026-12-07T09:00:00+08:00
description: "在固定条件下对照绘制次数和帧时间，处理重复实例、按需渲染与 GPU 资源生命周期。"
tags: ["Three.js","InstancedMesh","性能"]
category: Three.js学习路线
draft: false
---

本章先回答一个具体问题：当查看器里有 300 个重复标记时，卡在 JavaScript、提交绘制，还是像素填充？先保存基线，再各自改变一个变量。画面必须保持同样的标记数量和视角，性能数字才可比较。

**从哪改** · 先在参考工程切到 06，分别点「普通网格」和「实例化」，看画布下方的 Calls。回到自己的工程，在 `src/main.js` 中先把两种标记做成可替换的组，测完后移出场景并释放它们。性能实验可以和主模型交互分开运行。

## 记录有上下文的基线

| 观察项 | 记录方式 | 能回答的问题 |
|---|---|---|
| 帧时间 | 预热后按帧记录时间差，报告中位数和 P95 | 是否存在持续卡顿或偶发长帧 |
| Calls / triangles | 在相同渲染配置下读取 `renderer.info.render` | 绘制提交量或几何工作是否变化 |
| 像素 | 记录绘图缓冲宽高与 DPR | 降分辨率是否明显影响帧时间 |
| 资源数 | 记录重复加载、替换、卸载后的 textures / geometries | 是否随次数持续增长 |

`renderer.info.memory` 是对象计数。GPU 耗时与显存字节需要专门工具或能力支持。用 `performance.now()` 从调用前后测到的首先是 CPU 侧观测，别把它当成 GPU 已完成画面的时间。

## 用实例化对照绘制次数

重复几何和材质的标记可以尝试 `InstancedMesh`。先实现 300 个 Mesh 的对照，再在相同位置运行实例版本。不要同时改变阴影和分辨率。

```js
const markerGeometry = new THREE.BoxGeometry(0.12, 0.2, 0.12)
const markerMaterial = new THREE.MeshBasicMaterial({ color: "#0e7490" })
const markers = new THREE.InstancedMesh(markerGeometry, markerMaterial, 300)
const transform = new THREE.Matrix4()
for (let i = 0; i < markers.count; i++) {
  const x = (i % 20) * 0.24
  const z = Math.floor(i / 20) * 0.24
  markers.setMatrixAt(i, transform.makeTranslation(x, 0.1, z))
}
markers.instanceMatrix.needsUpdate = true
markers.computeBoundingSphere()
scene.add(markers)
```

收集可复核的数据。Calls 下降时，三角面和像素填充仍可能相近。若实例经常移动，核对边界与更新成本；拾取返回的 `instanceId` 需映射回业务标记。 [InstancedMesh 官方接口](https://threejs.org/docs/pages/InstancedMesh.html)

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
2. 保持内容一致，将 DPR 上限从 2 调到 1。比较像素量和帧时间，说明为什么 Calls 可能不变。
3. 连续替换同一个样本 10 次，再卸载并重新挂载。资源计数应趋于稳定，旧加载回调不能重新插入模型，页面事件不会叠加。

**带到下一章** · 留下一组可复查的数据，再恢复查看器的正常模型。下一篇会用构建后的页面重跑关键操作。

[下一篇 · 交付 3D 查看器](/blog/posts/threejs-roadmap-07-viewer-project/)
