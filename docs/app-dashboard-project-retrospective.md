# 运动数据仪表盘（App Dashboard）项目深度技术回顾

> **文档定位**：面向项目复盘、架构沉淀与面试深挖的完整技术回顾文档。覆盖**功能需求、架构与核心代码实现、演进过程、真实踩坑与解决方案**。文中所有代码块均直接摘自当前工程源码 `notelab-c/apps/dashboard`。
>
> **线上地址**：`https://haolo.cloud/admin/app-dashboard`（静态产物发布于 `/var/www/app-dashboard`，含 `controller.html` / `mask.html` 双入口）

---

## 目录

- [一、项目概述与核心功能需求](#一项目概述与核心功能需求)
- [二、总体架构与核心技术细节（附源码）](#二总体架构与核心技术细节附源码)
  - [2.1 双入口分离与按需打包](#21-双入口分离与按需打包)
  - [2.2 分域 JSBridge 通信内核](#22-分域-jsbridge-通信内核)
  - [2.3 双页同构大 ConfigStore 与高频遥测流解耦](#23-双页同构大-configstore-与高频遥测流解耦)
  - [2.4 皮肤自包含配置矩阵与旋转防越界](#24-皮肤自包含配置矩阵与旋转防越界)
  - [2.5 Konva 五层动静分离渲染架构](#25-konva-五层动静分离渲染架构)
  - [2.6 Three.js 内凹球面零拷贝渲染与按需休眠](#26-threejs-内凹球面零拷贝渲染与按需休眠)
  - [2.7 3D 高速状态序列帧动画引擎](#27-3d-高速状态序列帧动画引擎)
  - [2.8 3D 球面 1:1 跟手限角相机控制](#28-3d-球面-11-跟手限角相机控制)
  - [2.9 统一完整路线绘制与循环定位系统](#29-统一完整路线绘制与循环定位系统)
  - [2.10 Android / iOS 差异化 DPR 策略](#210-android-ios-差异化-dpr-策略)
  - [2.11 WebView 模板封面精准曝光埋点 v4](#211-webview-模板封面精准曝光埋点-v4)
- [三、项目实现与演进过程](#三项目实现与演进过程)
- [四、核心踩坑实录：问题、根因与解决方案](#四核心踩坑实录问题根因与解决方案)
- [五、架构复盘与后续演进方向](#五架构复盘与后续演进方向)

---

## 一、项目概述与核心功能需求

### 1.1 业务背景与多端运行形态

本项目是围绕**运动相机拍摄后视频编辑叠加运动数据**场景打造的跨端可视化仪表盘前端系统。用户可将速度、心率、海拔、坡度、功率、G 值、GPS 轨迹、潜水深度曲线等传感器数据，叠加到第一视角运动视频上，并支持切换 2D/3D 风格模板、自由拖拽缩放布局、叠加片头/片尾结算卡，以及在导出成片时逐帧出图。

系统以一套代码支持 **5 种运行与构建形态**：

| 运行形态 | 宿主容器 | 职责与核心诉求 |
| --- | --- | --- |
| **App（iOS / Android）** | WKWebView / Android WebView | 双 WebView 协作：上屏 `mask.html` 透明叠加视频渲染，下屏 `controller.html` 移动端面板交互；严控显存与发热量 |
| **Studio 桌面端** | 桌面客户端 WebView（`window.CallBridge`） | 专业剪辑侧栏检查器布局、高精度参数调节、完整交互埋点 |
| **Web 预览 / 后台嵌入** | 普通浏览器（`/admin/app-dashboard`） | `controller` 内嵌 `mask` iframe + `BroadcastChannel` 模拟双端原生桥接，免真机验收全链路 |
| **Cloud Export（云导出）** | 无头渲染器（`?export=1` / `cloud-export`） | 锁定 `1x` DPR、同步确定性逐帧出图（`__THREE_SCENE__.renderFrame`） |
| **本地调试台（Dev）** | 仅 `vite dev`（`dev.html`） | 滑块调参、频控模拟推流、视频时间轴回放、布局 JSON 导出，不打进生产包 |

### 1.2 核心功能需求矩阵

| 模块 | 核心功能点 | 关键约束 |
| --- | --- | --- |
| **双入口分离** | `controller.html`（控制面板）与 `mask.html`（纯画布）物理拆包 | 控制端**零 Konva / Three.js 依赖**；渲染端不打包任何管理 UI |
| **平台分治控制面板** | App 移动端面板（`AppController`）+ Studio 桌面检查器（`StudioController`） | 共享模板选择、配置动作与桥接层，仅拆分排版、手势与视觉反馈 |
| **多皮肤 × 多画幅 × 多运动** | 支持 `rhythm`（2D 霓虹）、`holo-scifi`（3D 球面）、`none` 清屏；覆盖 5 画幅（`9:16` / `3:4` / `1:1` / `16:9` / `2.35:1`）× 5 运动（骑行 / 滑雪 / 摩托 / 跑步 / 潜水） | 所有坐标采用 `0..1` 归一化值，组件内部只消费像素 `box`，完全画幅无关 |
| **自由编辑与我的布局** | 2D 模式下点击选中、拖拽、8 方向缩放、居中磁吸辅助线、长按 0.65s 复位单组件、一键保存含封面快照的个人布局 | 旋转与缩放后严格防越界；AR/3D 锁定组件禁止拖动；封面回执超时不阻断坐标保存 |
| **3D 球面与高速动画** | 2D 皮肤离屏渲染零拷贝贴合 Three.js 内凹球面；手指拖动 1:1 限角环视 + 橡皮筋回弹 + 双击归中；超速触发 `trans_0000x` / `loop_0000x` 序列帧动效 | 按需懒加载 Three.js；静止自动休眠 0% GPU 空转；单 Canvas 复用控制显存 |
| **路线图循环绘制** | 全皮肤统一绘制完整路线底轨 + 已走荧光轨迹 + 起终点锚点 + 当前动态定位点从头走到尾并自动循环 | 潜水自动切深度剖面曲线；循环模式片尾结算无跨圈直线飞线 |
| **通用片头 / 片尾 Summary** | `frameType = start / normal / end` 统一驱动片头卡与片尾汇总统计（速度/心率/爬升/热量/最大深度/轨迹） | 跨皮肤通过配置接入，多语种安全大小写格式化 |
| **专业辅助与埋点** | ND 滤镜模拟（手动/智能推荐档位 + 震动阈值）、动态侧倾（Tilt）、4 语言切换、公英制切换、WebView 封面精准曝光埋点 v4 | 离线包相对路径 + MD5 清单构建校验 |

### 1.3 技术栈与核心目录结构

- **核心技术栈**：React 19、TypeScript、Vite 8、Zustand 5（`subscribeWithSelector`）、Konva 10 / `react-konva`、Three.js 0.186。
- **核心代码分层**：

```text
apps/dashboard/src/
├── types.ts                      # 全局契约层（SportSample / WidgetFrame / TemplateConfig / Scene3DConfig）
├── message/                      # 分域 JSBridge 注册层（按入口按需引入与打包）
│   ├── bridgeCore.ts             # 统一 { type, data } 派发与 window 事件白名单挂载
│   ├── globalMessage.ts          # 双端共用事件（initConfig / syncConfig / session.*）
│   ├── maskMessage.ts            # mask 专属（refreshData / layout.apply / layout.snapshot.request）
│   └── controllerMessage.ts      # controller 专属（layout.commit / layout.snapshot / scene3d.view）
├── store/
│   ├── configStore.ts            # 唯一配置真相源（大 Config Store，跨页同步）
│   ├── common.ts                 # 运行期高频遥测流（sample 20Hz / series 4Hz / summary）
│   ├── mask.ts                   # mask 局部态（自定义布局覆盖 / 选中态 / 高速帧 key）
│   └── controller.ts             # controller 局部态（我的布局持久化 / 埋点日志 / 模拟源）
├── lib/                          # 皮肤自包含目录（每套皮肤独立维护配置 + 专属组件 + 导出）
│   ├── rhythm/                   # 2D「节奏」皮肤（config.ts + 6 个无框霓虹组件）
│   └── holo-scifi/               # 3D「科幻」皮肤（config.ts + highSpeedAnim.ts + 6 个科幻组件）
├── page/
│   ├── mask/                     # 渲染页：5 层 Konva 隔离 + 懒加载 ThreeSphereWrapper
│   ├── controller/               # 控制页：AppController / StudioController 分治 + 6 个功能面板
│   └── dev/                      # 调试与视频回放台（仅开发环境）
├── three/                        # 纯 Three.js 引擎（无 React 依赖）
│   ├── ThreeScene.ts             # 生命周期、按需休眠循环、WebGL 上下文恢复、确定性出图
│   ├── SphereSurface.ts          # 内凹球面几何、BackSide 镜像 UV、零拷贝 CanvasTexture
│   ├── CameraController.ts       # 1:1 像素→弧度跟手拖拽、橡皮筋边界、惯性滑行、双击归中
│   └── SceneGuides.ts            # 球面经纬网格与三色坐标轴辅助线
├── widgets/                      # 通用 2D 组件库（Track / Speed / Heart / SummaryLayer 等）
└── utils/                        # bridge.ts / platform.ts / route.ts / geometry.ts / mock.ts / units.ts
```

---

## 二、总体架构与核心技术细节（附源码）

### 2.1 双入口分离与按需打包

`controller.html` 与 `mask.html` 物理分离为两个 Vite 入口，并使用 `base: "./"` 保证产物既能部署到 Web 子路径 `/app-dashboard/`，也能直接打进 iOS / Android 本地离线包。依赖按更新频率拆为 `vendor-react`、`vendor-state`、`vendor-three`、`vendor-konva` 四个独立 chunk；`ThreeSphereWrapper` 采用 `React.lazy` 动态导入，用户只使用 2D 皮肤时完全不加载 528 KB 的 `vendor-three`。

```ts
// apps/dashboard/vite.config.ts
export default defineConfig({
  base: "./",
  plugins: [react()],
  define: {
    __BUILD_PLATFORM__: JSON.stringify(buildPlatform),
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString().slice(0, 19).replace("T", " ")),
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    cssCodeSplit: true,
    rollupOptions: {
      input: {
        mask: r("./mask.html"),
        controller: r("./controller.html"),
      },
      output: {
        codeSplitting: {
          groups: [
            { name: "vendor-react", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 40 },
            { name: "vendor-state", test: /node_modules[\\/]zustand[\\/]/, priority: 35 },
            { name: "vendor-three", test: /node_modules[\\/]three[\\/]/, priority: 30 },
            { name: "vendor-konva", test: /node_modules[\\/](konva|react-konva|react-reconciler|its-fine)[\\/]/, priority: 20 },
          ],
        },
      },
    },
  },
})
```

### 2.2 分域 JSBridge 通信内核

整体通信链路如下：

```text
               ┌──────────────────────── App / Studio 原生宿主中转 ────────────────────────┐
               │  (Web 预览态自动降级为：iframe postMessage + BroadcastChannel + LRU 去重)  │
               ▼                                                                           ▼
     ┌───────────────────┐                                                       ┌───────────────────┐
     │  controller.html  │                                                       │     mask.html     │
     │  globalMessage    │ ──── syncConfig / layout.apply / snapshot.req ──────▶ │  globalMessage    │
     │  controllerMessage│ ◀─── layout.commit / layout.snapshot / scene3d.view ─ │  maskMessage      │
     └───────────────────┘                                                       │  (含 refreshData) │
                                                                                 └───────────────────┘
```

关键设计有两点：
1. **分域按需注册**：`globalMessage.ts` 注册双端共用配置事件；`maskMessage.ts` 仅在 `page/mask/main.tsx` 引入，注册 `refreshData`、`layout.apply`、`layout.snapshot.request`；`controllerMessage.ts` 仅在 `page/controller/main.tsx` 引入。只有当前页注册过的事件才会挂载到 `window.__DASH_HANDLERS__[type]` 与 `window[type]`，既还原原生直调习惯，又避免把对端逻辑打进本页包体。
2. **统一入站校验与 LRU 幂等去重**：无论原生调 `window.nativeCallJs`、直调 `window.refreshData(data)`，还是浏览器下经 `iframe` + `BroadcastChannel` 双通道送达，全部汇聚到 `dispatchBridgeInbound` 走同一条归一化、类型白名单与 240 条 LRU ID 去重通道。

```ts
// apps/dashboard/src/message/bridgeCore.ts（核心注册与 window 挂载）
const WINDOW_DIRECT_EVENTS = new Set(["refreshData", "initConfig", "syncConfig", "triggerNextGuide"])

function syncWindowRegistry(type: string) {
  if (typeof window === "undefined") return
  if (!window.__DASH_HANDLERS__) window.__DASH_HANDLERS__ = {}

  const bucket = registry.get(type)
  if (!bucket || bucket.size === 0) {
    delete window.__DASH_HANDLERS__[type]
    if (WINDOW_DIRECT_EVENTS.has(type)) {
      delete (window as unknown as Record<string, unknown>)[type]
    }
    return
  }

  // 直调 window[type] 也统一回流 dispatchBridgeInbound，共享 normalize、路由校验与 LRU 去重
  const invoker = (raw: unknown) => {
    let payload = raw
    if (typeof payload === "string") {
      try { payload = JSON.parse(payload) } catch { /* 非 JSON 字符串保持原值 */ }
    }
    if (payload && typeof payload === "object" && "type" in payload && "data" in payload) {
      dispatchBridgeInbound(payload)
      return
    }
    dispatchBridgeInbound({ type, data: payload, from: "native", ts: Date.now() })
  }
  window.__DASH_HANDLERS__[type] = invoker
  if (WINDOW_DIRECT_EVENTS.has(type)) {
    ;(window as unknown as Record<string, unknown>)[type] = invoker
  }
}
```

```ts
// apps/dashboard/src/utils/bridge.ts（宿主容器探测 + LRU 幂等去重）
export function detectHost(): NativeHostKind {
  if (typeof window === "undefined") return "browser"
  if (typeof window.jsCallNative === "function" || typeof window.AndroidBridge?.postMessage === "function") {
    return "android"
  }
  const wk = (window as unknown as { webkit?: { messageHandlers?: Record<string, NativePostTarget> } }).webkit
  if (wk?.messageHandlers?.dash?.postMessage || wk?.messageHandlers?.dashboard?.postMessage || wk?.messageHandlers?.jsCallNative?.postMessage) {
    return "ios-wkwebview"
  }
  if (window.CallBridge) return "studio"
  if (window.ReactNativeWebView?.postMessage) return "react-native"
  if (window.parent && window.parent !== window) return "iframe"
  return "browser"
}

function rememberId(id: string | undefined): boolean {
  if (!id) return false
  if (seenSet.has(id)) return true
  seenSet.add(id)
  seenIds.push(id)
  if (seenIds.length > 240) {
    const oldest = seenIds.shift()
    if (oldest) seenSet.delete(oldest)
  }
  return false
}
```

### 2.3 双页同构大 ConfigStore 与高频遥测流解耦

早期架构将配置字段分散在 `common` / `mask` / `controller` 三个 store 中，容易发生状态漂移与双向同步死循环。重构后严格拆分为：
- **`useConfigStore`（低频配置唯一真相源）**：保存 `template`、`enabledItems`、`aspect`、`sport`、`locale`、`frameMode`、`ndConfig`、`tiltConfig`、`scene3d` 等；用 `lastOrigin: "local" | "peer" | "native"` 区分变更来源——只有 `origin === "local"` 的 UI 改动才会向对端发送 `syncConfig`，收到对端同步时走 `hydrateConfig(patch, "peer")` 静默落盘，彻底根绝双向消息乒乓回环。
- **`useCommonStore`（高频遥测流）**：仅承载运行期 `sample` / `series` / `summary`。瞬时 `sample` 保持 **20Hz** 实时更新；历史数组 `series` 按 **4Hz（≥250ms）** 降采样入队并做有界裁剪，数组拷贝与 GC 压力直接下降 **80%**。

```ts
// apps/dashboard/src/store/configStore.ts（本地改动 vs 远端静默回填）
setConfig: (patch) =>
  set((prev) => ({
    ...patch,
    enabledItems: patch.enabledItems ? { ...patch.enabledItems } : prev.enabledItems,
    ndConfig: patch.ndConfig ? clampNd(prev.ndConfig, patch.ndConfig) : prev.ndConfig,
    tiltConfig: patch.tiltConfig ? clampTilt(prev.tiltConfig, patch.tiltConfig) : prev.tiltConfig,
    scene3d: patch.scene3d ? clampScene3D(prev.scene3d, patch.scene3d) : prev.scene3d,
    lastOrigin: "local",       // 标记为本地改动，触发 bridge 向对端 syncConfig
    lastSyncedAt: Date.now(),
  })),

hydrateConfig: (patch, origin = "peer") =>
  set((prev) => ({
    template: patch.template ?? prev.template,
    enabledItems: patch.enabledItems ? { ...patch.enabledItems } : prev.enabledItems,
    aspect: patch.aspect ?? prev.aspect,
    sport: patch.sport ?? prev.sport,
    // ...其余配置字段合并与限幅...
    initialized: origin === "native" ? true : prev.initialized,
    lastOrigin: origin,        // 标记为 peer/native，静默更新绝不回发
    lastSyncedAt: Date.now(),
  })),
```

```ts
// apps/dashboard/src/store/common.ts（20Hz 瞬时值 + 4Hz 历史曲线降采样）
pushSample: (sample) => {
  const { series, session, state } = get()
  const last = series.length > 0 ? series[series.length - 1] : null
  const restarted = last !== null && sample.t < last.t
  // 瞬时 sample 保持 20Hz 实时刷新；轨迹/曲线历史 series 按 4Hz（>=250ms）降采样入队
  const shouldAppend = restarted || !last || sample.t - last.t >= 0.25
  let nextSeries = series
  if (shouldAppend) {
    const limit = bufferLimit(Math.max(0.25, session?.sampleInterval ?? 0.25))
    const appended = restarted ? [sample] : series.concat(sample)
    nextSeries = appended.length > limit ? appended.slice(appended.length - limit) : appended
  }
  set({
    sample,
    series: nextSeries,
    state: state === "idle" ? "recording" : state,
    bridge: get().bridge === "live" ? "live" : "mock",
  })
},
```

### 2.4 皮肤自包含配置矩阵与旋转防越界

每套皮肤独立目录维护 `config.ts`、专属组件与导出，布局按「**画幅 → 运动类型 → 组件归一化帧**」声明：

```ts
// apps/dashboard/src/lib/rhythm/config.ts（归一化 0..1 布局矩阵节选）
const f = (id: string, x: number, y: number, w: number, h: number): WidgetFrame => ({ id, x, y, w, h })

const portraitDefault: WidgetFrame[] = [
  f("heart", 0.04, 0.04, 0.44, 0.13),
  f("track", 0.54, 0.04, 0.42, 0.19),
  f("datetime", 0.04, 0.185, 0.44, 0.048),
  f("speed", 0.02, 0.56, 0.54, 0.275),
  f("altitude", 0.56, 0.565, 0.4, 0.12),
  f("gforce", 0.58, 0.69, 0.36, 0.155),
  f("stats", 0.03, 0.865, 0.94, 0.105),
]
```

当组件经过拖拽、缩放或旋转时，`clampFrame` 必须**先计算旋转后的外接矩形（AABB）缩放尺寸，再约束中心点坐标**，并透传 `locked` 字段防止锁定态在坐标归一化过程中丢失：

```ts
// apps/dashboard/src/utils/geometry.ts
export function rotatedSize(w: number, h: number, deg: number): Size {
  const r = (deg * Math.PI) / 180
  const c = Math.abs(Math.cos(r))
  const s = Math.abs(Math.sin(r))
  return { w: w * c + h * s, h: w * s + h * c }
}

export function clampFrame(frame: WidgetFrame, area: Size): WidgetFrame {
  const rot = frame.rotation ?? 0
  let w = Math.max(0.02, frame.w) * area.w
  let h = Math.max(0.02, frame.h) * area.h
  let rs = rotatedSize(w, h, rot)

  // 1. 先按外接框缩放至可容纳范围
  const shrink = Math.min(1, area.w / Math.max(1, rs.w), area.h / Math.max(1, rs.h))
  if (shrink < 1) {
    w *= shrink
    h *= shrink
    rs = rotatedSize(w, h, rot)
  }

  // 2. 再约束旋转中心点（与 Konva Group offset 设在中心点严格对称）
  const cxRaw = (frame.x + frame.w / 2) * area.w
  const cyRaw = (frame.y + frame.h / 2) * area.h
  const cx = Math.min(Math.max(cxRaw, rs.w / 2), Math.max(rs.w / 2, area.w - rs.w / 2))
  const cy = Math.min(Math.max(cyRaw, rs.h / 2), Math.max(rs.h / 2, area.h - rs.h / 2))

  return {
    id: frame.id,
    w: w / area.w,
    h: h / area.h,
    x: (cx - w / 2) / area.w,
    y: (cy - h / 2) / area.h,
    rotation: rot,
    ...(frame.locked ? { locked: true } : {}),
  }
}
```

### 2.5 Konva 五层动静分离渲染架构

在 20Hz 实时遥测流下，如果把所有组件放进同一个 Konva `<Layer>` 并由顶层页面订阅 `sample`，每一帧都会触发整棵 React 树重渲染 + 整张 Canvas 像素全量重绘 + 背景/交互选框冗余命中测试。

项目通过 `layerSpec.ts` 把 2D 舞台按更新频率与交互职责拆成 **最多 5 个独立按需挂载的 Konva `<Layer>`**（无对应内容不挂载，节省显存）：

```text
Layer 5 · InteractionLayer    ── Transformer 选框 + 居中磁吸辅助线（截屏封面时一键隐藏）
Layer 4 · EffectsOverlayLayer ── ND 滤镜 + 皮肤特效层（listening={false}，无激活不挂载）
Layer 3 · DynamicWidgetsLayer ── 仅本层订阅 20Hz sample/series（速度 / 心率 / G值 / 轨迹 / 结算帧）
Layer 2 · StaticWidgetsLayer  ── 仅订阅整型秒 Math.floor(sample.t)（≤1Hz：source / datetime）
Layer 1 · MotionBackdrop      ── 实景背景层（listening={false}，透明叠加模式不挂载）
```

顶层 `MaskApp` **完全不订阅 `sample` / `series`**，静动态严格隔离：

```tsx
// apps/dashboard/src/page/mask/layers/StaticWidgetsLayer.tsx
export const StaticWidgetsLayer = memo(function StaticWidgetsLayer({ frames, ctx, edit }: Props) {
  // 订阅原始整型秒：同一秒内的 20 次遥测推送 Object.is 相等，触发 0 次 React 重渲染
  const secondTick = useCommonStore((s) => (s.sample ? Math.floor(s.sample.t) : -1))
  const sample = secondTick >= 0 ? useCommonStore.getState().sample : null

  if (frames.length === 0) return null

  return (
    <Layer name="layer-static" listening={edit.editable}>
      {frames.map((frame) => (
        <WidgetNodeGroup key={frame.id} frame={frame} ctx={ctx} edit={edit} sample={sample} series={EMPTY_SERIES} summary={null} />
      ))}
    </Layer>
  )
})
```

```ts
// apps/dashboard/src/page/mask/layers/layerSpec.ts（自动分流与 zIndex 排序）
export const WIDGET_DEFAULT_LAYER: Record<string, WidgetLayerId> = {
  source: "static",
  datetime: "static",
}

export function partitionFramesByLayer(frames: readonly WidgetFrame[]): PartitionedFrames {
  const s: WidgetFrame[] = [], d: WidgetFrame[] = [], o: WidgetFrame[] = []
  for (const frame of frames) {
    const layer = resolveWidgetLayer(frame)
    if (layer === "static") s.push(frame)
    else if (layer === "overlay") o.push(frame)
    else d.push(frame)
  }
  const staticFrames = sortByZIndex(s)
  const dynamicFrames = sortByZIndex(d)
  const overlayFrames = sortByZIndex(o)
  return {
    staticFrames, dynamicFrames, overlayFrames,
    orderedFrames: [...staticFrames, ...dynamicFrames, ...overlayFrames], // 3D 单离屏纹理复用同一层级顺序
  }
}
```

### 2.6 Three.js 内凹球面零拷贝渲染与按需休眠

3D 皮肤不需要为 Three.js 重写一套 UI 组件，而是采用 **「标准 2D Konva 离屏绘制 → 零拷贝 `CanvasTexture` → Three.js 内凹球面 `BackSide` 投影」** 架构：

1. **零拷贝纹理绑定 + 内壁 UV 水平镜像**：将隐藏离屏 Konva `<Layer>` 的真实 `HTMLCanvasElement` 直接传给 `new CanvasTexture(sourceCanvas)`；由于相机位于球体内部朝 `-Z` 观看内壁（`side: BackSide`），通过 `texture.repeat.set(-1, 1); texture.offset.set(1, 0)` 水平翻转 UV，保证文字正向清晰可读。
2. **多画幅安全包角反算**：`sphereSpecForAspect` 为 5 种画幅独立指定离屏纹理分辨率、`phiLen / thetaLen` 球面张角与 `baseVFov`，确保任何画幅四角文字都不会被相机视锥裁切。
3. **按需唤醒 + 静止自动休眠 + 拖拽纹理退让**：`ThreeScene` 不再常驻 60fps 空转——只有纹理脏标记、拖拽/惯性期或 `awakeUntilMs` 窗口内才调度 `requestAnimationFrame`，收敛后自动停止 rAF 实现 **0% GPU 空转**；手指拖动期间将纹理上传节流从 `45ms` 放宽到 `120ms`，优先保障 60/120fps 跟手不掉帧。

```ts
// apps/dashboard/src/three/SphereSurface.ts（零拷贝 CanvasTexture + 内壁镜像 UV）
constructor(sourceCanvas: HTMLCanvasElement, aspect: AspectRatio, initRadius: number, initCurvature: number) {
  this.spec = sphereSpecForAspect(aspect)
  this.texture = new CanvasTexture(sourceCanvas)
  this.texture.colorSpace = SRGBColorSpace
  // 贴在球面内壁（BackSide）时水平镜像翻转 UV，保证文字正向可读
  this.texture.repeat.set(-1, 1)
  this.texture.offset.set(1, 0)

  const built = this.createGeometry(initRadius, initCurvature)
  const mat = new MeshBasicMaterial({
    map: this.texture,
    transparent: true,
    side: BackSide,
    depthWrite: false,
  })
  this.mesh = new Mesh(built.geom, mat)
  this.root.add(this.mesh)
}
```

```ts
// apps/dashboard/src/three/ThreeScene.ts（按需休眠循环 + 拖拽期纹理上传退让 + 确定性逐帧导出）
private readonly loop = (now: number): void => {
  this.rafId = 0
  if (this.disposed || !this.started || this.contextLost || document.hidden) return

  const dtSec = this.lastFrameMs > 0 ? MathUtils.clamp((now - this.lastFrameMs) / 1000, 1 / 240, 0.05) : 1 / 60
  this.lastFrameMs = now
  const cfg = this.getConfig()

  // 拖拽滑动期间放宽纹理上传窗口（120ms vs 平时 45ms），优先保证跟手不掉帧
  const uploadInterval = this.controller.isDragging ? 120 : 45
  if (this.dirty && now - this.lastUploadMs >= uploadInterval) {
    this.dirty = false
    this.lastUploadMs = now
    this.onBeforeUpload?.()
    this.surface.markTextureDirty()
    this.awakeUntilMs = Math.max(this.awakeUntilMs, now + 100)
  }

  const active = this.dirty || this.controller.isActive || now < this.awakeUntilMs
  this.applyState(cfg, dtSec, !active)
  this.renderer.render(this.scene, this.camera)

  if (active) this.rafId = requestAnimationFrame(this.loop) // 静止收敛后停止调度 rAF
}

// 供云导出/截图同步调用：关闭常驻 preserveDrawingBuffer，同调用栈先 render 再 toDataURL
renderFrame(overrides?: Partial<Scene3DConfig>): string {
  if (this.disposed || this.contextLost) return ""
  const cfg = overrides ? { ...this.getConfig(), ...overrides } : this.getConfig()
  this.applyState(cfg, 1 / 60, true)
  this.onBeforeUpload?.()
  this.surface.markTextureDirty()
  this.renderer.render(this.scene, this.camera)
  return this.renderer.domElement.toDataURL("image/png")
}
```

### 2.7 3D 高速状态序列帧动画引擎

还原原版 3D 皮肤的高速状态演出：当速度达到阈值进入高速状态时，依次经历 **进入过渡（`trans_00001..00048`）→ 高速巡航循环（`loop_00001..00060`）→ 降速退出倒播（`trans_00048..00001`）→ 空闲（`idle`）** 共 108 帧序列。

- **双模式驱动**：支持宿主通过 `refreshData` 显式传入 `animKey + animFrame` 做确定性拼 key（逐帧导出），也支持按速度阈值 + **12% 滞回区间（`exitThreshold = enterThreshold * 0.88`）** 防抖自动推进状态机。
- **单块 Canvas 显存复用**：若将 108 张 `720×405` RGBA 位图全量常驻内存，占用高达 **~126 MB**，极易在 iOS WKWebView 触发 Jetsam 闪退。现改为单块复用离屏 Canvas 按 `frameKey` 按需绘制（命中同帧零重绘），显存占用直降至 **1.16 MB（降幅 99%）**，同时完全保留 `trans_0000x / loop_0000x` 资源命名契约。

```ts
// apps/dashboard/src/lib/holo-scifi/highSpeedAnim.ts
export const TRANS_FRAME_COUNT = 48
export const LOOP_FRAME_COUNT = 60

export function buildSequenceFrameKey(prefix: SequencePrefix, frame: number): string {
  const max = prefix === "trans" ? TRANS_FRAME_COUNT : LOOP_FRAME_COUNT
  const clamped = Math.max(1, Math.min(max, Math.round(frame)))
  return `${prefix}_${String(clamped).padStart(5, "0")}`
}

// HighSpeedAnimator.step 核心状态机（含 12% 滞回防抖）
const exitThreshold = enterThreshold * 0.88
const isHigh =
  typeof sample.highSpeed === "boolean"
    ? sample.highSpeed
    : this.phase === "loop" || this.phase === "enter"
      ? sample.speed >= exitThreshold
      : sample.speed >= enterThreshold

if (isHigh) {
  if (this.phase === "idle" || this.phase === "exit") {
    this.phase = "enter"
    this.frame = Math.max(1, this.frame)
  }
  if (this.phase === "enter") {
    this.frame += 2
    if (this.frame >= TRANS_FRAME_COUNT) { this.phase = "loop"; this.frame = 1 }
  } else if (this.phase === "loop") {
    this.frame = (this.frame % LOOP_FRAME_COUNT) + 1
  }
} else {
  if (this.phase === "loop") { this.phase = "exit"; this.frame = TRANS_FRAME_COUNT }
  else if (this.phase === "enter") { this.phase = "exit" }
  if (this.phase === "exit") {
    this.frame -= 2
    if (this.frame <= 0) { this.phase = "idle"; this.frame = 0 }
  }
}
```

### 2.8 3D 球面 1:1 跟手限角相机控制

3D 球面如果简单用固定系数 `dx * 0.005` 旋转相机，在不同画幅/FOV 下会出现手指划过半屏但球面只转一点点（发飘/滞后）的问题。`CameraController.ts` 实现了四项关键手势体验：
1. **按画布高度与当前垂直 FOV 精确换算 1:1 像素→弧度**（`radPerPixel`），手指按住球面上的哪个图标，拖到哪就跟到哪。
2. **帧率无关指数平滑（`1 - Math.exp(-rate * dt)`）**，保证 30Hz / 60Hz / 120Hz 高刷屏手感完全一致。
3. **边界橡皮筋阻尼（`rubberBandAngle`）+ 松手惯性滑行 + 半途接管无跳变**。
4. **拖拽期 0 次 React 重渲染**：角度提示胶囊通过 DOM `ref` 直接写 `textContent`，向 `controller` 的桥接同步节流到 `100ms` + 松手提交。

```ts
// apps/dashboard/src/three/CameraController.ts
export function rubberBandAngle(val: number, limit: number): number {
  if (limit <= 0) return 0
  const abs = Math.abs(val)
  if (abs <= limit) return val
  const over = abs - limit
  const maxOver = Math.min(MathUtils.degToRad(6), limit * 0.22)
  const damped = (over * maxOver) / (over + maxOver)
  return Math.sign(val) * (limit + damped)
}

export function dampAlpha(rate: number, dtSec: number): number {
  return 1 - Math.exp(-rate * Math.max(0, dtSec))
}

private radPerPixel(cfg: Scene3DConfig): number {
  const h = Math.max(120, this.dom.clientHeight || 500)
  const vFovRad = MathUtils.degToRad(MathUtils.clamp(this.getVFovDeg(), 24, 120))
  const base = (2 * Math.tan(vFovRad / 2)) / h
  const radius = Math.max(0.5, cfg.radius || 2.6)
  const distScale = MathUtils.clamp((radius - cfg.camZ) / radius, 0.45, 1.35)
  return base * distScale
}
```

### 2.9 统一完整路线绘制与循环定位系统

为了解决此前各皮肤路线各自为政（`RhythmTrack` 底轨与实时点脱轨、`Track`/`SciFiTrack` 缺少完整底轨、循环播放时结算页出现跨屏飞线）的问题，抽离了单一真相源 `utils/route.ts`：

1. **Catmull-Rom 样条 + 96 点等弧长重采样**：为 5 种运动内置代表性控制点，先细分样条再按累计弧长均匀重采样，确保当前点沿弯道与直道均以**恒定几何速度**平滑滑动。
2. **完整路线底轨 + 已走荧光高亮 + 起终点 + 动态定位点**：`buildRouteRenderData()` 一次产出 `fullPts`、`donePts`、`start`、`end`、`head`；`mock.ts` 与 `replay.ts` 统一按 `routeProgress ∈ [0, 1)` 推进并循环回绕，三套路线组件（`TrackWidget` / `RhythmTrackWidget` / `SciFiTrackWidget`）全部消费同一数据契约。

```ts
// apps/dashboard/src/utils/route.ts（等弧长重采样 + 渲染数据构建）
export function buildRouteRenderData(
  sport: SportType,
  progress: number,
  x0: number,
  y0: number,
  width: number,
  height: number,
): RouteRenderData {
  const route = getSportRoute(sport)
  const p = wrapRouteProgress(progress)
  const fullPts: number[] = []
  for (const pt of route) fullPts.push(x0 + pt.x * width, y0 + pt.y * height)

  const exact = p * (route.length - 1)
  const idx = Math.min(route.length - 2, Math.floor(exact))
  const frac = exact - idx
  const a = route[idx], b = route[idx + 1]
  const hx = x0 + (a.x + (b.x - a.x) * frac) * width
  const hy = y0 + (a.y + (b.y - a.y) * frac) * height

  const donePts: number[] = []
  for (let i = 0; i <= idx; i++) donePts.push(x0 + route[i].x * width, y0 + route[i].y * height)
  donePts.push(hx, hy)

  return {
    fullPts, donePts,
    start: { x: x0 + route[0].x * width, y: y0 + route[0].y * height },
    end: { x: x0 + route[route.length - 1].x * width, y: y0 + route[route.length - 1].y * height },
    head: { x: hx, y: hy },
    progress: p,
  }
}
```

### 2.10 Android / iOS 差异化 DPR 策略

不同平台 WebView 对 `devicePixelRatio` 的硬件特性截然不同，统一走 `getPlatformDprProfile()` 分别治理 4 类场景（`konva` / `webgl` / `offscreen` / `snapshot`）：

| 平台 / 场景 | Konva 2D | WebGL 3D | 离屏 3D 纹理 | 封面快照 | 设计原因 |
| --- | --- | --- | --- | --- | --- |
| **Android WebView** | `floor(rawDpr)` 封顶 `2` | `1.5`（≥1.75 时）或 `1` | `1` | `0.4` | 消除 `2.625/2.75/3.5` 非整数 DPR 引发的亚像素锯齿与中低端 GPU 填充率瓶颈 |
| **iOS WKWebView** | `round(rawDpr)` 封顶 `2` | 封顶 `2` | `1` | `0.45` | 规避 3x 屏 9 倍像素面积触碰 WKWebView Jetsam 显存红线导致白屏/闪退 |
| **Studio 桌面端** | 封顶 `2` | 封顶 `2` | `1` | `0.5` | 桌面 GPU 充裕，保 4K/Retina 锐利度 |
| **云导出 (`?export=1`)** | `1` | `1` | `1` | `0.5` | 宿主已按目标视频物理分辨率开画布，禁止二次倍率放大 |

```ts
// apps/dashboard/src/utils/platform.ts
if (exportMode) {
  konva = 1; webgl = 1; snapshot = 0.5
} else if (platform === "android") {
  // 向下取整消除非整数 DPR 亚像素模糊；WebGL 限幅 1.5 保帧率
  konva = clamp(Math.max(1, Math.floor(rawDpr)), 1, 2)
  webgl = rawDpr >= 1.75 ? 1.5 : 1
  snapshot = 0.4
} else if (platform === "ios") {
  // iOS DPR 规整为 2/3，封顶 2 守住 WKWebView Jetsam 显存上限
  const rounded = Math.round(rawDpr)
  konva = clamp(rounded, 1, 2)
  webgl = clamp(rounded, 1, 2)
  snapshot = 0.45
}
```

### 2.11 WebView 模板封面精准曝光埋点 v4

`IntersectionObserver` 在 iOS WKWebView 下 `threshold: 1` 经常误报，而 Android `smooth scroll` 事件稀疏会导致普通防抖在滑动半途误判停稳。`useTemplateExposure.ts` 采用 4 项加固措施：
1. **模块级去重集合**：生命周期对齐 WebView 会话，切换「模板列表 ↔ 我的布局」不丢失去重记录。
2. **双维度去重键**：`template:${key}` 与 `my_layout:${timestamp}` 显式区分同一皮肤下的多个个人布局。
3. **`getBoundingClientRect` + `1px` 容差**：精确判断封面是否完整落入滚动容器。
4. **连续两轮位置停稳校验**：隔 `settleDelay (200ms)` 连续采样两次 `scrollLeft:scrollTop` 完全一致才确认停稳并上报。

```ts
// apps/dashboard/src/page/controller/hooks/useTemplateExposure.ts
function isFullyVisibleIn(el: HTMLElement, rootRect: DOMRect): boolean {
  const r = el.getBoundingClientRect()
  if (r.width <= 0 || r.height <= 0) return false
  const EPS = 1 // 兼容 iOS 亚像素取整
  return (
    r.left >= rootRect.left - EPS && r.right <= rootRect.right + EPS &&
    r.top >= rootRect.top - EPS && r.bottom <= rootRect.bottom + EPS
  )
}

// 连续两轮滚动位置完全一致才确认停稳并触发曝光上报
tickRef.current = () => {
  if (!enabledRef.current) return
  const pos = getScrollPos()
  if (lastPosRef.current !== pos) {
    lastPosRef.current = pos
    timerRef.current = setTimeout(() => tickRef.current(), settleDelay)
    return
  }
  report()
}
```

---

## 三、项目实现与演进过程

项目并非一次性堆砌成型，而是沿「**架构拆解 → 原版能力还原 → 3D 与动效增强 → 性能深度治理 → 工程化闭环**」6 个阶段逐步演进：

| 阶段 | 核心目标 | 关键交付与架构变化 |
| --- | --- | --- |
| **阶段 1 · 双入口与皮肤骨架** | 确立 `controller` / `mask` 职责边界与配置契约 | 建立 `types.ts` 归一化坐标契约、Vite 双 HTML 入口、`lib/<skin>/` 自包含目录、Konva 通用组件与 `dev.html` 调试回放台 |
| **阶段 2 · 原版通信与 Store 对齐** | 1:1 还原 App/Studio 真实通信与配置同步模型 | 落地 `bridgeCore` + `global/mask/controller` 分域按需注册；抽离唯一真相源 `configStore.ts`，消除多 store 双写；拆分 `AppController` / `StudioController` 双平台面板；补齐我的布局、封面快照回执、ND 滤镜、动态侧倾、通用 `SummaryLayer`、曝光埋点 v4 |
| **阶段 3 · 3D 球面与高速动画** | 打造零重复开发的 3D 球面渲染与高速演出 | 实现 `ThreeSphereWrapper` + `SphereSurface`（离屏 Konva 零拷贝贴内凹球面）+ `CameraController`（限角环视）+ `highSpeedAnim.ts`（`trans_0000x` / `loop_0000x` 108 帧高速状态机） |
| **阶段 4 · 跨端 DPR 与高刷体验** | 解决真机显存、锯齿与拖拽跟手问题 | 落地 `platform.ts` 四场景差异化 DPR 档案；升级 `CameraController` 按 FOV 1:1 像素换算 + 橡皮筋阻尼 + 帧率无关指数平滑 + 双击归中 |
| **阶段 5 · 系统性性能治理** | 压降 20Hz 遥测流与 3D 渲染的 CPU / GPU / 显存开销 | Konva 舞台拆为 5 层按需挂载 + `StaticWidgetsLayer` 整型秒订阅；`common.ts` `series` 4Hz 降采样；`ThreeScene` 静止自动休眠 + 拖拽期纹理上传退让；`highSpeedAnim` 单 Canvas 复用（显存 126MB→1.16MB）；修复 `clampFrame` 丢失 `locked` |
| **阶段 6 · 路线图统一与上线闭环** | 补齐视觉闭环并跑通自动化部署门禁 | 新增 `route.ts` 统一 5 类运动等弧长完整路线 + 全皮肤循环移动当前点；构建期加入 `postbuild-manifest` / `verify-manifest` MD5 校验，线上接入 `ArchGuard` 门禁与 `/var/www/app-dashboard` 静态自动发布 |

---

## 四、核心踩坑实录：问题、根因与解决方案

下面按真实排查顺序梳理项目中最具价值的 **10 个典型技术问题**，均可直接作为复盘与面试排障案例使用。

### 问题 1：浏览器双通道预览下的消息重复消费与配置回环风暴
> **现象**：Web 调试模式下修改一次模板，对端收到两次 `syncConfig`，甚至触发 `controller ↔ mask` 无限互相回发导致页面卡死。
>
> **根因**：
> 1. 浏览器模拟原生中转同时启用了内嵌 `iframe postMessage` 与同源 `BroadcastChannel`，同一消息走两条通道抵达对端。
> 2. 收到对端配置后如果直接调用普通 `setConfig`，订阅回调无法区分“本地改动”与“远端回填”，会再次把配置发回去。
>
> **解决方案**：
> - `bridge.ts` 为每条出站信封生成唯一 `id`，入站经过 240 条容量 LRU 集合 `seenSet / seenIds` 幂等去重；直调 `window[type]` 也统一回流到 `dispatchBridgeInbound`。
> - `configStore.ts` 引入 `lastOrigin: "local" | "peer" | "native"`，收到对端/宿主消息走 `hydrateConfig(patch, "peer"|"native")`，桥接监听器只转发 `lastOrigin === "local"` 的变更。

### 问题 2：20Hz 高频遥测导致整个画布与静态组件无效重渲染
> **现象**：实时模拟推流（20Hz）开启后，连每秒只变一次的日期时间、永不变动的品牌徽章以及整个 `MaskApp` 都在每秒重渲染 20 次，移动端掉帧发热。
>
> **根因**：
> 1. 顶层组件直接订阅了 `useCommonStore((s) => s.sample)`，导致整棵子树 20Hz 重跑。
> 2. 所有 Konva 组件堆在同一个 `<Layer>`，局部数字变化迫使整张 Canvas 像素全量重绘。
> 3. `series` 数组每 50ms 执行一次 `concat` 浅拷贝，触发高频垃圾回收（GC）。
>
> **解决方案**：
> - 顶层 `MaskApp` 剥离所有 `sample/series` 订阅，舞台按 `layerSpec.ts` 拆为 5 个独立 `<Layer>`。
> - `StaticWidgetsLayer` 只订阅原始值 `Math.floor(sample.t)`，同一秒内 `Object.is` 相等，实现 **0 次重渲染**。
> - `common.ts` 保持 `sample` 20Hz 实时刷新，但历史曲线 `series` 按 **4Hz（≥250ms）** 节流追加并做容量封顶，数组拷贝 GC 降低 80%。

### 问题 3：Android 碎片化非整数 DPR 与 iOS WKWebView 3x 显存爆红线
> **现象**：同一套画布在 iOS 3x 机型（如 iPhone Pro）容易在切换 3D 皮肤时触发 WKWebView 白屏/WebGL Context Lost；而在 Android `2.75 / 3.5` DPR 机型上细线文字发虚且预览掉帧。
>
> **根因**：
> - iOS 3x 屏像素面积是 1x 的 **9 倍**，叠加离屏 2D 纹理 + WebGL 帧缓冲，极易击穿 WKWebView Jetsam 内存上限。
> - Android 大量非整数 DPR 在 Canvas/WebGL 中会引起亚像素坐标取整发虚，同时中低端 GPU 填充率不足。
>
> **解决方案**：
> - `platform.ts` 建立 `konva / webgl / offscreen / snapshot` 四维 DPR 档案：iOS 封顶 `2x`；Android Konva 向下取整封顶 `2x`、WebGL 保守限幅 `1.5x`；3D 离屏纹理统一锁定 `1x`（本身已按高清逻辑分辨率分配）；云导出模式强制 `1x`。

### 问题 4：108 帧高速序列图全量常驻内存高达 126 MB
> **现象**：3D 科幻皮肤高速动画有 48 帧过渡 + 60 帧循环共 108 帧；最初按 `Map<frameKey, HTMLCanvasElement>` 全量缓存，完整播完一轮高速动画后内存暴涨约 126 MB。
>
> **根因**：每张 `720 × 405 × 4 bytes ≈ 1.16 MB`，108 张未压缩 RGBA 位图同时常驻堆/显存（`108 × 1.16 MB ≈ 126 MB`），在移动 WebView 中不可接受。
>
> **解决方案**：
> - `highSpeedAnim.ts` 改为**单块 `reuseCanvas` 按 `frameKey` 原地重绘**，配合 `lastRenderedKey` 命中短路；内存占用从 **126 MB 降至 1.16 MB（降幅 99%）**，同时 100% 保留 `trans_00001..00048 / loop_00001..00060` 外部序列图切换契约。

### 问题 5：3D 球面内壁文字左右镜像 & 拖拽视角发飘/掉帧
> **现象**：
> 1. 离屏 Konva 纹理贴到 `SphereGeometry` 内壁（`BackSide`）后，所有速度数字与英文全部左右反向。
> 2. 早期拖拽采用固定系数 `dx * 0.005` + 阻尼跟随，在不同画幅下明显发飘跟不上手指；同时拖拽期间 20Hz 不断把大画布 `texImage2D` 上传到 GPU 造成掉帧。
>
> **解决方案**：
> - `SphereSurface.ts` 对 `CanvasTexture` 设置 `repeat.set(-1, 1); offset.set(1, 0)` 做 UV 水平镜像，彻底纠正内壁文字方向。
> - `CameraController.ts` 改为按当前垂直 FOV 与容器高度计算 `radPerPixel` 实现 **1:1 零滞后跟手**，越界改用平滑橡皮筋阻尼 + 松手惯性滑行。
> - `ThreeScene.ts` 在 `controller.isDragging` 期间将纹理上传节流窗口从 `45ms` 放宽至 `120ms`，同时角度提示改用 DOM Ref 直接更新，拖拽全程 **0 次 React 重渲染**。

### 问题 6：静止态 WebGL 60fps 空转耗电 & `preserveDrawingBuffer` 帧拷贝开销
> **现象**：用户暂停播放且不触碰屏幕时，WebGL 仍以 60fps 持续 `renderer.render()` 消耗 GPU 电量；而为了支持封面截图开启 `preserveDrawingBuffer: true` 又会在移动端每帧强制拷贝 framebuffer。
>
> **解决方案**：
> - `ThreeScene.ts` 实现 `wake(durationMs)` 按需渲染机制：仅在纹理脏标记、拖拽/惯性活跃或 `awakeUntilMs` 窗口内调度 rAF，收敛后先补一帧精确到位渲染再停掉 rAF，实现暂停态 **0% GPU 占用**。
> - 关闭 `preserveDrawingBuffer: false`；`captureSnapshot()` / `renderFrame()` 在**同一同步调用栈**内先 `render()` 再紧接着 `toDataURL()`，兼顾零额外拷贝与 100% 稳定出图。

### 问题 7：`clampFrame` 丢失 `locked` 属性与旋转防越界顺序反转
> **现象**：3D/AR 皮肤的锁定组件在切换画幅经过 `clampFrame` 夹紧后，居然变得可以被拖动了；同时旋转组件靠近边缘缩放后出现一侧诡异留白。
>
> **根因**：
> 1. `clampFrame` 重建返回对象时漏写了 `...(frame.locked ? { locked: true } : {})`。
> 2. 先夹位置再缩尺寸，会导致缩放后中心点偏离边界留下空隙。
>
> **解决方案**：
> - `geometry.ts` 严格先按 `rotatedSize(w, h, rot)` 计算旋转后 AABB 缩小到容器内，再约束中心点，并透传 `locked` 字段；同时在 UI 层与业务动作层双层拦截锁定组件的拖拽/缩放。

### 问题 8：WebView 模板曝光 `IntersectionObserver` 误报与稀疏滚动提前上报
> **现象**：iOS WKWebView 下刚露出一半的模板卡片就触发曝光；Android 上快速惯性滑动中途就误以为停稳上报了中间路过的全部模板；在「模板列表 ↔ 我的布局」切换时还会重复上报。
>
> **根因**：WKWebView 对 `IntersectionObserver` `threshold: 1` 支持不可靠；Android `smooth scroll` 派发 `scroll` 事件间隔可能超过普通防抖阈值；组件内 `useRef` 去重随卸载丢失。
>
> **解决方案**：
> - `useTemplateExposure.ts` 升级为 v4：去重集合提升到**模块级** + 双维键 `template:` / `my_layout:`；用 `getBoundingClientRect` + `1px` 容差判定完整露出；采用**连续两轮 `200ms` 滚动坐标一致**的双轮停稳校验。

### 问题 9：路线图底轨与实时定位点脱轨 & 循环跨圈飞线
> **现象**：`RhythmTrack` 预画的闭合参考环与 `mock.ts` 随机正弦生成的 `x/y` 轨迹完全重合不上，亮线和红点飘在底轨外面；`Track` 与 `SciFiTrack` 缺少完整路线底轨；播放循环一圈后片尾结算图出现一条从终点直插起点的斜线。
>
> **根因**：底轨、模拟推流、结算图各自硬编码了一套不同坐标公式，缺乏单一路线真相源。
>
> **解决方案**：
> - 抽出 `utils/route.ts`，为 5 类运动做 Catmull-Rom 样条 + 96 点等弧长重采样；`mock.ts` / `replay.ts` 统一按 `routeProgress ∈ [0, 1)` 推进循环；三套皮肤的 Track 组件统一调用 `buildRouteRenderData()` 绘制底轨、已走高亮、起终点和循环当前点；`SummaryLayer` 在循环模式下直接渲染完整标准路线消除飞线。

### 问题 10：离线包相对路径错裂与构建版本清单漂移
> **现象**：构建产物挂在 `/app-dashboard/` 子路径或打进 App 本地文件系统时，绝对路径 `/assets/...` 直接 404；增量补丁包曾出现文件名版本号与清单内版本不一致的问题。
>
> **解决方案**：
> - `vite.config.ts` 统一 `base: "./"`，并将版本、平台、构建时间由同一份环境变量与 `package.json` 注入；`npm run build` 串联 `postbuild-manifest.mjs` 与 `verify-manifest.mjs`，逐文件计算并强制校验 MD5，部署通过 `sync-deploy.sh` 自动备份旧目录后原子替换 `/var/www/app-dashboard`。

---

## 五、架构复盘与后续演进方向

### 当前架构沉淀的核心工程原则

1. **关注点物理隔离**：`controller`（UI 交互，零图形库）与 `mask`（纯画布渲染，零管理面板）双入口隔离，既减包体又防互相污染。
2. **单一真相源与单向数据流**：配置统一归口 `configStore`（`lastOrigin` 防回环），遥测统一归口 `common`（20Hz 瞬时 + 4Hz 历史），路线统一归口 `route.ts`。
3. **按频率分层渲染**：静态层 ≤1Hz、动态层 20Hz、3D 静止休眠 0Hz、拖拽期纹理退让，把每一份 CPU/GPU 预算都花在用户能感知的地方。
4. **真机红线前置到架构层**：Android/iOS 差异化 DPR、WKWebView 显存复用、WebView 曝光停稳校验、WebGL 上下文丢失恢复，均不是事后打补丁，而是收敛为可复用基础设施。

### 后续可演进方向

- **外部序列图资产化与预解码**：在保持 `trans_0000x / loop_0000x` 命名契约不变的前提下，可对接真实美术切图（WebP/AVIF 精灵图或按滑窗预加载 `createImageBitmap`），结合 LRU 滑窗控制 3~5 帧在显存内。
- **真实 GPX / FIT 运动文件导入**：将 `route.ts` 扩展为支持用户拖入 `.gpx` / `.fit` 运动文件，经墨卡托投影归一化到 `0..1` 后直接复用现有全皮肤渲染与循环回放链路。
- **WebCodecs / 离线逐帧合成验证**：结合现有 `__THREE_SCENE__.renderFrame()` 与 2D Konva 离屏导出能力，可在浏览器端直接验证视频帧 + 仪表盘透明叠加层的无头合成链路。
