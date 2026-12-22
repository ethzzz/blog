---
title: '前端 05 · 还原历史画布与上线验收'
published: 2026-12-22T21:30:00+08:00
description: '按版本恢复图、原输入和步骤，验证失败续跑、移动端操作与 Docker 交付。'
tags: [项目实战, AI全栈, React, TypeScript, React Flow]
category: AI工作流实战
draft: false
---

[AI 工作流实战目录](/blog/ai-workflow/) · [在线演练](https://haolo.cloud/ai-workflow/) · [下载完整源码](/blog/ai-workflow/source.tar.gz)

今天把“15 分钟内响应”改成了“10 分钟内响应”，昨天的工单为什么仍显示旧承诺？如果回看时把旧步骤画在今天的图上，答案就会被隐藏。本篇实现两种历史入口，再从干净的源码包做一次交付验收。

## 1. 列表只读摘要

`ui/src/main.tsx` 在切换历史页时并行请求两个列表。

```tsx
function changeTab(next: Tab) {
  if (next === "历史")
    void action(async () => {
      const [entries, revisions] = await Promise.all([
        api<Run[]>("runs"),
        api<Version[]>("versions"),
      ]);
      setHistory(entries);
      setVersions(revisions);
      setTab(next);
    });
  else setTab(next);
}
```

上方运行记录包含状态、版本、时间和输入预览。后端只返回输入前 80 个字符，steps 为一个空数组。下方已保存版本包含图的标题和版本号。两个列表各取最近 30 条。不要用预览内容发起续跑，否则较长的输入会被截断。

## 2. 恢复一张图或一次完整运行

```tsx
async function restore(version: number, runId?: string) {
  if (!allowReplace()) return;
  const graph = await api<Graph>("versions/" + version);
  const past = runId ? await api<Run>("runs/" + runId) : undefined;
  load(graph, past?.input ?? input, version);
  if (past) {
    setRun(past);
    setTab("运行");
    if (past.state === "running") setActive(past.id);
  }
}
```

点已保存版本时只传 version，保留当前测试输入，方便拿两版配置跑同一条工单。点运行记录时再传 runId，读取完整原文和步骤，切换到运行页。若历史记录仍在运行，继续监视它。回看成功记录不会再次调用模型。

重点检查 load 函数中的数据转换。

```tsx
function load(data: Graph, value: string, version?: number) {
  setNodes(toNodes(data));
  setEdges(toEdges(data));
  setName(data.name);
  setInput(value);
  setFocus(
    data.nodes.find((node) => node.kind === "ai")?.id ||
      data.nodes[0]?.id ||
      "",
  );
  setRun(undefined);
  setSaved(
    version
      ? {
          id: version,
          fingerprint: JSON.stringify(
            serialize(data.name, toNodes(data), toEdges(data)),
          ),
        }
      : undefined,
  );
  setEpoch((count) => count + 1);
  setTab("配置");
  setError("");
}
```

从后端取出的 JSON 字段顺序可能变化，因此重新按 serialize 的字段顺序生成 fingerprint。这样刚载入的版本不会立即被当作已修改。清空旧结果，再按需要放入对应的历史步骤。替换自定义未保存图前，allowReplace 会弹出确认。

## 3. 区分回看、重跑和续跑

| 操作 | 请求 | 结果 |
| --- | --- | --- |
| 点击历史运行 | GET 图与执行详情 | 复现当时的输入、配置与结果 |
| 更换输入点运行流程 | POST 新运行 | 重新执行，图没改时复用版本 |
| 失败后点从原输入续跑 | POST 新运行并带 resume | 复用已落盘的成功与跳过步骤 |

```tsx
{["failed", "interrupted"].includes(currentRun.state) && (
  <button
    className="outline"
    disabled={locked || input !== currentRun.input}
    onClick={() => action(() => execute(currentRun))}
  >
    从原输入续跑
  </button>
)}
```

按钮限制是即时反馈，服务端仍会校验版本号、输入、原状态和工作区。可以先在并行模板制造超过 20 行的失败，随后修改任意一个字。续跑按钮应禁用，此时应使用普通运行。再从历史选回失败记录，原文与按钮一起恢复。

## 4. 检查窄屏布局

桌面端让节点库、画布和侧栏共享一行。`ui/src/style.css` 在 800px 及以下切换为纵向布局。节点和模板可横向滚动，画布高度为 55dvh，至少 360px。点击节点时将配置区带到可见位置。

使用浏览器响应式模式检查 390px 与 360px 宽度。先点击节点库新增文本节点，再选卡片编辑名称，最后打开历史恢复模板。检查页面能否纵向滚动、画布能否独立缩放、配置页签在向下滚动后是否仍可用。触屏上可直接点选添加，无需依赖原生拖放。

## 5. 用下载包做最终验收

在空目录解压本页源码。若已经有默认实例，先在原目录执行 `docker compose stop`，或使用下面的独立项目名与端口。需要 Docker Compose v2、BuildKit 和 Node.js 24。以下命令适用于 Bash。

```bash
cd ai-workflow
FLOW_PORT=18797 docker compose -p flowdesk-review up -d --build --wait
node smoke.mjs http://127.0.0.1:18797/
```

Dockerfile 第一阶段用 npm ci 安装锁定依赖并运行 TypeScript 检查和 Vite 构建。第二阶段将 dist 放入 Spring 静态资源目录，再用 Maven 打包。最终镜像只携带 Java 运行环境和应用包。开发时前后端独立调试，交付时同源访问减少了代理配置。

访问 [验收实例](http://127.0.0.1:18797/)，再完成最后一轮人工操作。

1. 使用默认工单运行一次，记下版本号和响应时限。
2. 修改紧急结束节点的时限并再次运行。确认新版本展示修改后的文本。
3. 从历史打开第一次运行。旧图、原输入和旧时限应一起恢复。
4. 选择并行模板，确认摘要包含 P1 和两项客户反馈。点开 HTTP 节点检查尝试次数。
5. 刷新后从历史载入一条记录，确认数据库与浏览器工作区能够重新关联。

最后执行 `FLOW_PORT=18797 docker compose -p flowdesk-review down` 停止验收环境。默认保留命名卷。公开演练与本地实例的数据分开，公开记录约保存七天。接入真实模型前，回到后端第 4 篇完成私有连接器测试。

---

[前端 04 · 实时调试与节点输入输出](/blog/posts/ai-workflow-fe-04-debug/) · [00 · AI 工作流自动化平台，从一条工单到可回放的流程](/blog/posts/ai-workflow-00-overview/)
