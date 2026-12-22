---
title: '前端 04 · 实时调试与节点输入输出'
published: 2026-12-22T21:29:00+08:00
description: '用 WebSocket 通知与 HTTP 快照驱动运行面板，处理漏消息、请求重叠和分支着色。'
tags: [项目实战, AI全栈, React, TypeScript, React Flow]
category: AI工作流实战
draft: false
---

[AI 工作流实战目录](/blog/ai-workflow/) · [在线演练](https://haolo.cloud/ai-workflow/) · [下载完整源码](/blog/ai-workflow/source.tar.gz)

一次点击会触发保存图、创建运行、接收进度和展示结果四个动作。假设一个两节点流程在 WebSocket 握手前已经执行完，页面还会一直显示“运行中”吗？本篇从这个竞态出发，做一个能主动读取最终结果的调试面板。

## 1. 运行之前固定图的版本

打开 `ui/src/main.tsx`。保存函数返回当前图对应的数字版本，execute 用返回值直接发起下一次请求。

```tsx
async function save() {
  if (current) return current;
  const { id } = await api<{ id: number }>("versions", graph);
  setSaved({ id, fingerprint });
  return id;
}
async function execute(resume?: Run) {
  if (!input.trim()) {
    setTab("运行");
    throw new Error("请先填写运行输入");
  }
  const version = await save();
  const result = await api<{ id: string }>("runs", {
    version,
    input,
    resume: resume?.id,
  });
  setRun(undefined);
  setTab("运行");
  setActive(result.id);
}
```

React 的状态更新在后续渲染中生效，调用 setSaved 后立刻从旧闭包读取 current 可能仍然是 undefined。直接返回 id 就没有这个问题。已有可复用版本时，页面只发出创建运行的 POST。

再看 `ui/src/api.ts`。工作区 UUID 保存在浏览器里。访问密钥留在模块变量，刷新页面后私有实例需要重新输入。

```ts
export async function api<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(new URL("./api/" + path, document.baseURI), {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Workspace": workspace,
      "X-Access-Key": access,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null)
    throw new Error(data?.detail || "连接工作流服务失败，请重试");
  return data as T;
}
```

使用 document.baseURI 解析相对路径，这样同一份构建在本地根路径和线上子路径都可工作。查询失败优先显示服务端 detail，便于把环路和缺失变量等校验错误反馈给编辑者。

## 2. 用通知触发读取，用轮询补漏

```ts
export function monitor(id: string, update: () => Promise<boolean>) {
  let closed = false;
  let pending = false;
  let again = false;
  let timer: number;
  const url = new URL("./api/events", document.baseURI);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url);
  function stop() {
    closed = true;
    clearTimeout(timer);
    socket.close();
  }
  async function refresh() {
    if (closed) return;
    if (pending) {
      again = true;
      return;
    }
    clearTimeout(timer);
    pending = true;
    try {
      if (await update()) stop();
    } finally {
      pending = false;
      if (!closed) timer = window.setTimeout(refresh, again ? 0 : 1200);
      again = false;
    }
  }
  socket.onopen = () => socket.send(workspace);
  socket.onmessage = (event) => {
    if (event.data === id) void refresh();
  };
  void refresh();
  return stop;
}
```

monitor 有三条触发途径。启动立即读取，收到当前运行 id 再读取，空闲约 1.2 秒后也会读取。即使服务端在握手前就发出了最后一次通知，首次读取仍能拿到结果。WebSocket 传输中断时，后续定时查询可以继续更新。

pending 和 again 解决另一类问题。假设一次 HTTP 查询耗时 500 毫秒，期间来了三条事件。第一条把 again 改为 true，后两条保持这个值。请求完成后只补一次最新快照。这样旧请求不会在新请求之后回来覆盖终态。

## 3. 在组件卸载或切换时停止监视

```tsx
useEffect(() => {
  if (!active) return;
  let disposed = false;
  let failures = 0;
  const close = monitor(active, async () => {
    try {
      const next = await api<Run>("runs/" + active);
      if (disposed) return true;
      setRun(next);
      failures = 0;
      if (next.state !== "running") {
        setActive("");
        return true;
      }
    } catch {
      if (!disposed && ++failures >= 4) {
        setActive("");
        setError("暂时无法读取进度，请从历史记录查看结果");
        return true;
      }
    }
    return false;
  });
  return () => {
    disposed = true;
    close();
  };
}, [active]);
```

active 记录正在观察的运行 id。完成后清空 active，停止定时器并关闭连接。disposed 保护的是已经发出、但尚未返回的查询。连续读取失败四次会提示用户去历史查看，网络故障本身不能证明后端执行失败。

## 4. 让运行状态只影响展示

```tsx
const nodeStates = new Map(
  currentRun?.steps.map((step) => [step.id, step.state]),
);
const shown = nodes.map((n) => ({
  ...n,
  selected: focus === n.id,
  data: { ...n.data, state: nodeStates.get(n.id) },
}));
const output = currentRun?.steps.filter(
  (step) =>
    step.state === "ok" &&
    nodes.some((n) => n.id === step.id && n.data.kind === "end"),
);
```

先确认运行所属版本与当前图一致，再按节点 id 合并状态。结束节点且状态为 ok 才出现在顶部结果区。每一步则用 details 显示输入、输出、耗时与尝试次数。失败项默认展开。条件步骤的 input 是展开后的匹配词，判断所依据的完整文本在上游输出里。

## 5. 实验与排错

1. 用工单模板运行紧急示例。确认 urgent 成功，normal 已跳过。改成常规示例后再运行，原来的结果不能继续显示为本次输出。
2. 在自己的开发环境临时去掉 socket.onmessage 回调并重新运行。预期页面仍能完成。恢复回调，查看网络面板里的 WS 消息，内容应只有运行 UUID。
3. 在并行模板输入 21 行短文本。核对循环步骤自动展开，查询步骤仍成功，结果区没有伪造的摘要。

快速流程可能直接显示终态。界面反映最近一次已保存的快照，不保证展示每个中间动画帧。要逐步追踪，使用已经保留的输入输出。

---

[前端 03 · 配置提示词、变量和本地草稿](/blog/posts/ai-workflow-fe-03-config/) · [前端 05 · 还原历史画布与上线验收](/blog/posts/ai-workflow-fe-05-history/)
