---
title: "Three.js 07 · 交付可部署的交互式 3D 查看器"
published: 2026-12-07T09:00:00+08:00
description: "整合加载、取景、动画、部件选择与性能验证，完成静态部署和失败降级。"
tags: ["Three.js","项目实战","部署"]
category: Three.js学习路线
draft: false
---

给设备维护人员交付一个能查看面板、识别部件、播放盖板动作的网页。打开链接能完成任务，加载失败也有下一步可操作的反馈。

**开始前的画面** · 打开第 05 篇完成的首页，确认模型能加载、鼠标和键盘都能选部件。第 06 篇的 `perf.html` 是独立实验页。这里回到 `index.html` 和 `src/main.js`，给正式查看器加暂停、故障说明和构建配置。

## 第 1 步 · 加上暂停和播放按钮

打开 `index.html`，在「重新加载模型」按钮后新增一行。

```html
<button id="toggle-animation" type="button" aria-pressed="false">暂停动画</button>
```

在 `src/main.js` 的 `mount()` 里，找到第 04 篇从 `let previousTime` 开始的动画循环。**整段替换**为下面的代码。按钮复用第 05 篇的 `partEvents`，现有的 `partEvents.abort()` 会在清理时解绑这个监听。

```js
const animationButton = document.querySelector("#toggle-animation")
let playing = true
let previousTime

animationButton.addEventListener("click", () => {
  playing = !playing
  previousTime = undefined
  animationButton.textContent = playing ? "暂停动画" : "播放动画"
  animationButton.setAttribute("aria-pressed", String(!playing))
}, { signal: partEvents.signal })

renderer.setAnimationLoop((time) => {
  const delta = previousTime === undefined
    ? 0
    : Math.min((time - previousTime) / 1000, 0.05)
  previousTime = time
  if (playing) slot.update(delta)
  controls.update()
  renderer.render(scene, camera)
})
```

**预期** · 点「暂停动画」后，盖板停在当前角度，鼠标仍可拖动和缩放。再点「播放动画」，盖板从原位置继续。暂停控制的是动画时间，渲染循环继续为相机交互出图。

## 第 2 步 · 给 WebGL 故障加一份可读的说明

打开 `index.html`，在第 05 篇的部件列表 `</section>` 后、`</main>` 前添加这段静态说明。

```html
<details id="static-guide" hidden open>
  <summary>三维预览不可用时查看部件说明</summary>
  <ul>
    <li>基板固定在设备上，用于承载其他部件。</li>
    <li>检修盖板可打开，方便查看设备内部。</li>
  </ul>
</details>
```

打开 `src/main.js`，在第 1 步新增的 `let previousTime` 下面加入下面的代码。`webglcontextlost` 会先显示说明，恢复时重置帧时间并收起说明。现有的 `partEvents.abort()` 也负责解绑这两个监听。

```js
const staticGuide = document.querySelector("#static-guide")
let contextLost = false

canvas.addEventListener("webglcontextlost", (event) => {
  event.preventDefault()
  contextLost = true
  staticGuide.hidden = false
  status.textContent = "三维预览已暂停，仍可查看部件说明"
}, { signal: partEvents.signal })

canvas.addEventListener("webglcontextrestored", () => {
  contextLost = false
  previousTime = undefined
  staticGuide.hidden = true
  status.textContent = "三维预览已恢复"
}, { signal: partEvents.signal })
```

接着在 `renderer.setAnimationLoop((time) => {` 后第一行加 `if (contextLost) return`。最后在文件末尾找到原来的 `catch (error)`，将它替换为下面这个分支，让初始化失败时也能看到说明。

```js
} catch (error) {
  console.error(error)
  status.textContent = "无法启动三维预览，仍可查看下方部件说明"
  document.querySelector("#static-guide").hidden = false
}
```

**预期** · 正常情况下静态说明隐藏。模拟丢失 WebGL 上下文后，说明出现。Chrome 控制台可以这样验证，等待状态更新后再执行第二行恢复。

```js
var contextTest = document.querySelector("#stage").getContext("webgl2").getExtension("WEBGL_lose_context")
contextTest?.loseContext()
// 等「三维预览已暂停」出现后，再单独执行下一行。
contextTest?.restoreContext()
```

## 第 3 步 · 构建并验证生产页面

项目根目录没有 `vite.config.js` 时，新建并写入下面的代码。已有该文件时，在现有的 `defineConfig({ ... })` 中新增 `base: "./"`，保留原有配置。这会生成相对资源路径，放在站点子目录时，页面仍可找到它的脚本和模型。 [Vite 静态部署指南](https://vite.dev/guide/static-deploy.html)

```js title="vite.config.js"
import { defineConfig } from "vite"

export default defineConfig({
  base: "./",
})
```

在练习项目根目录先构建，再开预览。终端打印的新地址用于检查 `dist/` 里的生产产物。逐一试「重新加载模型」「复位视角」「暂停动画」和部件选择。部署时上传 `dist/` 里的文件。

```bash
npm run build
npm run preview
```

| 场景 | 验收结果 |
|---|---|
| 正常加载与重新取景 | 模型完整显示，复位回到一致视角 |
| 切换模型时网络延迟 | 快速切换时只展示最后一次请求的结果 |
| 模型返回 404 | 显示失败和重试入口，原有预览或静态说明仍可用 |
| 拾取、键盘与触控 | 按钮可通过键盘操作，拖动视角不会误选，选择与详情一致 |
| 小屏与暂停 | 预览比例正确，暂停盖板动画后仍能拖动视角 |
| 上下文丢失与恢复 | 丢失时显示静态说明，恢复后回到三维画面 |
| 构建后按子路径访问 | 主页面和模型地址都返回预期文件，模型解析成功 |

## 小练习 · 把盖板改成半速播放

在 `src/main.js` 里把 `if (playing) slot.update(delta)` 改为 `if (playing) slot.update(delta * 0.5)`。预期同一段盖板动作花费的时间大约变成两倍，鼠标控制相机的速度保持一致。理解这一点后，可以给 `0.5` 起个变量名，再接到页面的速度选择器。

[返回 Three.js 学习路线总览](/blog/posts/threejs-roadmap-00-overview/) · [用面试问答复盘](/blog/posts/interview-guide-23-threejs/)
