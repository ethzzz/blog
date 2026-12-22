---
title: '前端 01 · 用 React 和 TypeScript 建立画布模型'
published: 2026-12-22T21:26:00+08:00
description: '启动 Vite 联调环境，在业务图和 React Flow 之间转换数据，写一个往返校验。'
tags: [项目实战, AI全栈, React, TypeScript, React Flow]
category: AI工作流实战
draft: false
---

[AI 工作流实战目录](/blog/ai-workflow/) · [在线演练](https://haolo.cloud/ai-workflow/) · [下载完整源码](/blog/ai-workflow/source.tar.gz)

前端最容易遇到的问题发生在第一次保存之后。画布能拖能连，刷新却丢了分支出口，点选卡片还会让已保存版本看起来像被修改过。要解决这些问题，先定义一个只包含业务字段的图，再把 React Flow 当作图的编辑器。

## 1. 用现成后端启动开发环境

下载并解压源码，进入 ai-workflow 目录。用 Docker 启动完整实例，然后单独运行带热更新的前端。本文采用 Node.js 24。

```bash
docker compose up -d --build --wait
cd ui
npm ci
```

打开 `ui/vite.config.ts`。独立 Java 服务用默认 8080，使用上面的 Docker 实例时改成 8796。

```ts
import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  css: { postcss: { plugins: [] } },
  server: {
    proxy: { "/api": { target: "http://127.0.0.1:8796", ws: true } },
  },
});
```

执行 `npm run dev` 并打开终端给出的地址。在浏览器网络面板确认 `api/health` 返回 ok。ws 选项让开发代理也能转发进度连接。Vite 开发地址和容器地址的端口不同，两边的 localStorage 各自独立，首次打开开发地址看不到原浏览器工作区的记录。

## 2. 从节点库推导类型

打开 `ui/src/types.ts`。palette 的每个键都有展示标题、默认文本、颜色、图标和作用说明。以 keyof 得到七种可用节点类型，免去手工维护第二份清单。

```ts
export type Kind = keyof typeof palette;
export type Block = {
  id: string;
  label: string;
  kind: Kind;
  text: string;
  x: number;
  y: number;
};
export type Graph = {
  name: string;
  nodes: Block[];
  edges: { source: string; target: string; port: string }[];
};
export type FlowNode = Node<
  { label: string; kind: Kind; text: string; state?: string },
  "block"
>;
```

Graph 中的节点是扁平对象。FlowNode 将位置收进 position，业务字段放到 data，另外允许保存临时状态。所有卡片使用同一个 React Flow 类型 block，业务类别由 data.kind 决定。这样新增视觉状态时无需修改接口。

## 3. 在接口边界转换两次

```ts
export function toNodes(graph: Graph): FlowNode[] {
  return graph.nodes.map(({ id, x, y, ...data }) => ({
    id,
    position: { x, y },
    type: "block",
    data,
  }));
}
export function toEdges(graph: Graph): Edge[] {
  return graph.edges.map(({ source, target, port }) => ({
    id: [source, port, target].join("-"),
    source,
    target,
    sourceHandle: port,
  }));
}
export function serialize(
  name: string,
  nodes: FlowNode[],
  edges: Edge[],
): Graph {
  return {
    name,
    nodes: nodes.map(({ id, position, data }) => ({
      id,
      ...position,
      label: data.label,
      kind: data.kind,
      text: data.text,
    })),
    edges: edges.map(({ source, target, sourceHandle }) => ({
      source,
      target,
      port: sourceHandle || "out",
    })),
  };
}
```

注意 `sourceHandle`。React Flow 用它区分同一张条件卡片底部的两个连接点。读入时把 port 交给它，保存时再写回。连线 ID 也包含端口，可区分同一对节点间的不同路径。

序列化只挑出后端需要的字段。节点是否选中、测量后的尺寸以及最近一次的运行颜色都留在页面内。后端按 id 绑定模板变量，拖动后只改变 x、y。

## 4. 写一条浏览器内往返校验

把下面的开发断言临时放在 types.ts 末尾。它按与 serialize 一致的字段顺序构造期望对象，避开属性排列造成的字符串差异。

```ts
for (const { graph } of examples) {
  const nodes = toNodes(graph);
  nodes[0].selected = true;
  nodes[0].data.state = "ok";
  const saved = serialize(graph.name, nodes, toEdges(graph));
  const expected = {
    name: graph.name,
    nodes: graph.nodes.map(({id, x, y, label, kind, text}) =>
      ({id, x, y, label, kind, text})),
    edges: graph.edges,
  };
  console.assert(JSON.stringify(saved) === JSON.stringify(expected), graph.name);
}
```

刷新页面，三个模板都应通过。接着临时将 serialize 中的 port 写死为 out。只有包含条件分支的模板会触发断言，说明最小测试已经能抓住前面提到的丢线问题。还原修改并执行 `npm run build`，确认 TypeScript 和生产构建都通过。

---

[00 · AI 工作流自动化平台，从一条工单到可回放的流程](/blog/posts/ai-workflow-00-overview/) · [前端 02 · 实现节点拖放、连线与缩放定位](/blog/posts/ai-workflow-fe-02-canvas/)
