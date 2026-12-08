---
title: "Three.js 学习路线总览：从第一帧到交互式 3D 查看器"
published: 2026-12-07T09:00:00+08:00
description: "七个阶段完成本地 3D 查看器，覆盖场景搭建、变换、材质、模型动画、拾取、性能和交付。"
tags: ["Three.js","WebGL","学习路线"]
category: Three.js学习路线
draft: false
---

这条路线面向已经会写 JavaScript 和 DOM 事件的前端开发者。项目是一台设备面板的 3D 查看器。完成后，用户能旋转视角、切换模型、选择一个部件、播放装配动画。页面还应能解释加载失败，并在普通设备上提供可用的预览。

## 先把参考工程跑起来

[下载跟做工程](/blog/threejs-roadmap/lab.tar.gz)，解压后进入 `threejs-roadmap-lab`。使用 Node.js 24 执行下列命令，再打开终端显示的地址。Windows PowerShell 中可以使用 `npm.cmd`。

```bash
npm ci
npm run dev
```

将页面中的章节切到 01。先看立方体转动，再把窗口拉窄。这个目录保留作对照。开始动手时，按 [第 01 篇](/blog/posts/threejs-roadmap-01-first-scene/) 创建自己的目录，后续各篇都在你的同一个项目里继续改。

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

先验证本章开头的结果，再读机制与扩展练习。若画面不一致，把参考工程切到同编号，只对照当前这一步改动的文件。黑屏先回到 01 检查画布和相机，材质偏暗看 03，加载和交互问题从 04、05 的验收项开始定位。

每章通过后保留一个 Git 提交或可运行副本。做性能对照时记录设备、视口、输入和结果。参考工程附锁文件及 glTF 样本，读者也可以直接从任意阶段开始复习。

完成 04 后，可以先做面试专题的坐标、色彩和资源题。完成 07 后，拿自己记录的指标回答性能和系统设计问题。 [Three.js 面试八股文](/blog/posts/interview-guide-23-threejs/) · [Three.js 官方手册](https://threejs.org/manual/)
