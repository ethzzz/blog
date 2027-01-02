---
title: "12 · 长列表与渲染调度：把 1000 条消息做顺"
published: 2026-12-14T15:00:00+08:00
updated: 2027-01-02
description: "解决千条历史消息与高频流式并存的性能瓶颈：动态高度虚拟列表、按优先级拆分渲染调度（rAF/startTransition），以及可量化的流式 E2E 性能预算。"
tags: ["AI Agent", "编排画布与性能", "学习路线"]
category: "AI Agent前端学习路线"
draft: false
---

> **教材学习卡 · 阶段 4：编排画布与性能（3/3）**
> - **先修要求**：已完成 [11 · 节点图与撤销](/blog/posts/agent-frontend-roadmap-11-node-graph-and-undo/)。
> - **预计学时**：约 48 分钟。
> - **本章目标**：① 用 Profiler 量化定位千条消息会话白屏与卡顿；② 合理运用分段渲染、折叠历史、虚拟列表与调度优先级守住帧率预算。
> - **随堂自测**：前往 [Haolo Space 交互阅读器](https://haolo.cloud/learn/languages/agent-frontend) 打卡进度与作答 4 道自测题。

## 一、先看一个会出事的场景

对话到 1000 条时，打开会话要 6 秒白屏 —— 因为一次性渲染了 1000 条消息，每条都带 Markdown 解析与代码高亮。

上了虚拟化之后出现新问题：**跳**。滚动时列表高度不断变化（消息高度不等、图片加载后变高、流式消息在增长），滚动条乱跳，用户根本定位不到自己读到哪。

第三个场景是「输入框打字掉帧」。流式回复还在跑，用户同时在输入框里打字，每次按键都卡 200ms —— 因为输入触发整棵列表重渲染，而高优先级（输入）与低优先级（列表更新）没有被区分。

## 二、原理：它到底怎么运作

第一，**虚拟化要解决的是「只渲染可见区」**，但难点全在「高度不定」。三种做法：预估值 + 测量回填（react-virtuoso 一类）、固定行高（对话产品常做「摘要 + 展开」强制等行高）、分段渲染（先渲染最近 50 条，往上滚再加载）。对话场景推荐第三种 + 第一种，因为「最近的内容」才是热数据。

第二，**滚动锚定（scroll anchoring）**：当在底部时，内容增长要让视图保持在底部；当用户上翻时，内容增长不能移动当前阅读位置。做法是记录「锚点元素 + 相对偏移」，在高度变化后回填 `scrollTop`。

第三，**渲染要分优先级。** React 的 `useDeferredValue` / `useTransition` 能把「不紧急的更新」降级：输入框的值是紧急的，列表的重新渲染可以延后。这不是玄学 —— 它把长任务切成小片，让输入先响应。

第四，**开销要能定位。** 先用 React DevTools Profiler 找出「哪些组件在重渲染、花了多久」，再优化。没有测量的优化 90% 是错的 —— 你以为在优化 Markdown，实际瓶颈是某个每次新建的 context。

第五，**要做性能预算。** 比如：首屏可交互 < 1.5s、流式期间帧时间 < 16ms（p95）、单条消息重渲染 < 2ms。把预算写成 E2E 断言（Playwright 里量 `performance.now()`），否则优化会随迭代慢慢退化。

## 三、代码逐行

下面实现一个「窗口化 + 高度缓存 + 锚点保持」的最小列表模型（不含 DOM），并演示「在底部时保持贴底、上翻时保持阅读位置」。

关键行说明：

第一，`heights` 用 Map 缓存「已测量的真实高度」，未测量的用 `estimate` 兜底。这解决「不等高」：只有渲染过的项才有真值。

第二，`offsets` 每次由 heights 前缀和算出（或用 Fenwick 树做增量）。示例用简单前缀和，1000 项完全够。

第三，`visibleRange(scrollTop, viewportH)` 二分查找起点，再顺序累计到超出视口。二分是必要的：线性扫描在快速滚动时会拖慢。

第四，`keepAnchor(prev, next)` 在「用户不在底部」时，把「锚点项 + 偏移」映射回新的 scrollTop，避免跳动。


## 完整示例代码

```ts
// af-12 可运行示例：窗口化列表（高度缓存 + 二分定位 + 锚点保持）
// 运行方式：tsx af-12.ts

type Range = { start: number; end: number }

function createLayout(count: number, estimate: number) {
  const heights = new Map<number, number>()
  const heightOf = (i: number) => heights.get(i) ?? estimate

  /** 前缀和偏移（示例用简单累计，几十万项时要换 Fenwick 树做增量） */
  function offsets(): number[] {
    const out = new Array<number>(count + 1)
    out[0] = 0
    for (let i = 0; i < count; i++) out[i + 1] = out[i] + heightOf(i)
    return out
  }

  /** 二分找起点，再顺序累计到超出视口 */
  function visibleRange(scrollTop: number, viewportH: number): Range {
    const off = offsets()
    let lo = 0
    let hi = count - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (off[mid] <= scrollTop) lo = mid
      else hi = mid - 1
    }
    let end = lo
    while (end < count && off[end + 1] - scrollTop <= viewportH) end++
    return { start: lo, end: Math.min(count, end) }
  }

  return {
    heightOf,
    offsets,
    visibleRange,
    measure(i: number, h: number) {
      heights.set(i, h)
    },
    totalHeight() {
      return offsets()[count]
    },
  }
}

// 1) 基本可见区
const L = createLayout(1000, 80)
console.log(L.visibleRange(0, 800))       // { start: 0, end: 10 }
console.log('总高', L.totalHeight())      // 80000

// 2) 测量回填：前 20 项实际 120
for (let i = 0; i < 20; i++) L.measure(i, 120)
console.log(L.visibleRange(0, 800))       // { start: 0, end: 6 } —— 每项更高，可见条数变少
console.log('新总高', L.totalHeight())    // 20*120 + 980*80 = 80800

// 3) 锚点保持：用户不在底部时，上方插入一条 +100 高度的消息，scrollTop 要 +100
function keepAnchor(scrollTop: number, insertedHeight: number, atTop: boolean): number {
  return atTop ? scrollTop + insertedHeight : scrollTop
}
console.log('上翻时保持阅读位置', keepAnchor(300, 100, true))   // 400
console.log('在底部时贴底', keepAnchor(300, 100, false))        // 300（由贴底逻辑另行处理）
```

### 核心对照：长对话工作台渲染与调度性能预算

| 优化环节 | 目标阈值 | 核心手段 | 验收工具 |
| --- | --- | --- | --- |
| 千条历史首屏挂载 | `< 300ms` 交互就绪 | 视口虚拟列表 + 动态高度测量缓存（仅挂可见区 ~15 条） | Chrome Performance / `performance.mark` |
| 流式输出主线程帧率 | `>= 55fps`（单帧 `< 16.7ms`） | `rAF` 帧合批 + 单节点细粒度订阅 + 稳定前缀缓存 | React DevTools Profiler + Long Task API |
| 非关键面板更新 | 不阻塞输入与打字机流 | 搜索过滤、侧栏列表与统计看板包入 `startTransition` | INP（Interaction to Next Paint）`< 100ms` |

## 四、三个常见误区

### 误区一：虚拟化后仍把全部数据传给子组件

`items={allMessages}` 传给虚拟列表容器，容器每次仍要遍历全部数据算偏移 —— 数据量一大照样卡。偏移要用缓存结构，不要每次 `reduce`。

### 误区二：用 `useMemo` 缓存 Markdown 但依赖整条消息对象

消息对象每帧都换新（流式），memo 必然失效。要依赖 `part.text` 这样的最小字段，或者按「稳定前缀」缓存解析结果。

### 误区三：忽略图片/代码块的异步增高

图片 `onLoad` 之后高度变了，如果没回填，滚动位置就会漂。必须监听尺寸变化（`ResizeObserver`）并更新 heights。

## 五、边界与代价

虚拟化的代价是「搜索 / 打印 / 全选」变麻烦：只渲染可见区时这些功能要额外实现（要么临时全量渲染，要么在数据层做）。

窗口化 + 动态高度 + 流式增长三者叠加是这类产品最难的性能题，建议先做「分段渲染（最近 N 条）+ 折叠历史」，把 1000 条变成 50 条，再考虑虚拟化 —— 往往这时已经不需要虚拟化了。

反例：消息数常年 < 100 的助手，虚拟化是纯负担（可访问性、Ctrl+F、复制都会退化）。

## 六、动手任务

第一，实现 `visibleRange`，用 1000 项、估算高度 80、视口 800 验证：可见区项数应在 12~16 之间。

第二，实现「测量回填」：模拟前 20 项真实高度为 120，验证偏移表更新后可见区计算正确。

第三，实现锚点保持：模拟用户在第 300px 处、上方插入一条高度 +100 的消息，验证 scrollTop 同步 +100（阅读位置不变）。

## 七、一句话总结

- 虚拟化的核心是「可见区 + 高度缓存 + 偏移索引」，难点在不等高。
- 锚点保持：在底部就贴底，上翻就锁住阅读位置。
- 输入与列表要分优先级，用 `useDeferredValue` / `useTransition`。
- 先测量再优化：Profiler → 定位 → 改一处 → 复测。
- 先做分段渲染与折叠历史，往往比上虚拟化更划算。

---

## 过关验收清单

- [ ] 载入 1,000 条含代码块与工具卡的历史会话，首屏渲染时间压进性能预算且快速滚动不出现白屏跳动。
- [ ] 在长会话末尾持续流式输出时，输入框打字与滚动交互仍保持顺滑不丢帧。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 Haolo Space 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/agent-frontend)
- 🧭 章节导航：[← 上一篇：11 · 节点图与撤销：环检测、类型校验、命令模式](/blog/posts/agent-frontend-roadmap-11-node-graph-and-undo/) ｜ [路线目录](/blog/agent-frontend-roadmap/) ｜ [下一篇：13 · 前端工作台总装、现代协议生态与向全栈跃迁 →](/blog/posts/agent-frontend-roadmap-13-workbench-capstone-and-protocols/)
