---
title: "11 · 节点图与撤销：环检测、类型校验、命令模式"
published: 2026-12-14T14:30:00+08:00
updated: 2027-01-02
description: "把可视化画布从能拖拽升级到可稳定编排：连线时实时 DAG 环检测、端口类型兼容性校验，以及基于 Command 模式的可合并撤销/重做栈。"
tags: ["AI Agent", "编排画布与性能", "学习路线"]
category: "AI Agent前端学习路线"
draft: false
---

> **教材学习卡 · 阶段 4：编排画布与性能（2/3）**
> - **先修要求**：已完成 [10 · 画布地基：三层坐标与命中测试](/blog/posts/agent-frontend-roadmap-10-canvas-coords-and-hittest/)。
> - **预计学时**：约 47 分钟。
> - **本章目标**：① 连线瞬间在前端完成 DAG 环检测与端口类型校验；② 用命令模式与 `BatchCommand` 落地可靠撤销/重做；③ 为图序列化 JSON 加上 `schemaVersion`。
> - **随堂自测**：前往 [Haolo Space 交互阅读器](https://haolo.cloud/learn/languages/agent-frontend) 打卡进度与作答 4 道自测题。

## 一、先看一个会出事的场景

用户把 A 的输出连到 B 的输入，又把 B 的输出连回 A —— 保存成功，运行的时候死循环，服务端 30 秒超时。前端本该在连线时就拦住。

第二个场景是类型不匹配：图片节点的输出去连了「文本」输入口。运行时报 `Cannot read property 'split' of object`，用户完全不知道哪里错了。

第三个场景是撤销。用「每次操作前深拷贝整个图」实现撤销：20 个节点时还行，节点里有大字段（prompt 模板、示例数据）时每次拖拽都拷几 MB，撤销栈 50 步直接吃掉 100MB+。

## 二、原理：它到底怎么运作

第一，**图就是两个集合：节点 + 边。** 边存 `{from: {nodeId, port}, to: {nodeId, port}}`，不存坐标。所有布局信息在节点上，所有语义在边上 —— 混在一起后序列化与校验都会很难。

第二，**环检测用 DFS 三色标记或拓扑排序。** 每次「准备添加边」时先假设已添加，跑一次环检测；有环就拒绝并提示「这条连线会形成循环」。用拓扑排序的好处是顺带能给出执行顺序。

第三，**端口类型校验靠声明。** 每个端口带 `type`（text/image/json/any），连接时校验 `any` 兼容一切、其余必须相等。校验放在「连线前」，而不是运行时。

第四，**撤销用命令模式，不用快照。** 每个操作是一个 `{do, undo}` 对：`addNode` / `removeNode` / `moveNode`（合并连续拖拽）/ `connect` / `disconnect`。命令执行后压栈，撤销时调用 `undo` 并反向应用。这样内存与操作数成正比，与节点内容大小无关。

第五，**序列化要带版本。** `{version: 3, nodes, edges}`，读取时按版本迁移。没有版本号的工作流文件，半年后必然出现「老文件打不开」。

## 三、代码逐行

下面实现 `canConnect(graph, edge)`（类型校验 + 环检测）与一个最小命令栈（含拖拽合并）。

关键行说明：

第一，`canConnect` 先做类型校验（便宜），再做环检测（贵）。顺序反了会让明显非法的连线也跑一遍图遍历。

第二，`createsCycle` 从 `to.nodeId` 出发找 `from.nodeId`：如果已经能走到，说明新边闭合了一个环。**方向不能搞反** —— 新边是 from→to，所以要检查「从 to 能否到达 from」。

第三，`mergeKey` 让连续拖拽合并成一条命令（否则一次拖动产生 200 条历史，撤销一次只退 1px）。

第四，`apply` 与 `undo` 都返回新图（不可变），让 UI 的重渲染与历史记录都基于引用比较。


## 完整示例代码

```ts
// af-11 可运行示例：连线校验（类型 + 环检测）+ 命令栈（拖拽合并）
// 运行方式：tsx af-11.ts

type PortType = 'text' | 'image' | 'json' | 'any'
type Graph = { nodes: { id: string; inputs: Record<string, PortType>; outputs: Record<string, PortType> }[]; edges: Edge[] }
type Edge = { from: string; fromPort: string; to: string; toPort: string }

const nodeOf = (g: Graph, id: string) => g.nodes.find((n) => n.id === id)

/** 新边是否会让图成环：从 to 出发能否回到 from */
function createsCycle(g: Graph, e: Edge): boolean {
  const adj = new Map<string, string[]>()
  for (const x of g.edges) {
    if (!adj.has(x.from)) adj.set(x.from, [])
    adj.get(x.from)!.push(x.to)
  }
  const stack = [e.to]
  const seen = new Set<string>()
  while (stack.length) {
    const cur = stack.pop()!
    if (cur === e.from) return true
    if (seen.has(cur)) continue
    seen.add(cur)
    for (const nx of adj.get(cur) ?? []) stack.push(nx)
  }
  return false
}

/** 先便宜的类型校验，再贵的环检测 */
function canConnect(g: Graph, e: Edge): { ok: true } | { ok: false; reason: string } {
  const from = nodeOf(g, e.from)
  const to = nodeOf(g, e.to)
  if (!from || !to) return { ok: false, reason: '节点不存在' }
  if (e.from === e.to) return { ok: false, reason: '不能连到自身' }

  const outType = from.outputs[e.fromPort]
  const inType = to.inputs[e.toPort]
  if (!outType || !inType) return { ok: false, reason: '端口不存在' }
  if (outType !== 'any' && inType !== 'any' && outType !== inType) {
    return { ok: false, reason: `类型不匹配：${outType} → ${inType}` }
  }
  if (createsCycle(g, e)) return { ok: false, reason: '会形成环' }
  return { ok: true }
}

// ---- 命令栈：连续拖拽合并 ----
type Cmd = { key: string; label: string; apply: (g: Graph) => Graph; revert: (g: Graph) => Graph }

function createHistory(initial: Graph) {
  let graph = initial
  const undoStack: Cmd[] = []
  const redoStack: Cmd[] = []
  return {
    get graph() {
      return graph
    },
    exec(cmd: Cmd) {
      // 同一个 key 的连续操作合并成一条（拖拽）
      const top = undoStack[undoStack.length - 1]
      if (top && top.key === cmd.key) {
        undoStack[undoStack.length - 1] = { ...cmd, revert: top.revert } // 保留最初的 revert
      } else {
        undoStack.push(cmd)
      }
      redoStack.length = 0
      graph = cmd.apply(graph)
    },
    undo() {
      const cmd = undoStack.pop()
      if (!cmd) return
      graph = cmd.revert(graph)
      redoStack.push(cmd)
    },
    get depth() {
      return undoStack.length
    },
  }
}

// ---- 验证 ----
const g: Graph = {
  nodes: [
    { id: 'A', inputs: { in: 'text' }, outputs: { out: 'text' } },
    { id: 'B', inputs: { in: 'text' }, outputs: { out: 'json' } },
    { id: 'C', inputs: { in: 'image' }, outputs: { out: 'image' } },
  ],
  edges: [],
}
console.log(canConnect(g, { from: 'A', fromPort: 'out', to: 'B', toPort: 'in' }))  // ok
console.log(canConnect(g, { from: 'A', fromPort: 'out', to: 'C', toPort: 'in' }))  // 类型不匹配
console.log(canConnect(g, { from: 'A', fromPort: 'out', to: 'A', toPort: 'in' }))  // 不能连自己

const g2: Graph = { ...g, edges: [{ from: 'A', fromPort: 'out', to: 'B', toPort: 'in' }] }
console.log(canConnect(g2, { from: 'B', fromPort: 'out', to: 'A', toPort: 'in' }))  // 会形成环

const h = createHistory(g)
for (let i = 0; i < 50; i++) {
  h.exec({ key: 'move:A', label: '拖动 A', apply: (x) => x, revert: (x) => x })
}
console.log('合并后撤销栈深度', h.depth) // 1
```

### 核心对照：画布编排约束与撤销栈设计选型

| 工程能力 | 朴素做法的隐患 | 生产级方案（推荐） | 复杂度与收益 |
| --- | --- | --- | --- |
| 环检测（DAG 校验） | 保存发到后端执行超时才暴露 | 连线落点前前端即时跑 DFS/拓扑检测 | $O(V+E)$ 毫秒级拦截，零无效运行 |
| 端口类型校验 | 字符串端口随便连对象端口，运行期解析崩 | 端口显式声明 Schema 类型，拖线时即高亮兼容目标 | 拖拽态实时给视觉反馈，消灭低级连线错误 |
| 撤销 / 重做栈 | 每帧 `mousemove` 全量深拷贝整图快照 | **Command 模式**（只记 `execute`/`undo` 增量并合并连续拖拽） | 内存降 95%，支持百步以上稳定 Undo/Redo |

## 四、三个常见误区

### 误区一：在运行时才发现环

现象是「保存成功、运行超时」。连线时刻校验是唯一正确的时机，因为那时用户还能理解为什么被拒。

### 误区二：撤销用 JSON 深拷贝

简单，但内存与性能都会崩。命令模式写的代码多一些，但可以只记录「哪些字段变了」。

### 误区三：把画布坐标存进边

边的两端本来只需要节点与端口 id；存坐标后节点移动就要同步改所有相关边，必然漏。

## 五、边界与代价

命令模式要处理「复合命令」：框选删除 10 个节点应该是一次撤销，而不是 10 次。做法是把它们打包成一个 `BatchCommand`。

环检测在图很大时（上千节点、上千边）每次连线都跑一遍遍历，成本可接受（O(V+E) 毫秒级），但如果是拖拽过程中实时校验就要加缓存或防抖。

反例：只读的执行图（展示一次运行）不需要撤销栈与环检测 —— 它不会变。

## 六、动手任务

第一，实现 `canConnect`，用三个用例验证：类型不匹配被拒、自环被拒、形成 A→B→A 的边被拒。

第二，实现命令栈，要求连续拖拽合并为一条历史，框选删除合并为一条。

第三，给图加 `version` 字段并写一个 `migrate()`，把 v1 的 `links` 字段名迁移到 v2 的 `edges`。

## 七、一句话总结

- 图 = 节点集合 + 边集合；边只存 id 与端口，不存坐标。
- 连线前校验：先类型后环检测；环检测方向从 to 找 from。
- 撤销用命令模式，连续拖拽与批量删除都要合并。
- 序列化必须带版本号，否则老文件必然打不开。
- 复合操作打包成 BatchCommand，一次撤销回到操作前。

---

## 过关验收清单

- [ ] 把下游节点连回上游形成环时，连线前即被前端 DFS/拓扑检测拦下并给出可读提示。
- [ ] 一次批量删除 3 个节点 + 4 条边后按一次 `Ctrl+Z`，所有节点与连线完整原子恢复。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 Haolo Space 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/agent-frontend)
- 🧭 章节导航：[← 上一篇：10 · 画布地基：三层坐标、缩放平移与命中测试](/blog/posts/agent-frontend-roadmap-10-canvas-coords-and-hittest/) ｜ [路线目录](/blog/agent-frontend-roadmap/) ｜ [下一篇：12 · 长列表与渲染调度：把 1000 条消息做顺 →](/blog/posts/agent-frontend-roadmap-12-long-list-and-scheduling/)
