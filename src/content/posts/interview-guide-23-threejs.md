---
title: "Three.js 面试八股文：从渲染基础到工程交付的 30 问"
published: 2026-12-07T09:00:00+08:00
updated: 2026-12-17T12:25:00+08:00
description: "覆盖坐标与相机、材质与色彩、glTF 动画与拾取、性能和销毁，并补充三层复习路径、常见坑速查表、深水区追问与自测清单。"
tags: ["Three.js","WebGL","面试","3D可视化"]
category: 前端面试宝典
draft: false
---

这份问答适合做过网页 3D、准备中高级前端面试的人。回答时先说机制，再给一个场景和一个可以验证的结果。需要动手复盘时，可配合 [Three.js 学习路线](/blog/threejs-roadmap/) 与 [3D 数据大屏与数字孪生实战](/blog/dataviz-3d-workshop/) 做同一组实验。

## 三层复习路径（浅 → 中 → 深）

| 层级 | 建议覆盖范围 | 目标能力 |
|:--|:--|:--|
| L1 渲染基础 | 01–12（场景/相机/变换/材质/色彩/阴影） | 说清 MVP 变换链路、PBR 材质与 sRGB 色彩管理，能排查画面发白/无阴影/变形 |
| L2 资产与交互 | 13–18（glTF/压缩/动画混合/Raycaster 拾取） | 独立排查模型加载、动画生命周期与点击部件到业务数据的映射 |
| L3 性能与工程 | 19–30 + 坑表 + 深水区追问 | 用实测数据定位 CPU/Draw Call/像素瓶颈，管住 GPU 显存回收、React/Vue 状态解耦与上下文丢失恢复 |

---

## 一、渲染基础与坐标

### 01 · Three.js 与 WebGL 是什么关系？

Three.js 提供场景图、相机、材质、资源加载和动画等抽象。`WebGLRenderer` 把这些数据交给 WebGL 2，应用依然需要管理每帧绘制、资源与主线程开销。

**追问**：Canvas 很清晰但交互卡顿时，可以分别看 JS 帧时间、绘制调用数和绘图缓冲区的像素量。

### 02 · Scene、Camera、Renderer 分别负责什么？

Scene 保存层级和环境。Camera 描述观察位置、方向和投影。Renderer 收集可见对象、选择绘制状态并输出一帧。一个场景可用多个相机生成不同视角，例如同一设备的主视图与缩略图。

### 03 · Mesh、BufferGeometry 和 Material 怎么配合？

`BufferGeometry` 保存顶点属性和可选索引。Mesh 带有变换，把几何和材质结合成场景对象。Material 决定着色、混合和深度等绘制规则。多个 Mesh 可共享同一几何和材质。

**追问**：仅共享资源通常不会自动把多个 Mesh 的绘制合并。重复物体场景可以进一步考虑实例化。

### 04 · 从模型坐标到屏幕坐标经过哪些步骤？

位置依次经过模型矩阵、相机视图矩阵、投影矩阵，得到裁剪空间坐标。通过齐次除法得到 NDC，再由视口变换得到屏幕位置。业务常见错误是把世界坐标直接当 CSS 像素使用。

### 05 · 子对象的 position 为何和屏幕位置对不上？

`position` 相对父节点。`matrixWorld` 包含父层变换链。把对象挂到旋转后的组里，子对象的局部位置可以不变，世界位置会变化。排查时用 `getWorldPosition` 并确认传入的位置属于哪个坐标系。

### 06 · 透视相机和正交相机如何选？怎样修尺寸变形？

近大远小的产品展示用透视相机，正视图、尺寸对照或某些编辑场景常用正交相机。容器宽高改变后，透视相机需更新 `aspect`，正交相机需重新计算边界，然后都要更新投影矩阵。绘图缓冲区尺寸另行更新。

