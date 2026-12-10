---
title: '03 · 数字孪生沙盘与射线拾取交互'
published: 2026-12-10T09:15:00+08:00
description: '用程序化几何体搭出智慧城市、风光储微电网、柔性制造车间三套动态 3D 沙盘，并用 Raycaster 做出不误触拖拽的点击拾取与 HUD 遥测联动。'
tags: [Three.js, 数字孪生, Raycaster, 交互设计]
category: 3D大屏可视化实战
draft: false
---

> [!NOTE]
> [上一篇：3D 地理飞线与 Deck.gl](/blog/posts/dataviz-3d-workshop-02-globe-arcs/) · [下一篇：实时遥测与多行业切换](/blog/posts/dataviz-3d-workshop-04-realtime-telemetry/) · [合集](/blog/dataviz-3d-workshop/)

很多团队做数字孪生大屏一上来就找美术外包 80 MB 的 `.glb` 园区模型，结果首屏白屏 15 秒，而且模型内部节点没按业务 ID 命名，根本点不中某台风机或某条产线。在实际落地里，**先用轻量程序化几何体跑通「业务数据 ↔ 3D 实体 ↔ 点击拾取 ↔ 动画驱动」的闭环，再按需替换为压缩后的 Draco/glTF 精模**，研发风险低得多。

## 1. 三类高频行业沙盘的抽象拆解

在 `ThreeStage.tsx` 中，我们把三套市面上最常见的数字孪生场景拆成了清晰的动画驱动原语：

| 行业场景 | 静态底座与实体 | 动态驱动原语（每帧 `dt` 推进） | 可拾取业务实体 |
| --- | --- | --- | --- |
| **智慧城市（`twin_city`）** | 伪随机高度楼群 + 十字主干道 + 5 座高亮地标塔 | 4 条双向主干道车流光粒沿 `LineCurve3` 循环滑行 + 地标脉冲环 | CBD 核心塔、高铁东站、算力中心、文化中心、政务大厦 |
| **智慧能源（`wind_farm`）** | 升压储能八面体核心 + 5 座风电塔筒 + 前排倾斜光伏阵列 | `rotor.rotation.z -= dt * rpm` 三叶片旋转 + 风机到枢纽二次贝塞尔能量流 | 1#~5# 风电机组、光伏组串阵列、液冷储能枢纽 |
| **智能制造（`smart_factory`）** | 双传送带轨道 + 5 个工位底座 | 工件沿 X 轴往返滑行 + 机械臂立柱 `Math.sin(sec * 1.6 + phase)` 周期摆动 | 激光精焊、AI 视觉质检、六轴装配臂、老化测试、AGV 分拣 |

关键原则：**确定性伪随机**。生成城市背景建筑群时不要直接调 `Math.random()`（每次切换都会随机变形、截图和回归对比全乱），改用基于网格坐标 `(gx, gz)` 的哈希函数，保证同一套参数永远渲染出稳定的天际线。

## 2. 实体元数据解耦：让 Three.js 不认识 React

点击 3D 对象后，右侧 HUD 要弹出实时遥测卡片。不要在 3D 渲染循环里直接操作 React 状态，而是把纯数据 `SelectedEntity` 挂在 `mesh.userData.entity`，并把所有可交互网格集中放进 `pickables: THREE.Object3D[]` 数组：

```ts
tower.userData.entity = {
  id: 'cbd',
  title: 'CBD 金融核心塔',
  subtitle: '城市数字孪生重点感知地标',
  color: '#34d399',
  metrics: [
    { label: '实时客流', value: '9,420 人' },
    { label: '实时能耗', value: '4.8 MW' },
    { label: '周边路网', value: '畅通 95%' },
  ],
};
pickables.push(tower);
```

这样做有两个直接收益：
1. `raycaster.intersectObjects(pickables, false)` **只检测 5~20 个目标网格，不递归扫描整棵场景树（成百上千栋装饰楼和星空粒子）**，鼠标移动时的悬停光标检测耗时压在 0.1 ms 以内；
2. Three.js 内部完全不引入业务组件，只通过 `onSelect(entity | null)` 回调把纯 JSON 交给上层 HUD。

## 3. 防误触：区分「拖拽旋转视角」与「点击拾取」

`OrbitControls` 和 `Raycaster` 共用同一个 `<canvas>`。如果直接监听 `click` 事件，用户按住左键拖转地球一圈后松手，浏览器依然可能触发 `click`，导致莫名其妙弹出一张节点详情卡。

正确写法是记录 `pointerdown` 时的屏幕坐标，在 `pointerup` 时判断位移是否小于 `6px`：

```ts
let downX = 0;
let downY = 0;

const onPointerDown = (e: PointerEvent) => {
  downX = e.clientX;
  downY = e.clientY;
};

const onPointerUp = (e: PointerEvent) => {
  // 拖拽超过 6px 视为相机旋转操作，不触发拾取
  if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return;
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  const hits = raycaster.intersectObjects(pickables, false);
  onSelectRef.current((hits[0]?.object.userData?.entity as SelectedEntity) ?? null);
};
```

同时在 `pointermove` 里根据 `hits.length > 0` 把光标切为 `pointer` / `grab`，用户不用猜哪些 3D 物体能点。

## 验收

- [ ] 在 [在线大屏](https://haolo.cloud/tools/dataviz) 依次切换「智慧城市」「智慧能源」「智能制造」，三套 3D 动画（车流光粒、风机叶片旋转、产线工件滑行与机械臂摆动）均流畅运行。
- [ ] 在 3D 舞台上长按拖拽旋转 180° 后松手，不应误弹出遥测详情卡；原地单击某个地标/风机/工位，右下角准确显示对应指标，点击空白处关闭卡片。
- [ ] 鼠标划过可交互对象时指针变为手型 `pointer`，划出后恢复 `grab`。

[下一篇 · 实时遥测流与多行业主题切换](/blog/posts/dataviz-3d-workshop-04-realtime-telemetry/)
