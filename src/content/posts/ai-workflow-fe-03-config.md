---
title: '前端 03 · 配置提示词、变量和本地草稿'
published: 2026-12-22T21:28:00+08:00
description: '把节点编辑、模板变量和版本识别接进侧栏，动手搭一个查询响应时间的小流程。'
tags: [项目实战, AI全栈, React, TypeScript, React Flow]
category: AI工作流实战
draft: false
---

[AI 工作流实战目录](/blog/ai-workflow/) · [在线演练](https://haolo.cloud/ai-workflow/) · [下载完整源码](/blog/ai-workflow/source.tar.gz)

本篇搭建一个只有三个节点的小流程。用户输入“紧急，订单无法导出”，服务端查出响应时限，最后把请求原文和处理承诺组合成一段答复。这个练习需要配置面板能选对节点、更新模板，还要在刷新页面后保留草稿。

## 1. 只保存当前焦点的 id

在 `ui/src/main.tsx` 通过 `nodes.find(node => node.id === focus)` 得到 selected。输入框的 value 绑定 selected.data.label 或 selected.data.text。每次编辑都在最新的节点数组上局部修改。

```tsx
function change(data: Partial<FlowNode["data"]>) {
  setNodes((all) =>
    all.map((node) =>
      node.id === focus ? { ...node, data: { ...node.data, ...data } } : node,
    ),
  );
}
```

如果另外保存一份选中节点对象，载入历史或删除节点后，侧栏可能还持有旧对象。只保存 id 就能让节点列表成为唯一数据来源。标题用于解释用途，变量引用使用稳定的节点 id，改标题不影响已有模板。

## 2. 根据入边生成变量按钮

```tsx
<div className="variables">
  {[
    "prev",
    "input",
    ...(selected.data.kind === "map" ? ["item"] : []),
    ...new Set(
      edges
        .filter((e) => e.target === focus)
        .map((e) => e.source),
    ),
  ].map((key) => (
    <button
      key={key}
      title={"插入 " + key}
      onClick={() =>
        change({
          text: selected.data.text + "{{" + key + "}}",
        })
      }
    >
      {"{{" + key + "}}"}
    </button>
  ))}
</div>
```

面板默认提供 prev 和 input。map 额外显示 item，直接相连的上游 id 通过 Set 去重。按钮把变量追加到文本末尾，编辑中间位置可以手动输入。更远的祖先也允许手写引用，服务端保存时会验证是否真的可达。

| 变量 | 值从哪里来 | 适合放在哪里 |
| --- | --- | --- |
| `{{input}}` | 本次原始输入 | 结束节点展示客户原话 |
| `{{prev}}` | 所有有效直接父节点输出，换行合并 | 线性流程中接收上一节点结果 |
| `{{item}}` | 当前非空行 | 逐行循环模板 |
| `{{policy}}` | 标识为 policy 的祖先输出 | 并行模板中固定响应时间的位置 |

条件节点的文本表示要找的子串。若将“紧急”写成 `{{prev}}`，就变成检查一段文本是否包含自身，通常每次都走左边。可以在调试面板打开条件步骤检查渲染后的输入。

## 3. 实战搭建响应时限查询

新建空白流程，修改工作流名称为“服务承诺查询”。添加 HTTP 请求和结束节点，连接开始、HTTP、结束三个节点。

- HTTP 请求的配置填 `{{input}}`。默认部署会请求内置 SLA 服务。
- 把结束节点改名为“生成答复”，配置填入下面两行。

```text
您提交的问题：{{input}}
处理时限：{{prev}}
```

进入运行页，输入“紧急，订单无法导出”。返回内容应包含原话和 P1。删掉“紧急”后再运行，应得到 P3。这里直接访问 SLA 服务，它只检查“紧急”两个字。若想把“无法”也判定为高优先级，在 HTTP 前插入 AI 节点，把 HTTP 配置改为 `{{prev}}`，让它读取分类标签。

## 4. 把本地草稿和服务端版本分开

```tsx
const selected = nodes.find((node) => node.id === focus);
const graph = serialize(name, nodes, edges);
const fingerprint = JSON.stringify(graph);
const current = saved?.fingerprint === fingerprint ? saved.id : undefined;
const running = Boolean(active);
const locked = busy || running;
const currentRun = run?.version === current ? run : undefined;
```

fingerprint 是当前图的 JSON 字符串，用来比较结构和配置。运行输入独立保存，切换示例不会自动制造新版本。卡片位置属于图的一部分，移动后应当标记为已修改。

```tsx
useEffect(() => {
  localStorage.setItem(
    draftKey,
    JSON.stringify({ graph: JSON.parse(fingerprint), input }),
  );
}, [fingerprint, input]);
```

草稿使用 `flowdesk.draft.v1`。刷新时 initial 尝试解析，失败则回到内置模板。草稿保存了图与输入，没有保存某次运行或私有访问密钥。刷新会恢复编辑内容，要查看服务器上的版本身份和结果，进入历史载入对应记录。

**验收**。修改结束节点的一行文案，刷新页面检查文字还在。保存版本后只改输入再运行，确认版本号不变。最后拖动节点并保存，应取得新的编号。若只点选一下卡片就产生新版本，回到第 1 篇检查 serialize 是否包含了 selected 或运行状态。

---

[前端 02 · 实现节点拖放、连线与缩放定位](/blog/posts/ai-workflow-fe-02-canvas/) · [前端 04 · 实时调试与节点输入输出](/blog/posts/ai-workflow-fe-04-debug/)
