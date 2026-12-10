---
title: "Three.js 学习路线总览：从第一帧到交互式 3D 查看器"
published: 2026-12-07T09:00:00+08:00
description: "七个阶段完成本地 3D 查看器，覆盖场景搭建、变换、材质、模型动画、拾取、性能和交付。"
tags: ["Three.js","WebGL","学习路线"]
category: Three.js学习路线
draft: false
---

这条路线从零开始学 Three.js。会写基本的 JavaScript、能在终端运行命令，就可以跟着做。七篇都围绕同一个项目，最后会得到一个可旋转视角、选择部件、播放盖板动画的设备面板查看器。

## 先把参考工程跑起来

[下载跟做工程](/blog/threejs-roadmap/lab.tar.gz)，解压后进入 `threejs-roadmap-lab`。使用 Node.js 24 执行下列命令，再打开终端显示的地址。Windows PowerShell 中可以使用 `npm.cmd`。

```bash
npm ci
npm run dev
```

页面切到 01 时，可以看到一个会转动的立方体。下载目录是带章节切换的参考工程。开始动手时，另开终端，按第 01 篇创建自己的 `inspection-viewer`。第 02 至 07 篇都接着改这个目录。两个 Vite 服务同时运行时，以各自终端显示的网址为准。 [第 01 篇 · 画出第一帧](/blog/posts/threejs-roadmap-01-first-scene/)

每一步都按「找到文件和代码 → 添加或替换 → 保存看结果」走。文章里的「替换」表示删掉旧片段，贴入新片段。「新增」表示保留原有代码，再把示例放到指定位置。每次只做一步。Vite 服务开着时，保存文件后在同一个页面检查画面。

## 从哪一篇开始

| 阶段 | 要做什么 | 留下什么 |
|---|---|---|
| [01 · 画出第一帧](/blog/posts/threejs-roadmap-01-first-scene/) | 搭建场景、相机、渲染器和销毁入口 | 一个随容器大小变化的立方体 |
| [02 · 坐标、变换和相机](/blog/posts/threejs-roadmap-02-transforms-camera/) | 用局部坐标组合部件，加入相机控制和自动取景 | 两个尺寸不同的组件都能完整显示 |
| [03 · 材质、灯光和色彩](/blog/posts/threejs-roadmap-03-materials-light/) | 对照无光照材质与 PBR 材质，处理颜色贴图与阴影 | 一份固定相机的对照记录 |
| [04 · glTF 模型与动画](/blog/posts/threejs-roadmap-04-gltf-animation/) | 加载模型、切换资源、控制 AnimationMixer | 两块可独立选择的部件及一段动画 |
| [05 · 射线拾取与交互](/blog/posts/threejs-roadmap-05-picking-ui/) | 把屏幕上的点击关联到业务部件 | 画布和键盘可操作的部件列表 |
| [06 · 性能与资源生命周期](/blog/posts/threejs-roadmap-06-performance/) | 对照绘制次数与帧时间，检查重复挂载 | 一张基准对比表和释放记录 |
| [07 · 交付 3D 查看器](/blog/posts/threejs-roadmap-07-viewer-project/) | 整合阶段成果，验证静态发布与降级 | 可访问的静态站点和验收清单 |

## 卡住时怎样继续

先看浏览器控制台的第一条报错，再找它指向的文件和行号。若页面能打开但画面不一致，检查教程中每一步的「预期」，从第一次出现差异的地方开始对照。做到第 03 篇时，标准材质换上后立方体暂时变暗是正常现象，加灯后再检查颜色。

每章通过后保留一个 Git 提交或可运行副本。做性能对照时记录设备、视口、输入和结果。参考工程附锁文件及 glTF 样本，读者也可以直接从任意阶段开始复习。

完成 04 后，可以先做面试专题的坐标、色彩和资源题。完成 07 后，拿自己记录的指标回答性能和系统设计问题。 [Three.js 面试八股文](/blog/posts/interview-guide-23-threejs/) · [Three.js 官方手册](https://threejs.org/manual/)
