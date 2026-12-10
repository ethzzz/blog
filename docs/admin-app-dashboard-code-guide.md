# Admin 运动仪表盘代码导读

页面入口是 Admin 工具箱的「运动仪表盘」。这份导读以 2026-12-08 核对的部署为准。Admin 页面最近相关提交为 `2fa5a5d`，仪表盘目录最近相关提交为 `ab10ac7`。已核对服务器发布目录与构建目录中的两个 HTML 入口，并对比了本机和服务器上的控制器、画布、3D 入口、ThreeScene、球面和皮肤绘制六个源码文件，内容一致。 [Admin 运动仪表盘](https://haolo.cloud/admin/app-dashboard)

## 入口与数据流

Admin 页面提供「控制器」「画布主体」「透明叠层」三个入口。它用对应 URL 设置 iframe，切换模式或点「刷新」会通过 `key` 重建 iframe。B 端是 Next.js 管理页，仪表盘本体在 C 端 `apps/dashboard`，用 React、Zustand、react-konva、Three.js 和 Vite。静态入口还有服务端的超管校验。 [Admin 页面](</E:/code/NoteLab/notelab-b/src/app/(admin)/app-dashboard/page.tsx:15>) · [超管校验](/E:/code/NoteLab/notelab-java/src/main/java/com/notelab/controller/AuthController.java:175) · [Vite 入口](/E:/code/NoteLab/notelab-c/apps/dashboard/vite.config.ts:20)

```mermaid
flowchart LR
  A["Admin 工具箱"] --> C["controller.html"]
  A --> M["mask.html / 透明叠层"]
  C -->|"view.config / session.sample"| M
  M -->|"layout.commit / scene3d.view / layout.snapshot"| C
  H["宿主 / Mock 数据"] --> B["JSBridge"]
  B --> M
  M --> S["mask 内的 Zustand"]
  S --> K["Konva 2D / 片头 / 结算"]
  S --> T["Three.js 球面"]
```

控制器和画布各自启动 React 并持有自己的 store 实例，共用 store 类型和消息契约。控制器的 `syncFrame()` 会在配置变化和预览 iframe 加载后发送 `view.config`。画布先安装桥接监听，再挂载 React，最后发送 `ui.ready`。 [控制器同步](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/controller/App.tsx:323) · [画布入口](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/mask/main.tsx:18)

## 功能与代码对照

| 在页面上做什么 | 代码怎样响应 | 对照入口 |
| --- | --- | --- |
| 选「不使用」「节奏」「科幻」 | 模板列表点击后清理当前临时布局并写入 `templateId`。`MaskApp` 根据模板的 `renderMask` 和 `frameMode` 选择画布。 | [模板选择](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/controller/App.tsx:699) · [渲染分支](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/mask/App.tsx:172) |
| 切换画幅、运动和语言 | 画幅、运动、语言写入视图状态。画布用 `fitBox()` 按比例居中，再根据当前模板配置取布局。运动能力表集中定义可用指标。 | [画幅和设置](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/controller/App.tsx:1116) · [尺寸换算](/E:/code/NoteLab/notelab-c/apps/dashboard/src/utils/geometry.ts:89) · [运动能力表](/E:/code/NoteLab/notelab-c/apps/dashboard/src/lib/sports.ts:39) |
| 隐藏组件或编辑 2D 布局 | `hidden` 按组件 ID 记录隐藏项。`Transformer` 管缩放和旋转，长按可复位单个组件。3D 的组件按钮锁定，拖动用于调整相机。 | [组件开关](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/controller/App.tsx:874) · [2D 复位与提交](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/mask/App.tsx:293) |
| 保存或应用「我的布局」 | 控制器向画布请求封面抓图，合并封面和归一化布局后持久化。应用时同步模板、画幅、运动与布局。 | [保存与应用](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/controller/App.tsx:466) · [布局存储](/E:/code/NoteLab/notelab-c/apps/dashboard/src/store/controller.ts:56) |
| 拖动 3D 画面或调相机、球面参数 | 控制台的字段写进 `scene3d` 并通过 `view.config` 下发。拖预览从画布发送 `scene3d.view`，控制器同步角度显示。 | [3D 控制台](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/controller/Scene3DConsole.tsx:136) · [拖动回传](/E:/code/NoteLab/notelab-c/apps/dashboard/src/three/CameraController.ts:60) · [控制器接收](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/controller/App.tsx:403) |
| 切片头、常规画面、片尾结算 | `frameMode` 为 `intro` 或 `summary` 时，即使选中「科幻」，也交给 Konva 的 `FrameOverlay`，按运动类型决定汇总字段。 | [画布分流](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/mask/App.tsx:172) · [结算实现](/E:/code/NoteLab/notelab-c/apps/dashboard/src/widgets/FrameOverlay.tsx:131) |
| 切数据源、单位、设备型号、ND 或侧倾 | 模拟样本和宿主样本进入同一消息入口。系统内部用约定的原始单位，绘制时换算公英制。ND 有手动和速度推荐模式，侧倾按灵敏度缩放后限幅。 | [控制器设置](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/controller/App.tsx:951) · [单位和调节规则](/E:/code/NoteLab/notelab-c/apps/dashboard/src/utils/units.ts:6) |
| 导入本地视频看叠层 | 浏览器创建视频的 Object URL，视频放在底层，画布以 `?transparent=1` 挂在上层。 | [选择视频](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/controller/App.tsx:503) · [视频与 iframe](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/controller/App.tsx:609) |
| 查看引导与模板曝光 | `GuideMask` 根据当前步骤的目标元素计算高亮区域。曝光 Hook 等横向列表停稳，检查卡片完整可见，并在页面会话内去重。交互事件进本地日志，同时通过 `ui.event` 发给宿主。 | [引导遮罩](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/controller/GuideMask.tsx:15) · [曝光 Hook](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/controller/hooks/useTemplateExposure.ts:55) · [交互事件](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/controller/App.tsx:266) |

## 一、先跟一条控制器消息

以点击「科幻」为例，可以按 `setView({ templateId }) → syncFrame() → postToFrame() → mask 的 initBridge() → MaskApp` 顺序看。桥接层接受对象或 JSON 字符串，兼容旧消息名和 `payload` 字段，再交给入口做状态更新。返回方向的通道依次尝试 React Native WebView、iOS WKWebView、父 iframe，最后回落到浏览器的 `dash:outbound` 事件。模拟数据走 `session.sample`，控制器把样本同时写到自己的 store 并推给画布。 [模板点击](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/controller/App.tsx:723) · [桥接层](/E:/code/NoteLab/notelab-c/apps/dashboard/src/utils/bridge.ts:103) · [Mock 投递](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/controller/App.tsx:435)

| 存储 | 主要数据 | 阅读时注意 |
| --- | --- | --- |
| `common` | `sample`、`series`、`summary`、会话、模板、单位、画幅、`scene3d` | 会话数据留在内存。采样历史按会话采样间隔计算缓冲上限，时间回退时开启新的历史缓冲。结束会话优先使用宿主提供的汇总。 [common store](/E:/code/NoteLab/notelab-c/apps/dashboard/src/store/common.ts:190) |
| `mask` | 当前布局覆盖、`templateId + aspect + sport` 元数据、显隐、编辑选中态 | 持久化布局、元数据和显隐。选中项与编辑态随页面会话变化。 [mask store](/E:/code/NoteLab/notelab-c/apps/dashboard/src/store/mask.ts:38) |
| `controller` | 我的布局、模拟源设置、全局应用与埋点日志 | 布局、模拟频率、全局开关和首次提示标记写入浏览器本地存储。布局历史最多 50 条，埋点日志为会话数据。 [controller store](/E:/code/NoteLab/notelab-c/apps/dashboard/src/store/controller.ts:56) |

组件显隐的实际读取路径是 `toggleVisible(id) → hidden → view.config → Konva frames 过滤`。`hidden` 目前按组件 ID 保存。页面的「全局应用」开关负责存储偏好和上报事件，当前源码里没有按模板逐份复制显隐的流程。 [控制器组件面板](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/controller/App.tsx:874) · [画布过滤](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/mask/App.tsx:224)

## 二、2D 模板怎样找到组件并画到指定位置

1. `src/lib/index.ts` 用 `import.meta.glob("./*/index.ts")` 注册模板，模板文件导出 `config` 和 `components`。「节奏」复用通用组件表，并覆盖心率、速度、海拔、轨迹、G 值和统计等六个组件。 [模板注册](/E:/code/NoteLab/notelab-c/apps/dashboard/src/lib/index.ts:9) · [节奏模板](/E:/code/NoteLab/notelab-c/apps/dashboard/src/lib/rhythm/index.ts:15)
2. `resolveFrames()` 先检查用户布局的模板、画幅和运动三项是否匹配。没有匹配的覆盖时读取模板布局。这个版本的 2D 配置先索引画幅，再找运动的专用布局或该画幅的 `default`。「节奏」以竖版、方版、宽版三个布局覆盖五种画幅。 [布局解析](/E:/code/NoteLab/notelab-c/apps/dashboard/src/lib/index.ts:50) · [节奏画幅配置](/E:/code/NoteLab/notelab-c/apps/dashboard/src/lib/rhythm/config.ts:39)
3. `KonvaMask` 先从容器测量出目标画幅，再把 `0–1` 的相对坐标换算为像素。外层 `Group` 以盒子中心旋转，内层按卡片区域裁剪。拖动或缩放结束时，`commit()` 把像素坐标换回相对布局，并向父页发 `layout.commit`。 [渲染与位置换算](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/mask/App.tsx:320) · [画幅和旋转边界](/E:/code/NoteLab/notelab-c/apps/dashboard/src/utils/geometry.ts:41)

**保存布局的完整例子** · 拖动「节奏」的速度表，画布通过 `layout.commit` 把最终位置发给控制器，控制器把结果放进 `live`。点击保存优先读取 `live`，再发 `layout.snapshot.request`。画布临时摘掉变换框，对实际画幅裁出低分辨率 JPEG，带上 `requestId` 返回。控制器在 260 毫秒内等封面，超时仍保存坐标。 [控制器保存](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/controller/App.tsx:466) · [画布截图](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/mask/App.tsx:251)

## 三、Three.js 球面是怎样做出来的

**先看整体结构。** 「科幻」模板懒加载 `SphericalDashboardMask`。React 负责在挂载时创建引擎，提供读数据和画皮肤的回调，卸载时销毁引擎。引擎把材质球面、相机和辅助线拆成独立模块。由此可以顺着这条线读完 3D：`HoloSciFiMask → ThreeScene → SphereSurface → skinPainter`。 [模板注册](/E:/code/NoteLab/notelab-c/apps/dashboard/src/lib/holo-scifi/index.ts:4) · [React 入口](/E:/code/NoteLab/notelab-c/apps/dashboard/src/lib/holo-scifi/HoloSciFiMask.tsx:41)

| 想搞懂的事 | 代码里发生了什么 | 对照源码 |
| --- | --- | --- |
| 速度、心率等文字怎么进入 3D | `paintSciFiSkin()` 在离屏的 2D Canvas 上一次画出指标、轨迹和装饰。绘制函数从 store 读取当前样本、序列与设置，画完后把 `CanvasTexture.needsUpdate` 置为 `true`。辅助理解时可先把纹理看成一张持续更新的仪表盘图片。 | [绘制皮肤](/E:/code/NoteLab/notelab-c/apps/dashboard/src/lib/holo-scifi/skinPainter.ts:100) · [提交纹理](/E:/code/NoteLab/notelab-c/apps/dashboard/src/three/SphereSurface.ts:160) |
| 为什么能看到弯曲的画面 | `SphereGeometry` 只取正前方 `-Z` 的球面片。材质用 `BackSide` 显示内壁，水平反转纹理坐标后让内侧文字保持正确朝向。透视相机看到的是贴在内壁上的整张仪表盘皮肤。 | [内壁与 UV](/E:/code/NoteLab/notelab-c/apps/dashboard/src/three/SphereSurface.ts:67) · [球面片构建](/E:/code/NoteLab/notelab-c/apps/dashboard/src/three/SphereSurface.ts:102) |
| 横竖屏下怎样留足边缘 | 按画幅给出离屏纹理尺寸、球面水平及垂直包角和基础垂直 FOV。容器实际宽高交给 `ResizeObserver`，用它更新相机宽高比、投影矩阵和渲染尺寸。 | [五种画幅参数](/E:/code/NoteLab/notelab-c/apps/dashboard/src/three/SphereSurface.ts:33) · [resize](/E:/code/NoteLab/notelab-c/apps/dashboard/src/three/ThreeScene.ts:137) |
| 拖动和滑块分别改哪里 | 拖动时把像素位移累计到 yaw 和 pitch，按限角约束，默认水平 ±26°、垂直 ±18°。拖动中的回传间隔至少 45 毫秒，松手强制同步，双击归中。相机参数改视角，球面参数改几何或模型变换。改半径或曲率时重建几何并释放旧几何。 | [相机控制](/E:/code/NoteLab/notelab-c/apps/dashboard/src/three/CameraController.ts:60) · [球面几何更新](/E:/code/NoteLab/notelab-c/apps/dashboard/src/three/SphereSurface.ts:118) · [默认参数](/E:/code/NoteLab/notelab-c/apps/dashboard/src/store/common.ts:59) |
| 数据和手势如何各自刷新 | `start()` 用 `requestAnimationFrame` 平滑更新相机及球面变换，贴图重绘设 50 毫秒门槛。几何不变时复用网格，设备像素比上限为 1.75。页面隐藏或 WebGL 上下文丢失时跳过绘制。 | [渲染循环](/E:/code/NoteLab/notelab-c/apps/dashboard/src/three/ThreeScene.ts:187) · [渲染器初始化](/E:/code/NoteLab/notelab-c/apps/dashboard/src/three/ThreeScene.ts:55) |
| 切走模板如何收尾 | 销毁时取消动画帧、解绑输入与上下文监听、断开尺寸监听，释放辅助线、几何、材质、纹理和渲染器，再移除 canvas。恢复 WebGL 上下文时重新设置尺寸并标记纹理重绘。 | [上下文回调](/E:/code/NoteLab/notelab-c/apps/dashboard/src/three/ThreeScene.ts:101) · [销毁入口](/E:/code/NoteLab/notelab-c/apps/dashboard/src/three/ThreeScene.ts:214) |

**最值得亲手验证的区别** · 在调试台改变一个速度样本，观察皮肤重绘和纹理上传。再拖动整张画面，观察相机旋转。然后只改半径，观察几何体被替换。这里对应的是纹理内容、相机状态和模型几何三个独立的改动位置。 [绘制读取的数据](/E:/code/NoteLab/notelab-c/apps/dashboard/src/lib/holo-scifi/HoloSciFiMask.tsx:50) · [每帧应用的 3D 状态](/E:/code/NoteLab/notelab-c/apps/dashboard/src/three/ThreeScene.ts:153)

## 四、叠层、回放、出图各走哪条路径

| 功能 | 当前实现 | 对照源码 |
| --- | --- | --- |
| Admin 控制器导入视频 | 是本地视频底图与透明 mask 的两层浏览器预览。Mock 数据仍由控制器定时推送，和视频同时播放或暂停。 | [视频底图](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/controller/App.tsx:609) · [模拟采样](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/controller/App.tsx:435) |
| 本地调试台的时间轴回放 | `dev.html` 用视频帧的 `mediaTime` 或跳转完成的 `currentTime` 查找模拟记录。对有序样本找不晚于目标时刻的最近一条，用 `preview.frame` 一次替换当前样本、轨迹窗口、全程汇总和画面模式。这个消息由桥接层限定在开发构建中。 | [视频回放](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/dev/ReplayPreview.tsx:44) · [样本查找与片段规则](/E:/code/NoteLab/notelab-c/apps/dashboard/src/page/dev/replay.ts:47) · [开发消息门控](/E:/code/NoteLab/notelab-c/apps/dashboard/src/utils/bridge.ts:131) |
| 片头与片尾结算 | 通用 `FrameOverlay` 负责绘制。结算优先使用 `summary`，再从已有历史采样聚合，最后使用演示数据兜底。调试回放在素材超过 6 秒时安排首尾各 3 秒，控制器里也可手动切换画面模式。 | [片头和结算](/E:/code/NoteLab/notelab-c/apps/dashboard/src/widgets/FrameOverlay.tsx:131) · [汇总优先级](/E:/code/NoteLab/notelab-c/apps/dashboard/src/widgets/FrameOverlay.tsx:225) |
| 3D 截图与单帧出图 | 3D 激活时暴露 `window.__THREE_SCENE__`。`captureSnapshot()` 截当前画布。`renderFrame(elapsedSec, overrides)` 跳过阻尼、重绘纹理、同步渲染并返回 PNG DataURL。需要按视频时间出图时，调用方还要先准备目标时刻的样本和配置。这里提供画布帧，视频编码和成片合成属于后续调用环节。 | [注册出图句柄](/E:/code/NoteLab/notelab-c/apps/dashboard/src/three/ThreeScene.ts:129) · [renderFrame 与截图](/E:/code/NoteLab/notelab-c/apps/dashboard/src/three/ThreeScene.ts:167) |

## 五、构建、分包和线上入口

Vite 生产构建只输出 `controller.html` 和 `mask.html`，统一使用相对资源路径。`BUILD_PLATFORM` 注入平台信息，Three、Konva、React 和 Zustand 分 vendor 包。构建后生成 `manifest.json` 和 `packageInfo.json`，校验产物文件的大小、MD5、版本和包名。全量包和增量补丁由独立打包脚本生成。C 端仪表盘目录变更时，发布脚本将静态产物部署到 `/var/www/app-dashboard`。 [Vite 配置](/E:/code/NoteLab/notelab-c/apps/dashboard/vite.config.ts:20) · [生成清单](/E:/code/NoteLab/notelab-c/apps/dashboard/scripts/postbuild-manifest.mjs:53) · [清单检查](/E:/code/NoteLab/notelab-c/apps/dashboard/scripts/verify-manifest.mjs:25) · [补丁打包](/E:/code/NoteLab/notelab-c/apps/dashboard/scripts/build-hotfix.mjs:129) · [发布脚本](/E:/code/NoteLab/notelab-java/ops/sync-deploy.sh:289)

## 一天内的读代码顺序

1. **先把 3D 讲通。** 打开「科幻」，拖一次视角、改一个指标，跟读「三、Three.js 球面是怎样做出来的」。合上代码后能复述 Canvas 怎样变成球面画面。
2. **再看跨端消息和 2D 布局。** 从控制器切一次模板，跟到 `view.config` 与 `MaskApp`。回到「节奏」，拖动一个组件并保存，确认归一化坐标和快照的来回路径。
3. **最后看视频和导出边界。** 在 Admin 测视频底图，再从本地调试台拖动时间轴。读一遍 `renderFrame()`，明确它返回什么、调用方还需要准备什么。

本地调试可以在 `notelab-c` 仓根运行 `npm run dev --workspace @notelab/dashboard`。调参数用 [本地控制器](http://127.0.0.1:5174/controller.html)，手动推样本和拖时间轴用 [本地调试台](http://127.0.0.1:5174/dev.html)。
