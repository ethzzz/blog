---
title: "10 · 画布地基：三层坐标、缩放平移与命中测试"
published: 2026-12-14T14:00:00+08:00
updated: 2027-01-02
description: "夯实可视化工作流编排画布地基：理清视口/画布/节点三层坐标系变换、以鼠标为中心缩放平移（Zoom-to-Cursor）、空间索引命中测试与 DPR 清晰度。"
tags: ["AI Agent", "编排画布与性能", "学习路线"]
category: "AI Agent前端学习路线"
draft: false
---

> **教材学习卡 · 阶段 4：编排画布与性能（1/3）**
> - **先修要求**：已完成阶段 3（`07–09` 节过程可视化），了解基础 DOM/SVG 坐标系。
> - **预计学时**：约 46 分钟。
> - **本章目标**：① 彻底理清屏幕坐标、画布视口坐标与世界坐标三层换算；② 实现以鼠标指针为锚点的缩放平移与放大版端口命中测试。
> - **随堂自测**：前往 [Haolo Space 交互阅读器](https://haolo.cloud/learn/languages/agent-frontend) 打卡进度与作答 4 道自测题。

## 一、先看一个会出事的场景

第一版拖拽是这样的：`onMouseMove` 里用 `e.clientX` 直接设置节点位置。

```ts
node.x = e.clientX
node.y = e.clientY
```

画布缩放到 50% 时，节点跑得比鼠标快一倍；缩放到 200% 时跟不上；平移之后整体偏移。用户第一句反馈是「拖不准」。

第二个场景是「所有节点都跟着抖」。为了省事，把节点位置放在**屏幕坐标**里，缩放时遍历所有节点重算。100 个节点每次缩放都要写 100 次状态，滚轮一滚就掉帧。

第三个场景是「点不中」。用 DOM 元素做节点时，命中测试靠浏览器；一旦改成 canvas 渲染，`click` 只给一个坐标，你必须自己判断点到了哪个节点、哪个端口 —— 没写这个逻辑，点击就完全没反应。

## 二、原理：它到底怎么运作

第一，**必须区分三层坐标**：屏幕坐标（事件给的 clientX/Y）、画布视口坐标（含平移缩放）、图坐标（节点自身的逻辑位置）。三者之间用一次仿射变换换算：`world = (screen - offset) / scale`。所有节点位置**只存图坐标**，渲染时再变换 —— 这样缩放平移只改 offset/scale 两个数，不动业务数据。

第二，**变换要写成可逆的一对函数**：`screenToWorld(p)` 与 `worldToScreen(p)`。所有交互入口（拖拽、框选、双击、连线端点）都必须先转成图坐标再算，这是「拖得准」的唯一前提。

第三，**缩放要以指针为锚点。** 简单按中心缩放会让人「追不上」节点：正确做法是让指针下的那个图坐标点在缩放前后保持不动 —— 解一下 `screen = world * scale + offset` 即可。

第四，**渲染层选型取决于规模与交互。** SVG/DOM：节点几百个以内，天然支持命中和无障碍、样式用 CSS；Canvas：上千节点/连线，自己写命中测试与重绘；WebGL：上万。别一上来就 canvas —— 可访问性与调试成本会翻倍。

第五，**命中测试从粗到细。** 先用包围盒粗筛（O(n) 也能接受，几千个节点仍够快），再对候选做精确判定；连线的判定用「点到线段距离 < 阈值」。端口（连接点）比节点小得多，要单独放大命中半径（视觉 6px，命中 14px），否则移动端根本连不上。

## 三、代码逐行

下面实现 `Viewport`（offset + scale）与三层坐标换算，以及以指针为锚点的缩放、包围盒命中测试。

关键行说明：

第一，`screenToWorld` 里先减 offset 再除 scale，顺序不能反（矩阵乘法的顺序决定结果）。

第二，`zoomAt(point, nextScale)` 先算出指针处的世界坐标，缩放后再反解 offset，保证该点在屏幕上不动。示例里用断言验证误差 < 0.01。

第三，`hitTest` 返回最上层（数组末尾优先）的命中项。绘制顺序是从下往上，命中就要从上往下找。

第四，`nodeRect` 用图坐标算包围盒，**不要**用屏幕坐标，否则缩放后判定全错。


## 完整示例代码

```ts
// af-10 可运行示例：三层坐标换算 + 指针锚点缩放 + 命中测试
// 运行方式：tsx af-10.ts

type Pt = { x: number; y: number }
type Viewport = { x: number; y: number; k: number } // 平移 + 缩放
type Node = { id: string; x: number; y: number; w: number; h: number }

/** 屏幕坐标 → 图坐标（先减平移，再除缩放） */
const screenToWorld = (p: Pt, v: Viewport): Pt => ({ x: (p.x - v.x) / v.k, y: (p.y - v.y) / v.k })

/** 图坐标 → 屏幕坐标 */
const worldToScreen = (p: Pt, v: Viewport): Pt => ({ x: p.x * v.k + v.x, y: p.y * v.k + v.y })

/** 以指针为锚点缩放：指针下的世界坐标保持不动 */
function zoomAt(p: Pt, nextK: number, v: Viewport): Viewport {
  const world = screenToWorld(p, v)
  return { k: nextK, x: p.x - world.x * nextK, y: p.y - world.y * nextK }
}

/** 包围盒命中：从上层往下找（数组末尾优先） */
function hitTest(nodes: Node[], world: Pt): Node | null {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i]
    if (world.x >= n.x && world.x <= n.x + n.w && world.y >= n.y && world.y <= n.y + n.h) return n
  }
  return null
}

// ---- 验证 ----
const v0: Viewport = { x: 40, y: 20, k: 1 }

// 1) 往返一致
const w = screenToWorld({ x: 300, y: 220 }, v0)
const s = worldToScreen(w, v0)
console.log('往返误差', Math.abs(s.x - 300), Math.abs(s.y - 220))

// 2) 指针锚点缩放：缩放前后指针处的世界坐标不变
const anchor = { x: 300, y: 220 }
const before = screenToWorld(anchor, v0)
const v1 = zoomAt(anchor, 1.8, v0)
const after = screenToWorld(anchor, v1)
console.log('锚点漂移', Math.abs(after.x - before.x), Math.abs(after.y - before.y), '新视口', v1)

// 3) 命中测试（注意用图坐标）
const nodes: Node[] = [
  { id: 'n1', x: 0, y: 0, w: 120, h: 60 },
  { id: 'n2', x: 100, y: 40, w: 120, h: 60 },
]
console.log(hitTest(nodes, { x: 110, y: 50 })?.id) // n2（后绘制在上层）
console.log(hitTest(nodes, { x: 10, y: 10 })?.id)  // n1
console.log(hitTest(nodes, { x: 400, y: 400 }))    // null
```

### 核心对照：编排画布三层坐标系与职责边界

| 坐标系 | 原点与单位 | 典型用途 | 常见错位雷区 |
| --- | --- | --- | --- |
| 屏幕 / 视口坐标（Screen） | 浏览器窗口左上角（CSS px） | 鼠标事件 `e.clientX / e.clientY` | 直接拿来加减节点位置，缩放后拖拽必漂移 |
| 世界 / 画布坐标（World） | 逻辑画布原点，与缩放无关 | 持久化保存节点 `(x, y)` 与连线端点 | 错把 `scale` 乘进持久化数据导致越拖越歪 |
| 物理像素坐标（Canvas DPR） | 乘以 `window.devicePixelRatio` | Canvas 2D 绘制清晰度与像素对齐 | 未按 DPR 缩放导致 Retina 屏文字与贝塞尔曲线发糊 |

## 四、三个常见误区

### 误区一：把 scale 应用到节点坐标上

`node.x *= 1.2` 这种写法在缩放两次之后就回不去了。缩放只应该改视口（offset/scale），节点数据始终是图坐标。

### 误区二：`clientX` 与 `offsetX` 混用

`offsetX` 是相对事件目标元素的，一旦事件目标变成子元素（比如节点内部的文字），值就跳。统一用 `clientX` 减去画布容器的 `getBoundingClientRect().left`。

### 误区三：用 CSS transform 做缩放，但用未变换的坐标算命中

视觉上缩放生效了，命中测试还用原始坐标 —— 表现为「看得见点不中」。要么在命中前统一换算，要么不用 CSS transform（直接算布局）。

## 五、边界与代价

变换矩阵用一个对象 `{x, y, k}` 就够（只做平移与等比缩放）；一旦要支持旋转，就得换成 3×3 矩阵并且命中测试要逆变换，复杂度显著上升 —— 工作流编辑器通常不需要旋转。

canvas 方案要自己处理 DPR（`devicePixelRatio`）与重绘失效，文字渲染要手动换行。这些成本要在选型时算进去。

反例：如果画布只有十几个节点、只读展示（比如展示一次运行的执行图），用 SVG + CSS 动画最省事，别上 canvas。

## 六、动手任务

第一，实现 `screenToWorld` / `worldToScreen`，写往返断言：任意点经过两次转换误差 < 0.001。

第二，实现 `zoomAt`，验证「指针处的世界坐标在缩放前后不变」。

第三，实现 `hitTest`（节点 + 线段），并给端口设置比视觉更大的命中半径，用三个边界点（正中心、边缘、刚好在半径外）验证。

## 七、一句话总结

- 三层坐标要分清：屏幕 / 视口 / 图；节点只存图坐标。
- 缩放平移只改 offset 与 scale，不动业务数据。
- 缩放以指针为锚点，先算世界坐标再反解 offset。
- 命中测试从包围盒到精确判定，端口命中半径要放大。
- 规模决定渲染层：几十上百用 SVG/DOM，上千再上 canvas。

---

## 过关验收清单

- [ ] 在 `scale = 0.5` 和 `scale = 2.0` 两种缩放倍率下拖拽节点，节点始终严丝合缝贴着指针走、不漂移。
- [ ] 以任意鼠标点为锚点滚轮缩放时，指针下方指向的世界坐标点保持原地不动。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 Haolo Space 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/agent-frontend)
- 🧭 章节导航：[← 上一篇：09 · 信任与控制：中断、批准、耗时与归因](/blog/posts/agent-frontend-roadmap-09-trust-approval-and-control/) ｜ [路线目录](/blog/agent-frontend-roadmap/) ｜ [下一篇：11 · 节点图与撤销：环检测、类型校验、命令模式 →](/blog/posts/agent-frontend-roadmap-11-node-graph-and-undo/)
