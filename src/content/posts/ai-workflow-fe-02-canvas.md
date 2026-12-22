---
title: '前端 02 · 实现节点拖放、连线与缩放定位'
published: 2026-12-22T21:27:00+08:00
description: '自定义卡片和分支出口，处理缩放后的拖放坐标、删除连线与模板视野。'
tags: [项目实战, AI全栈, React, TypeScript, React Flow]
category: AI工作流实战
draft: false
---

[AI 工作流实战目录](/blog/ai-workflow/) · [在线演练](https://haolo.cloud/ai-workflow/) · [下载完整源码](/blog/ai-workflow/source.tar.gz)

本篇把一张静态图变成编辑器。完成后，用户可以在缩放和平移后拖入节点，从两个不同出口连线，并在删除卡片时清理相关的边。

## 1. 接上受控画布

在 `ui/src/main.tsx` 使用 `useNodesState(toNodes(draft.graph))` 与 `useEdgesState(toEdges(draft.graph))`。两者都返回当前列表、设置函数和处理批量变更的回调。把列表和事件传给 `Canvas.tsx` 的 Editor，配置面板也读写同一份数据。

```tsx
  onNodesChange={locked ? undefined : onNodesChange}
  onEdgesChange={locked ? undefined : onEdgesChange}
  nodesDraggable={!locked}
  nodesConnectable={!locked}
  elementsSelectable={!locked}
  onNodeClick={(_, node) => {
    setFocus(node.id);
    setTab("配置");
    showMobilePanel();
  }}
  onPaneClick={() => setFocus("")}
  onConnect={(connection) => {
    if (!locked) setEdges((all) => addEdge(connection, all));
  }}
/>
```

onConnect 拿到 source、target 和两个端口，交给 addEdge 添加。提交和运行时锁住编辑事件，以免服务器执行旧图、界面却继续展示新图。点击卡片只记录焦点 id，点击空白则清除。

画布还需要导入 `@xyflow/react/dist/style.css` 并为父容器分配实际高度。如果能看见侧栏却没有网格，先检查 .surface 的尺寸，再排查节点数据。

## 2. 自定义节点卡片

`Canvas.tsx` 在模块作用域注册 `const nodeTypes = { block: Card }`，避免每次渲染都创建一组新组件。卡片顶部除了开始节点都渲染 target。底部根据节点类别分三种情况。

```tsx
{branch ? (
  <>
    <Handle
      type="source"
      id="yes"
      position={Position.Bottom}
      style={{ left: "25%" }}
    />
    <Handle
      type="source"
      id="no"
      position={Position.Bottom}
      style={{ left: "75%" }}
    />
  </>
) : (
  data.kind !== "end" && (
    <Handle type="source" id="out" position={Position.Bottom} />
  )
)}
```

条件节点左出口位于 25%，标识为 yes，右出口位于 75%，标识为 no。结束节点没有 source，普通节点使用 out。端口 id 与上一节序列化函数对应。文案可以翻译，id 应保持稳定。

## 3. 拖放位置为什么会偏移

拖动开始时把 kind 写入 DataTransfer，类型名为 `application/flowdesk`。画布的 onDragOver 调用 preventDefault 允许放置。onDrop 取出 kind 后先在 palette 中验证，再把 clientX 和 clientY 交给 add。

```tsx
function add(kind: Kind, clientX?: number, clientY?: number) {
  if (!instance.current || !surface.current || !(kind in palette)) return;
  const box = surface.current.getBoundingClientRect();
  const point = instance.current.screenToFlowPosition({
    x: clientX ?? box.left + box.width * 0.74,
    y: clientY ?? box.top + box.height * 0.44,
  });
  let y = point.y - 35;
  const x = point.x - 115;
  if (clientX === undefined) {
    while (
      flow.nodes?.some(
        (n) =>
          Math.abs(n.position.x - x) < 235 && Math.abs(n.position.y - y) < 96,
      )
    )
      y += 110;
  }
  insert(kind, x, y);
}
```

关键是用 `screenToFlowPosition` 转换视口坐标，参考 [React Flow 拖放示例](https://reactflow.dev/examples/interaction/drag-and-drop)。这里传入浏览器事件原始坐标。若先减去画布左边距，就会重复扣掉侧栏宽度。随后减掉 115 和 35，让指针对准卡片中部。

点击节点库时没有鼠标放置坐标，因此取视口内的默认位置。若已有卡片离得太近，继续向下寻找空位。触屏设备也可以用这一条路径新增节点。

## 4. 增删节点后保持图一致

```tsx
function insert(kind: Kind, x: number, y: number) {
  if (locked) return;
  if (nodes.length >= 30) {
    setError("最多 30 个节点");
    return;
  }
  if (kind === "start" && nodes.some((n) => n.data.kind === "start")) {
    setError("画布上已有开始节点");
    return;
  }
  const id = "n_" + crypto.randomUUID().slice(0, 8);
  const node: FlowNode = {
    id,
    position: { x, y },
    type: "block",
    data: { kind, label: palette[kind].title, text: palette[kind].text },
  };
  setNodes((all) => [...all, node]);
  setFocus(id);
  setTab("配置");
  setError("");
  setEpoch((value) => value + 1);
}
```

生成的 n_ 前缀保证标识以小写字母开头。插入后设置焦点、切到配置页并递增 epoch，Editor 在下一帧调用 fitView。只在模板切换和新增等时机重新适配视野，避免用户平移或编辑时画布反复回到中心。

删除节点时同时删除它的入边和出边。

```tsx
function remove() {
  setNodes((all) => all.filter((n) => n.id !== focus));
  setEdges((all) =>
    all.filter((e) => e.source !== focus && e.target !== focus),
  );
  setFocus("");
}
```

## 5. 手工验收

1. 点击「新建空白流程」，添加条件分支、两个结束节点。把开始接到条件，左右出口分别连到一个结束节点。默认条件是“紧急”。
2. 缩小画布、平移后再拖一个文本节点。确认卡片出现在指针附近。把多余卡片删除。
3. 选中右侧结束节点，在配置区断开输入连接。保存应失败。重新连到右出口再保存，打开历史恢复版本，确认两个端口依然分开。

如果双分支视觉上正常但两个结束节点都收到相同结果，请检查它们是否误连到同一出口。下一篇会配置不同的输出文本，让路径区别直接显示在结果中。

---

[前端 01 · 用 React 和 TypeScript 建立画布模型](/blog/posts/ai-workflow-fe-01-model/) · [前端 03 · 配置提示词、变量和本地草稿](/blog/posts/ai-workflow-fe-03-config/)