相关实验见 [坐标和相机](/blog/posts/threejs-roadmap-02-transforms-camera/) · [Object3D](https://threejs.org/docs/pages/Object3D.html) · [响应式画布](https://threejs.org/manual/pages/responsive.html)

## 二、几何、材质和画面正确性

### 07 · 索引几何节省什么？为什么一个角有多个顶点？

索引让多个三角形引用同一组顶点属性。位置相同的两个面如果需要不同的法线、UV 或顶点色，就需要独立顶点记录。一个立方体的角坐标相同，三个面的法线仍应区分。

### 08 · 动态改顶点后哪些地方要更新？

按用途修改对应 `BufferAttribute` 并设 `needsUpdate`。位置变化可能要求重算包围盒或包围球，形状变化影响照明时重新计算法线或提供新的法线。顶点数和属性结构变化时常需新建缓冲，再释放旧资源。

### 09 · MeshBasicMaterial 与 MeshStandardMaterial 的区别？

基础材质适合独立验证几何、UV 或预览标记，颜色不依赖场景光照。标准材质使用基于物理的光照模型，适合表达金属度、粗糙度和环境反射。场景里有深色金属时，先检查光照和环境贴图。

### 10 · 为什么贴图颜色发白或发黑？

先核对纹理承载的是颜色还是数据。颜色 PNG/JPEG 通常标为 sRGB，法线和粗糙度属于数据贴图。光照在线性空间计算，最后再转换到显示输出。若用了后处理，核对转换和色调映射发生在哪一层。

### 11 · 透明物体排序为什么会出错？

常见 alpha 混合对顺序敏感。Three.js 可以按对象排序，复杂网格内部三角形和互相穿插的物体仍可能出现排序问题。根据用途考虑裁切式透明、拆分网格或调整绘制顺序。关闭 `depthWrite` 或设 `renderOrder` 各有边界，需要用重叠用例验证。

### 12 · 为什么开了阴影还是没有影子？

按渲染器、光源、投射物体与接收物体依次检查，再看阴影相机是否覆盖目标。阴影贴图分辨率有限，阴影范围过大时细节会变差。可以显示相机范围，先收紧覆盖，再微调 bias 与贴图尺寸。

相关实验见 [材质、灯光和色彩](/blog/posts/threejs-roadmap-03-materials-light/) · [色彩管理](https://threejs.org/manual/pages/color-management.html) · [阴影](https://threejs.org/manual/pages/shadows.html)

## 三、模型、动画和拾取

### 13 · glTF 与 GLB 有什么关系？加载失败怎么排查？

glTF 是资产格式，.gltf 通常用 JSON 描述节点及资源，.glb 用二进制容器存放 JSON 和数据块。先看 HTTP、响应内容及其依赖路径，再看格式扩展、解码器、相机取景和光照。SPA 在缺文件时可能返回 200 的 HTML，所以也要核对正文。

### 14 · Draco、Meshopt、KTX2 该怎样分工？

Draco 和 Meshopt 可用于网格压缩，KTX2 常用于传递可转码为 GPU 压缩格式的纹理。要把下载体积、解码时间、显存和兼容性一起评估。先查看 glTF 文件声明的扩展，再配置匹配的加载器或解码组件。

### 15 · Clip、Action、Mixer 是什么关系？

Clip 是动画内容。Action 是它在某一模型根上的播放实例，负责循环、权重和时间缩放等。Mixer 推进时间并混合动作。在帧循环里传入秒单位的增量，卸载时停止 Action 并清理根的绑定缓存。

### 16 · 为什么看起来一模一样的模型，有时完全找不到？

先确认 `gltf.scene` 已挂到期望的层级，再用 `Box3` 查看边界和中心。检查资产单位、远近裁剪和相机方向。模型能在独立查看器里显示时，可以比较两个程序的相机、材质、资源与加载配置。

### 17 · Raycaster 如何完成点击选中？

读 canvas 的边界，将指针坐标变成以画布为参照的 CSS 像素，然后归一化到 NDC。Y 轴翻转后给 `setFromCamera`，在业务候选物体中找最近的有效命中。视口滚动、容器偏移或 DPR 变化时，仍应选择同一模型部件。

### 18 · 拾取到的 mesh 怎样对应业务数据？

资产作者可为节点附上稳定部件 ID。击中子网格时向父节点查找 ID。实例化对象还要借助 `instanceId` 找业务索引。选择和详情由统一状态维护，键盘列表也能读写它。

相关实验见 [glTF 与动画](/blog/posts/threejs-roadmap-04-gltf-animation/) · [Raycaster](https://threejs.org/docs/pages/Raycaster.html) · [GLTFLoader](https://threejs.org/docs/pages/GLTFLoader.html)

## 四、性能与资源释放

### 19 · 怎么判断瓶颈在 CPU、提交绘制还是 GPU 像素开销？

先固定设备、相机、视口与测试窗口，收集帧时间中位数和 P95、绘制次数、三角面量。看性能录制里的主线程，随后一次只调一个变量。降 DPR 明显变快时继续查像素相关开销；Calls 下降但帧时间不变时仍需调查其他瓶颈。

### 20 · InstancedMesh 有什么代价？

同几何同材质的重复物体可以共享绘制提交，同时保持每实例变换。实例矩阵改完要标记上传，布局变化时更新边界，拾取和业务状态通过实例索引关联。实例化主要减少提交开销，三角面与像素工作仍然存在。

### 21 · 如何比较 LOD、网格合并和实例化？

LOD 按距离降低复杂度。合并适用于相对静态、材质与裁剪策略匹配的几何。实例化适合大量重复对象。先看瓶颈和交互需求，再选方案。合并后要复查裁剪粒度，LOD 要验证切换边界是否闪烁。

### 22 · 什么情况下可以按需绘制？

静态展示可以在初始化、视角改变、画布尺寸改变、模型加载和选择变化时请求帧。动画、控制器阻尼仍在更新时继续调度。把同一时段的多次请求合并成一帧，避免注册多条循环。

### 23 · 从场景中移除模型后为什么资源计数还会上升？

移出场景树只停止这部分绘制。几何、材质、纹理、渲染目标和动画缓存各有释放入口。共享资源等最后一个使用者退出再清理。用反复进入与退出后的计数趋势判断泄漏，允许渲染器保留内部缓存。

### 24 · 页面离开、模型切换和迟到回调怎么配合？

卸载先作废会话并停止帧循环，解绑 DOM 事件和观察器，再释放控制器与拥有的 GPU 资源。异步模型加载用递增版本判断结果是否还有权更新。迟到结果分配过资源时要清理，当前失败则保留已有画面和重试入口。

相关实验见 [性能测量与资源释放](/blog/posts/threejs-roadmap-06-performance/) · [WebGLRenderer](https://threejs.org/docs/pages/WebGLRenderer.html) · [资源销毁](https://threejs.org/manual/pages/how-to-dispose-of-objects.html)

## 五、架构与工程追问

### 25 · 3D 如何和 React、Vue 的状态管理配合？

组件管挂载、销毁和用户能看见的业务状态，3D 引擎管理帧内对象变动。像相机姿态这类每帧变化，通常直接写到已有对象。需要界面响应时，可把低频业务事件传回应用，避免指针每移动一次就让整页重渲染。

### 26 · ShaderMaterial 里的 attribute、uniform 与 varying 怎么讲？

Attribute 提供每顶点输入，例如位置与 UV。Uniform 给一轮绘制提供共享参数，例如时间与纹理。顶点着色器可将结果作为插值数据传给片元着色器。在 GLSL 3 写法里由阶段对应的 `out` 和 `in` 表达这段接口。

### 27 · 后处理为什么可能显著拖慢渲染？

不少效果需要先渲染到离屏目标，再做全屏图像处理。分辨率越高，目标存储和读写开销越大。排查时逐个启用 pass，记录目标分辨率、绘制调用与帧时间。需要用统一方式收集整帧统计时，要考虑 `renderer.info` 自动重置的边界。

### 28 · WebGLRenderer 与 WebGPURenderer 怎么选？

以已验证的设备、现有着色器与后处理、资源要求为依据。当前 `WebGLRenderer` 使用 WebGL 2。`WebGPURenderer` 采用不同的渲染实现，可走 WebGPU 或回退到自己的 WebGL 2 后端，初始化和材质兼容性要分别核对。迁移前用真实模型、帧时间与失败路径测试做决定。 [WebGPURenderer 官方指南](https://threejs.org/manual/pages/webgpurenderer.html)

### 29 · WebGL 上下文丢失怎么处理？

监听画布的 `webglcontextlost`，停止展示任务并给出静态预览或重载入口。需要允许浏览器恢复时按事件契约处理默认行为，等待恢复事件后验证渲染器和应用自管资源。重点检查框架挂载逻辑，确保回归后只有一个有效的查看器。

### 30 · 如何设计一个可上线的 3D 设备预览？

先定需求与设备范围，再画三条路径。资源从版本化配置进入加载器，画布和列表把选择写到统一状态，释放和失败恢复纳入生命周期。上线前用真实 URL 覆盖加载失败、快速切换、低性能设备和反复卸载。面试中拿一次可复跑的变更与实测数据说明取舍。

---

## 60 秒参考话术：3D 技术选型怎么答？

面试官问「大屏或产品展示里，什么时候用 Three.js、什么时候用 Mapbox/Deck.gl 或 ECharts？」可以直接按三层边界作答：

> 「我按**空间语义和渲染量级**划边界：第一，业务统计图（折线、雷达、仪表盘）交给 **ECharts**，别在 WebGL 里造轮子；第二，如果场景需要**缩放到真实城市街道、叠加 GeoJSON 行政区划或十万级经纬度轨迹点**，选 **Mapbox GL JS + Deck.gl**，用 GPU 批处理图层而不是在 Three.js 里手撸瓦片地图；第三，如果是**设备剖面、园区/产线数字孪生、自定义机械动画或抽象 3D 飞线地球**，选 **Three.js** 控制场景图、PBR 材质与射线拾取。工程上再加一条硬隔离：用动态导入把 Three.js 拆成异步 chunk，不拖慢站点首屏。」

---

## 常见坑速查表

| 现象 | 根因 | 解法 |
|:--|:--|:--|
| 贴图颜色发白、发灰或色差明显 | 颜色贴图漏设 `SRGBColorSpace`，或法线/粗糙度等数据贴图误标成 sRGB | 颜色纹理设 `SRGBColorSpace`，数据纹理保持线性空间，统一由渲染器输出转换与色调映射 |
| 窗口缩放后画面拉伸模糊，高分屏发虚 | 只改了 CSS 尺寸未调用 `renderer.setSize`，或漏调 `camera.updateProjectionMatrix()` / 未设 DPR | 用 `ResizeObserver` 监听容器，同步更新 `aspect`、投影矩阵与 `setPixelRatio(Math.min(dpr, 2))` |
| 开了 `castShadow` 和 `receiveShadow` 仍无阴影 | 渲染器未开 `shadowMap.enabled`，或平行光阴影相机 frustum 没罩住目标 | 四处同开后挂载 `CameraHelper(light.shadow.camera)` 肉眼核对覆盖范围，再微调 `bias` 防阴影条纹 |
| 透明玻璃或粒子穿插闪烁、前后错乱 | alpha 混合按对象中心排序，无法解决相交网格或复杂凹面内部三角形顺序 | 能用 `alphaTest` 裁切就别开半透明混合；确需混合时拆分透明壳体并谨慎验证 `depthWrite` |
| 反复切换模型后页面越来越卡直至崩溃 | 只做了 `scene.remove(model)`，GPU 端的 Geometry / Material / Texture 未释放 | 递归遍历释放几何、材质及其所有纹理槽位，并配合 `renderer.info.memory` 压测 20 次切换 |
| 拖拽旋转视角松手时误选中了模型部件 | `click` / `pointerup` 未区分位移距离，把拖动当成了点击 | 在 `pointerdown` 记起点，`pointerup` 位移超过阈值（如 `5px`）则跳过 Raycaster 拾取 |
| 滚动页面或非全屏容器里 Raycaster 点偏 | 直接用 `clientX / window.innerWidth` 算 NDC，未减去画布左上角偏移 | 始终用 `canvas.getBoundingClientRect()` 换算画布内坐标再归一化到 NDC |
| 把 Mesh 或 Camera 放进 React State / Vue `reactive` 后掉帧 | 响应式代理劫持 3D 内部矩阵高频读写，或每帧触发整棵组件树重渲染 | 3D 实例放 `useRef` / `shallowRef` / 模块闭包，只把低频选中 ID 与业务指标同步到 UI 状态 |
| 请求 `.glb` 报 JSON 解析错误或意外字符 `<` | 静态资源 404 被 SPA 回退路由返回了 HTTP 200 的 `index.html` | 核对 Network 响应 `Content-Type` 与正文，静态模型路径配独立 404 不走 SPA fallback |
| 快速连续切换 A → B 模型后，画面突然闪回 A | 异步加载 A 比 B 晚回来，迟到回调覆盖了当前场景 | 维护递增 `loadVersion` 或 `AbortController`，迟到结果直接丢弃并释放其已分配资源 |
| 同页面挂 20 个独立 3D 预览卡片时前面的全部变黑 | 浏览器对同页活跃 WebGL 上下文有硬上限（通常 8–16 个），超出即回收最早的 context | 改用单 Canvas + `setScissor` / `setViewport` 分区渲染，或离屏拍成静态图占位、点击时再激活 |

---

## 深水区追问（2026 补充）

**Q：为什么 `scene.remove(obj)` 不会释放显存？生产里完整的资源回收怎么写、共享材质怎么避免误杀？**

答：`scene.remove()` 只是把节点从 JS 场景图里摘掉，WebGL 缓冲区（VBO/IBO）和纹理对象仍驻留在 GPU 显存里，V8 的垃圾回收根本看不到 GPU 内存。完整回收必须递归遍历对象树，逐项调用 `geometry.dispose()`、遍历数组或单材质释放其上所有纹理属性（`map`、`normalMap`、`roughnessMap`、`metalnessMap`、`emissiveMap`、`aoMap` 等），最后 `material.dispose()`；动画还要调用 `mixer.uncacheRoot(root)`。如果多个部件共享同一份几何或材质，不能见一个就 `dispose`——做法是建一层极简资源缓存表配引用计数（`refCount`），挂载 `+1`、卸载 `-1`，归零才真正释放；验收时在循环切换 20 次后打印 `renderer.info.memory.geometries` 与 `textures`，两条曲线必须回到基线且不再爬升。

```ts
function disposeObjectTree(root: THREE.Object3D) {
  root.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    node.geometry?.dispose();
    const materials = Array.isArray(node.material) ? node.material : [node.material];
    for (const mat of materials) {
      if (!mat) continue;
      for (const value of Object.values(mat)) {
        if (value && typeof (value as THREE.Texture).dispose === "function") {
          (value as THREE.Texture).dispose();
        }
      }
      mat.dispose();
    }
  });
}
```

**Q：静态产品预览做「按需渲染」时，开了 `OrbitControls` 阻尼（`enableDamping = true`）为什么经常滑到一半停住或反而停不下来？**

答：开启阻尼后，松手后的惯性滑动需要多帧连续调用 `controls.update()` 衰减速度。如果只在 `controls` 的 `change` 事件里画一帧、却不在松手后继续调度 `rAF`，阻尼就会戛然而止；反过来如果一直在 `rAF` 里无条件 `render()`，按需渲染就失效了。稳妥写法是把状态收成两个标志：`dirty`（需要重绘）与 `rafId`（是否已预约帧）。交互、尺寸变化、选中切换时调用 `requestRender()` 合并预约单帧；在帧回调里执行 `const moved = controls.update()` 并渲染，只有当 `moved`（或仍有活跃动画）时才预约下一帧，惯性归零后自动停循环，静止态 CPU / GPU 占用直接掉到 0%。

**Q：把 Three.js 嵌进大型中后台或监控大屏，怎样防止 3D 依赖拖慢整站首屏并避免 ECharts 共存卡顿？**

答：三条硬隔离：① **打包隔离**：在 Next.js / Vite 里用 `next/dynamic({ ssr: false })` 或 `import()` 把 Three.js 与 ECharts 拆进独立异步 chunk，并建一条构建校验红线确保站内非 3D 路由零 WebGL 依赖；② **状态隔离**：不要把 3D 动画进度、相机位置或高频遥测放进 React/Vue 响应式状态，Three.js 自己按帧步进，UI 侧用防抖或固定节拍（如 2 秒一跳）刷新 ECharts 与 KPI；③ **尺寸与可见性降频**：用 `ResizeObserver` 加防抖同步画布与 ECharts 尺寸，页面切到后台（`document.hidden === true`）时暂停 `rAF` 渲染与轮询流，恢复可见时再补一次最新快照。

**Q：同一页面需要展示十几个 3D 商品缩略图，为什么不能每个卡片 `new WebGLRenderer()`？标准解法是什么？**

答：浏览器对单个页面的 WebGL 上下文数量有严格上限（桌面常见 16 个、移动端更低，通常 8 个），超出后浏览器会强制触发最早画布的 `webglcontextlost` 使其变黑。工程上两种主流方案：① **单渲染器多视口（Scissor Test）**：整页只建一个覆盖视口的 Canvas，每帧遍历当前在可视区内的占位 DOM 元素 `getBoundingClientRect()`，用 `renderer.setViewport` 和 `renderer.setScissor` 把每个模型依次画进对应格子；② **静态快照 + 单实例激活**：列表默认展示预渲染的 WebP/PNG 或离线抓取图，仅当用户 hover 或点击卡片时把唯一复用的 3D 查看器实例挂载到当前卡片。商品列表优先方案②，多视角 CAD/监控面板选方案①。

---

## 自测清单（能答上 10 条算过关）

1. Three.js 顶点从模型局部坐标变换到屏幕像素坐标的完整矩阵管线是什么？为什么不能把世界坐标直接当 CSS 像素？
2. 透视相机和正交相机的适用场景？容器尺寸变化时哪三处必须同步更新？
3. 颜色贴图与法线/粗糙度贴图在色彩空间配置上有什么本质区别？配错会出现什么画面现象？
4. 为什么透明物体经常出现前后遮挡错乱？`alphaTest`、`depthWrite` 与 `renderOrder` 各解决什么边界？
5. glTF 与 GLB 的区别？Draco、Meshopt、KTX2 各自压缩什么，为什么 KTX2 能省显存而 PNG/JPEG 不能？
6. `AnimationClip`、`AnimationAction` 与 `AnimationMixer` 三者关系是什么？卸载模型时容易漏掉哪一步清理？
7. Raycaster 拾取如何计算 NDC 坐标？怎样避免「拖拽旋转视角」误触发「点击选中」？
8. 怎么通过实测判断 3D 场景卡顿是 CPU 主线程、Draw Call 过多还是 GPU 像素填充瓶颈？
9. `InstancedMesh`、几何合并（merge）和 LOD 各自的适用前提与副作用是什么？
10. 为什么 `scene.remove()` 之后 `renderer.info.memory` 依然上涨？共享材质如何安全回收？
11. 如何把 Three.js 与 React / Vue 解耦，既不触发整页高频重渲染又能响应点击选中？
12. WebGL 上下文丢失（`webglcontextlost`）与多卡片超出上下文上限分别怎么处理？

---

## 复习卡片

> [!TIP]
> **快速复习清单**
>
> 1. **核心抽象**：Scene（场景图）+ Camera（投影视图）+ Renderer（WebGL 2 绘制状态）+ Mesh（Geometry + Material）
> 2. **坐标管线**：局部 → 模型矩阵 → 世界 → 视图矩阵 → 相机 → 投影矩阵 → NDC → 视口像素；查世界坐标用 `getWorldPosition`
> 3. **响应式画布**：`ResizeObserver` 同步更新 `aspect`、`updateProjectionMatrix()`、`setSize` 与 `Math.min(dpr, 2)`
> 4. **色彩管理**：颜色贴图 `SRGBColorSpace`、法线/粗糙度等数据贴图保持线性；光照在线性空间计算
> 5. **透明与阴影**：能 `alphaTest` 就别混排；阴影四件套（renderer / light / cast / receive）+ 收紧阴影相机范围
> 6. **资产与压缩**：GLB 单文件二进制；Draco/Meshopt 压几何，KTX2 转码 GPU 压缩纹理真正省显存
> 7. **动画系统**：Clip（数据）→ Action（实例控制）→ Mixer（按秒增量驱动），卸载记得 `uncacheRoot`
> 8. **射线拾取**：基于 `getBoundingClientRect()` 转 NDC（Y 轴翻转），叠加指针位移阈值防拖拽误触
> 9. **瓶颈排查**：先固定镜头看帧时间 P95 / Calls / Triangles，降 DPR 验像素开销，一次只调一个变量
> 10. **批处理选型**：同体重复用 `InstancedMesh`，静态合批用 merge，远近分级用 LOD
> 11. **按需渲染**：合并预约单帧，阻尼或动画活跃期续帧，静止后停 `rAF` 降占用
> 12. **显存回收**：递归 `dispose` 几何、材质与所有纹理槽位，共享资源靠引用计数，看 `renderer.info.memory` 趋势验收
> 13. **框架解耦**：3D 对象存 ref/闭包不进响应式 state；异步加载用递增版本号拦迟到回调
> 14. **打包与选型**：3D 引擎动态分包隔离首屏；街道底图/十万点线选 Mapbox+Deck.gl，沙盘/机械动画选 Three.js
> 15. **容错兜底**：监听 `webglcontextlost` 给静态降级或重载；多视图复用单 Canvas + `setScissor` 避开上下文上限

---

> [!TIP]
> 相关实战：[Three.js 学习路线毕业项目](/blog/posts/threejs-roadmap-07-viewer-project/) · [3D 数据大屏与数字孪生实战](/blog/dataviz-3d-workshop/)
>
> 返回 [面试宝典总览](/blog/posts/interview-guide-00-overview/) | [面试宝典合集页](/blog/interview-guide/)
