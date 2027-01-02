---
title: '00 · AI 工作流自动化平台，从一条工单到可回放的流程'
published: 2026-12-22T21:20:00+08:00
updated: 2027-01-02T21:35:00+08:00
description: '运行两个完整案例，先用最小流程约定图结构、接口与状态，再按前后端两条路线开发。'
tags: [项目实战, AI全栈, Java, React, Docker]
category: AI工作流实战
draft: false
---

> [!NOTE]
> 这是「AI 工作流自动化平台（Flowdesk）」的共享总览（L2 混合编排实战）。[AI 工作流实战目录](/blog/ai-workflow/) · [在线演练](https://haolo.cloud/ai-workflow/) · [下载完整源码](/blog/ai-workflow/source.tar.gz) · [理论对照：② 10/11 编排画布](/blog/posts/agent-frontend-roadmap-10-canvas-coords-and-hittest/) · [③ 05 主流框架与图编排](/blog/posts/agent-fullstack-roadmap-05-frameworks-langgraph-llamaindex-crewai/)

客服收到两条消息。一条是“支付页面报错，所有用户都无法提交订单”，另一条是“如何更改账户头像？”。前者需要尽快通知值班工程师，后者可以进入常规队列。要让客服调整规则、让开发复盘一次误判，需要同时保存流程长什么样、当时收到了什么、每一步给出了什么答案。

这套项目叫 **Flowdesk**。你可以在画布上搭流程，再把同一张图交给 Java 服务多次运行。入门先完成两次分流，再做一次并行查询。最后用一张最小图把前后端契约跑通。

## 1. 先把完整项目跑起来

可以直接打开上方演练。要在本机开发，安装 Docker 和 Compose v2，在空目录中用 Bash 执行下列命令。首次构建需要联网。

```bash
curl -fL https://haolo.cloud/blog/ai-workflow/source.tar.gz -o flowdesk.tar.gz
tar -xzf flowdesk.tar.gz
cd ai-workflow
docker compose up -d --build --wait
docker compose ps
```

访问 [本机工作台](http://127.0.0.1:8796/)。容器会完成前端编译、Java 打包和建表，宿主机只需开放回环端口 8796。仓库中的同一份工程位于 `lab/ai-workflow/`。文中的路径均相对源码包根目录。

## 2. 观察一次分支和一次汇合

打开「客服工单智能分流」，保留默认输入并运行。切到「运行」点「常规示例」，再执行一次。在两条历史记录中展开步骤，按下面的表核对。

| 节点 | 支付故障 | 更改头像 |
| --- | --- | --- |
| priority 判断优先级 | 紧急 | 常规 |
| route 检查是否包含“紧急” | yes | no |
| urgent 转交值班工程师 | 返回 15 分钟内响应的文本 | 已跳过 |
| normal 进入常规队列 | 已跳过 | 返回 1 个工作日内响应的文本 |

**公开演练使用内置关键词规则**，便于每个人复现路径。修改提示词可以查看展开后的输入，接入私有模型后提示词才会影响生成结果。结束节点只输出处理建议，没有给真实人员派单。在线体验请使用虚构信息。

换成「并行生成服务摘要」。HTTP 节点向内置服务查响应时间，逐行循环节点把反馈变成清单。两者都完成，文本节点才会读取 `{{policy}}` 和 `{{lines}}`。把第一行的“紧急”删掉再运行，观察时限怎样改变。这个例子能区分“按条件只走一路”和“同时执行两路”。

## 3. 用最小图对齐接口

前端负责坐标、节点文本和连线，服务端负责校验、执行和保存结果。下面这段脚本可以直接在源码根目录运行，使用 Node.js 24。它跳过浏览器，创建一个回显流程，等执行结束后打印每一步。请在默认的本机演练实例测试。

```bash
node --input-type=module <<'JS'
const owner = crypto.randomUUID()
async function api(path, body) {
  const r = await fetch('http://127.0.0.1:8796/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: {'Content-Type':'application/json','X-Workspace':owner},
    body: JSON.stringify(body)
  })
  if (!r.ok) throw Error(await r.text())
  return r.json()
}
const graph = {
  name:'回显测试',
  nodes:[
    {id:'start', kind:'start', label:'接收', text:'', x:0, y:0},
    {id:'result', kind:'end', label:'答复', text:'收到 {{prev}}', x:0, y:150}
  ],
  edges:[{source:'start',target:'result',port:'out'}]
}
const version = await api('versions', graph)
const run = await api('runs', {version:version.id, input:'开票申请'})
for (let i=0; i<50; i++) {
  const r = await api('runs/' + run.id)
  if (r.state !== 'running') {
    console.table(r.steps)
    if (r.state !== 'success' || r.steps.at(-1).output !== '收到 开票申请') throw Error(r.state)
    break
  }
  await new Promise(resolve => setTimeout(resolve, 100))
  if (i===49) throw Error('等待超时')
}
JS
```

这里有三个标识。工作区 UUID 代表一个浏览器空间，版本号标记保存时的图，运行 UUID 对应一次输入和结果。脚本生成了新工作区，因此在页面里看不到这次记录。浏览器将自己的工作区标识存在本地，清除站点数据会失去原有入口。

| 请求 | 输入和返回 |
| --- | --- |
| GET api/health | 查看 live、private、customLookup 三个开关 |
| POST api/versions | 提交图，返回数字 id |
| GET api/versions 或 `api/versions/{id}` | 最近 30 条版本摘要或某个完整图 |
| POST api/runs | 提交 version、input 和可选 resume，返回运行 id |
| GET api/runs 或 `api/runs/{id}` | 最近 30 条执行摘要或完整步骤 |
| WS api/events | 首帧发送工作区 UUID，收到运行 id 后查详情 |

接口相对工作台根地址拼接。除健康检查和内置 SLA 查询外，HTTP 请求带 `X-Workspace`，私有实例另带 `X-Access-Key`。运行状态有 running、success、failed、interrupted，节点状态有 running、ok、failed、skipped。前端需要分别解释两套状态。

## 4. 选择一条开发路线

- 后端从 `service/src/main/resources/schema.sql` 开始，依次实现版本管理、图校验、调度、连接器和恢复。每次修改后用 `node smoke.mjs` 回归。
- 前端从 `ui/src/types.ts` 开始，依次实现数据转换、画布、配置、运行监视和历史。开发时只替换前端，保留 Docker 内的 API。
- 联调时先用规则得到可预测的断言，再在私有环境接入模型。历史保留约七天，适合练习和短期排查。多人正式使用还需要账户权限、长期存档与敏感数据处理。
- 完成 v1 DAG 基线后，继续阅读 [迭代 01 · 混合编排进阶：在 DAG 引擎中新增 Agent 节点与人工审批挂起续跑](/blog/posts/ai-workflow-iteration-01-agent-node-and-hitl/)，掌握 Workflow 嵌套 Agent 与零线程占用审批续跑。

---

[后端 01 · 搭建 Spring Boot 服务与版本库](/blog/posts/ai-workflow-be-01-setup/) · [前端 01 · 用 React 和 TypeScript 建立画布模型](/blog/posts/ai-workflow-fe-01-model/) · [理论深化：② 11 节点图与撤销栈](/blog/posts/agent-frontend-roadmap-11-node-graph-and-undo/) · [③ 05 主流框架与图编排](/blog/posts/agent-fullstack-roadmap-05-frameworks-langgraph-llamaindex-crewai/)
