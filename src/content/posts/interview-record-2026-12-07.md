---
title: '2026-12-07 面试记录 · 平板监控、Three.js 与 WebRTC'
published: 2026-12-07
description: '用 12 道问答复盘平板实时监控、Three.js 模型查看器、WebRTC 视频和数据同步。'
tags: [面试, 性能优化, WebRTC, Three.js, 平板适配]
category: 面试记录
draft: false
---

这次模拟面试以足式机器人平板监控页为背景，从点击卡顿、高频数据显示和 3D 模型加载切入。结合岗位要求增加了模型旋转、触控适配、实时视频故障和迁移验收等练习。

## 平板同屏运行视频和 3D 时，如何定位点击卡顿

**面试题** · 一个实时监控页面同屏展示 WebRTC 视频、Three.js 姿态和传感器数据。桌面端流畅，平板端同时打开视频和 3D 后，按钮点击明显迟滞。怎样找出瓶颈？

**我的答法** · 在操作节点打事件埋点，观察回调是否及时触发，再尝试判断是渲染还是传感器数据更新引起的。

**点评** · 在操作入口打点可以确认回调何时开始。还需要测量回调耗时和界面何时完成绘制，并把这三段延迟与同时运行的工作对齐。即使回调及时开始，点击效果也可能在布局、绘制或合成阶段延迟显示。 [Chrome DevTools：交互轨道](https://developer.chrome.com/docs/devtools/performance/reference#view-interactions)

**参考答法** · 我会先在出现问题的平板上，用固定的视频流、3D 模型和传感器频率复现。通过远程 Performance 录制查看点击的输入延迟、事件处理耗时和呈现延迟，再对照主线程长任务、React 更新和浏览器的 Layout、Paint 记录。 [Chrome DevTools：交互轨道](https://developer.chrome.com/docs/devtools/performance/reference#view-interactions)

保留全量场景作为基线，每次只改一项并重复同一个点击操作。先停掉测试视频流观察交互和掉帧变化，用 WebRTC `getStats()` 中的掉帧及解码指标辅助判断。再单独暂停 3D 绘制循环，对照帧耗时和 `renderer.info`。最后保留传感器接收，暂停数据提交给 React，观察组件更新频率和点击延迟是否下降。单项变化较小时，再对比视频与 3D 同开和分别开启的结果，判断是否有组合负载。 [WebRTC 接收统计](https://www.w3.org/TR/webrtc-stats/#inboundrtpstats-dict) · [Three.js WebGLRenderer.info](https://threejs.org/docs/pages/WebGLRenderer.html#info)

## Three.js 和 React 面板怎样消费同一份高频姿态数据

**面试题** · 平板每秒收到 100 条姿态数据。Three.js 需要跟随最新姿态，React 数值面板约每秒更新 10 次即可。怎样设计数据更新流程？

**我的答法** · 把 React 数值更新节流到 100 毫秒一次，让每秒 100 条消息只触发约 10 次面板更新。

**点评** · 这个频率满足数值面板的要求。每次触发时读取当下最新的一条数据。还要说明 Three.js 如何读取这个最新值并按自己的帧率绘制。

**参考答法** · 收到消息时，先把最新姿态存进 `useRef`。更新 ref 本身不会触发 React 重渲染。Three.js 在 `renderer.setAnimationLoop()` 中读取最新姿态，更新模型的旋转和位置，再渲染场景。React 数值面板单独按 100 毫秒采样，读取同一个 ref 的最新值，然后更新面板自己的 state。这样接收、3D 绘制和数值更新各用自己的节奏，面板每次显示的是采样时的最新值。 [React：useRef](https://react.dev/reference/react/useRef) · [Three.js：setAnimationLoop](https://threejs.org/docs/pages/WebGLRenderer.html#setAnimationLoop)

## GLB 是什么，加载成功后看不到模型怎么排查

**面试题** · `GLTFLoader` 成功加载了 `.glb` 文件，Canvas 能显示背景，画面上却看不到模型。怎样定位？

**作答情况** · 对 GLB 和 Three.js 的模型加载流程还不熟悉。

**基础概念** · `.glb` 是 glTF 的二进制文件扩展名，可以把场景描述、模型几何和贴图数据放在同一个文件里。Three.js 的 `GLTFLoader` 加载成功后，结果里的 `gltf.scene` 是可以添加到场景的模型对象树。 [Khronos：GLB 格式](https://github.com/KhronosGroup/glTF/blob/main/specification/2.0/Specification.adoc#L3324) · [Three.js：GLTFLoader](https://threejs.org/docs/pages/GLTFLoader.html)

**参考答法** · 我先确认加载完成后调用了 `scene.add(gltf.scene)`，并且后续执行了 `renderer.render(scene, camera)`。如果画面仍然只有背景，我会检查模型的位置、尺寸和可见性，再确认相机朝向模型、模型在相机的可见距离内。然后可以放一个位置和尺寸已知的立方体，验证同一套相机和渲染设置。如果立方体能显示，再进一步检查模型节点和材质是否需要照明。 [Three.js：创建场景](https://threejs.org/manual/pages/creating-a-scene.html) · [Three.js：相机可见范围](https://threejs.org/manual/pages/cameras.html)

## 如何让模型在固定视角下原地转身

**面试题（补充练习）** · 机器人模型已经显示，观察角度保持固定。现在要让画面里的机器人原地转身，应该改哪里？

**参考答法** · 我会改模型根节点的旋转。假设模型已经对齐到 Y 轴朝上，可以用 `model.rotation.y` 设置朝向，单位是弧度。模型绕自身原点转动。如果导出的原点偏离机器人中心，可以加一个父 `Group`，把模型相对父节点调整到合适的位置，再旋转父节点。 [Three.js：Object3D](https://threejs.org/docs/pages/Object3D.html) · [Three.js：场景树](https://threejs.org/manual/pages/scenegraph.html)

## 平板横竖屏切换后，怎样让 3D 画面保持比例

**面试题（补充练习）** · 平板从横屏切到竖屏，Canvas 随布局变窄，机器人模型却被拉长。怎样修复？

**参考答法** · 我会用 CSS 决定 Canvas 的显示尺寸，再观察其容器的实际宽高。容器变动时，调用 `renderer.setSize(width, height, false)` 更新绘图缓冲区，把透视相机的 `aspect` 改为 `width / height`，然后调用 `camera.updateProjectionMatrix()`。分屏、侧栏展开也走同一条尺寸更新逻辑。高像素密度平板上，可以根据真机帧耗时给渲染分辨率设上限。 [Three.js：响应式尺寸](https://threejs.org/manual/pages/responsive.html) · [Resize Observer 规范](https://www.w3.org/TR/resize-observer/)

## 多次进出 3D 页面后变卡，怎样排查资源泄漏

**面试题（补充练习）** · 首次打开 3D 页面很流畅，反复退出再进入后越来越卡。你会检查哪些资源？

**参考答法** · 我会做固定次数的进入、退出对比，检查是否有重复运行的动画循环、监听器和未释放的模型资源。组件卸载时停止渲染循环，解除事件和尺寸监听，释放这一页独占的几何体、材质、纹理等资源。页面独占渲染器时也调用 `renderer.dispose()`。纹理可能被多个材质共享，等最后一个使用者退出再释放。验证时观察反复切换后资源数量是否趋于稳定。 [Three.js：释放资源](https://threejs.org/manual/pages/how-to-dispose-of-objects.html)

## 平板上拖动画布时，怎样避免页面误滚动

**面试题（补充练习）** · 平板用户想拖动模型改变观察角度，页面却跟着滚动，拖动中途还会丢失。怎样设计这块交互？

**参考答法** · 我会把 3D 操作限定在画布区域，用 Pointer Events 处理鼠标、手指和触控笔。根据画布需要的手势设置局部 `touch-action`。例如，画布自行处理平移和缩放时，可以给画布设置 `touch-action: none`，其他区域保留页面的原生滚动和缩放。拖动开始后可以用 `setPointerCapture()` 接收移出画布的后续事件，在 `pointerup` 或 `pointercancel` 时清理拖动状态。我会用目标平板验证横竖屏与分屏下的行为。 [W3C：Pointer Events](https://www.w3.org/TR/pointerevents3/)

## WebRTC 从点击查看到显示视频经历哪些步骤

**面试题（补充练习）** · 操作员在平板上打开设备的实时视频，前端需要完成哪些步骤？

**参考答法** · 我会创建 `RTCPeerConnection`，按项目的信令约定交换 SDP offer、answer 和 ICE 候选地址。ICE 寻找可用的网络路径，必要时通过 TURN 中继。浏览器收到远端视频轨道后，把对应的 `MediaStream` 绑定到 `video.srcObject` 并开始播放。界面上分别展示连接中、已出画面和连接失败，因为建连成功到视频首帧之间还有一段等待。 [W3C：WebRTC 规范](https://www.w3.org/TR/webrtc/)

## 怎样判断 WebRTC 延迟积累在哪一段

**面试题（补充练习）** · 平板上的 WebRTC 视频能播放，但画面延迟从几百毫秒涨到几秒，按钮和 3D 视图都流畅。怎样用 `getStats()` 排查？

**参考答法** · 我会在同一接收流上定期取样，比较相邻采样点之间的变化。网络侧看丢包、`jitter` 和当前 ICE 候选对的 RTT 是否上升。缓冲侧用 `ΔjitterBufferDelay / ΔjitterBufferEmittedCount` 算窗口内平均缓冲时间。解码侧用 `ΔtotalDecodeTime / ΔframesDecoded` 算平均单帧解码时间，并配合掉帧变化。分母为零的窗口跳过计算。要量化端到端延迟，可以让发送端摄像头拍摄计时器，再用一张照片对比计时器本身和接收画面中的时间。 [W3C：WebRTC 接收统计](https://www.w3.org/TR/webrtc-stats/#inboundrtpstats-dict) · [W3C：ICE 候选对统计](https://www.w3.org/TR/webrtc-stats/#candidatepair-dict)

## WebRTC 显示已连接，平板却一直黑屏怎么办

**面试题（补充练习）** · 连接状态变成 `connected`，平板上的视频仍然黑屏。你会按什么顺序排查？

**参考答法** · 我会先确认 `ontrack` 是否收到了视频轨道，再看接收字节和 `framesDecoded` 是否增长。确认有解码帧后，检查 `video.srcObject` 是否绑定到了正确的流，以及 `video.play()` 的 Promise 是否被拒绝。如果遇到自动播放限制，提供用户可以直接点击的播放入口。需要在平板页面内播放时，配置 `playsinline`，并在目标浏览器上验证。 [W3C：WebRTC 规范](https://www.w3.org/TR/webrtc/) · [HTML 标准：媒体播放](https://html.spec.whatwg.org/multipage/media.html#dom-media-play) · [WebKit：视频播放策略](https://webkit.org/blog/6784/new-video-policies-for-ios/)

## 平板断线重连后，怎样避免显示过期的传感器值

**面试题（补充练习）** · 监控页的 WebSocket 断开又连上，页面一度把缓存的旧值显示成了实时状态。怎样设计重连流程？

**参考答法** · 我会让面板保留最后一次读数和数据时间，并在断线时明确显示「数据已过期」。重连采用退避，连接恢复后重新订阅并获取带版本号的完整快照。若请求快照期间也会收到增量，可以先暂存它们，再按序应用快照版本之后的消息。遇到缺口就重新请求快照。拿到有效新数据后，面板才恢复「实时」状态。 [WHATWG：WebSocket 连接与事件](https://websockets.spec.whatwg.org/#the-websocket-interface)

## 如何验证桌面监控页已经适合平板使用

**面试题（补充练习）** · 桌面监控页完成了平板改造。你会怎么组织测试和验收？

**参考答法** · 我会先和设备、后端及产品同事确认支持的平板和浏览器、关键操作路径，以及可接受的性能目标。用同一段视频和传感器数据，在目标真机上测页面交互延迟、视频首帧时间、卡顿和 3D 帧耗时。覆盖横竖屏、分屏、切后台再回来、弱网重连以及长时间视频和 3D 同屏。用可复现的数据驱动组件和联调，自动化测试覆盖数据状态切换，真机测试覆盖手势和播放行为。小范围发布后按设备和版本观察指标，再决定是否扩大范围。 [Chrome DevTools：交互性能录制](https://developer.chrome.com/docs/devtools/performance/reference#view-interactions)
