---
title: "08 · 工具卡片：JSON Schema 到表单，结果到渲染器"
published: 2026-12-14T13:00:00+08:00
updated: 2027-01-02
description: "摒弃为每个工具硬编码 if/else 组件，建立基于 JSON Schema 的动态参数表单、注册表模式与安全降级渲染器，优雅承接任意 MCP 与自定义工具。"
tags: ["AI Agent", "过程可视化", "学习路线"]
category: "AI Agent前端学习路线"
draft: false
---

> **教材学习卡 · 阶段 3：过程可视化（2/3）**
> - **先修要求**：已完成 [07 · 事件协议：别把过程塞进正文](/blog/posts/agent-frontend-roadmap-07-agent-event-protocol/)。
> - **预计学时**：约 46 分钟。
> - **本章目标**：① 用 JSON Schema 驱动工具入参表单与风险提示；② 建立可扩展的结果渲染器注册表（表格/Diff/引用卡）；③ 按 `callId` 隔离审批编辑草稿。
> - **随堂自测**：前往 [Haolo Space 交互阅读器](https://haolo.cloud/learn/languages/agent-frontend) 打卡进度与作答 4 道自测题。

## 一、先看一个会出事的场景

每接一个工具就写一套表单组件：

```tsx
if (tool.name === 'send_email') return <EmailForm ... />
if (tool.name === 'query_db') return <SqlForm ... />
if (tool.name === 'create_ticket') return <TicketForm ... />
```

工具从 3 个长到 20 个后，这个文件 2000 行，每个工具的表单校验规则还不一样；产品要「工具参数改成由后端 schema 驱动」时，你发现根本没有 schema，只有一堆手写表单。

第二个场景是结果渲染。工具返回 `image/png` 时你把 base64 塞进 `<pre>`，用户看到一坨乱码；返回 diff 时你渲染成纯文本，用户得自己找哪行变了。

第三个场景是「危险操作没有闸门」。工具 `delete_records` 的参数由模型生成，用户只看到一行「正在执行 delete_records」，然后数据没了。

## 二、原理：它到底怎么运作

第一，**参数表单应该由 JSON Schema 生成。** `{type:'object', properties:{...}, required:[...]}` 能覆盖 80% 的工具参数：string/number/boolean/enum/array。为每个字段注册一个控件（文本/数字/开关/下拉/多行），复杂字段（如文件、代码）用 `ui:widget` 扩展。这样加工具 = 加 schema，不加页面。

第二，**校验分两层。** 客户端按 schema 做「形状校验」（必填、类型、范围），服务端必须再校验一次（信任边界）。前端校验的价值是即时反馈，不是安全。

第三，**结果渲染用注册表按类型分派。** `mime/type → renderer`：`text/markdown` 走 Markdown，`application/json` 走可折叠 JSON 树，`image/*` 走图片，`text/x-diff` 走 diff 视图，`text/csv` 走表格。取不到渲染器时退回「可复制的等宽文本 + 类型标注」，永远不要白屏。

第四，**危险操作要显式确认。** 判据不要依赖工具名里的动词猜，而是让工具声明 `danger: true`（或按 schema 里的 `x-risk` 标注）。确认框要展示「将要执行什么 + 影响范围」，用户点确认才发执行请求。

第五，**表单状态属于「待执行的调用」，不属于工具。** 同一次回复里可能有两次 `send_email`，各自有自己的参数草稿。用 `callId` 做 key，才不会互相覆盖。

## 三、代码逐行

下面实现 `renderField(schema, value, onChange)` 的控件映射表，以及 `pickRenderer(type)` 的结果分派，并演示「未知类型必须降级」。

关键行说明：

第一，`enum` 优先于 `type` 判断。JSON Schema 里 `{type:'string', enum:[...]}` 如果先看 type 就会渲染成文本框，用户可随便输。

第二，`required` 数组只表示必填，不在每个 property 里，所以控件需要外部传入 `required` 标志。

第三，`pickRenderer` 用「主类型 + 兜底」的顺序匹配，`image/svg+xml` 也要能命中 `image/*`。

第四，`fallback` 一定要包含**原始文本**与复制按钮 —— 未知类型在生产里一定会出现（服务端加了新工具、前端没发版）。


## 完整示例代码

```ts
// af-08 可运行示例：JSON Schema → 控件映射 + 结果渲染器分派 + 未知类型降级
// 运行方式：tsx af-08.ts

type Field = {
  type?: 'string' | 'number' | 'boolean' | 'array'
  enum?: string[]
  title?: string
  minimum?: number
  maximum?: number
  items?: Field
}

type Control = { kind: 'text' | 'number' | 'switch' | 'select' | 'list'; options?: string[]; hint: string }

/** schema 字段 → 控件描述（真实项目里这里返回 React 元素，逻辑一致） */
function renderField(name: string, f: Field, required: boolean): Control {
  // enum 优先：{type:'string', enum:[...]} 若先看 type 会退化成文本框
  if (f.enum?.length) return { kind: 'select', options: f.enum, hint: `${name}（必选 ${f.enum.length} 项之一）` }
  switch (f.type) {
    case 'number':
      return { kind: 'number', hint: `${name}：${f.minimum ?? '-∞'} ~ ${f.maximum ?? '+∞'}` }
    case 'boolean':
      return { kind: 'switch', hint: `${name}（开关）` }
    case 'array':
      return { kind: 'list', hint: `${name}（列表，元素类型 ${f.items?.type ?? 'unknown'}）` }
    default:
      return { kind: 'text', hint: `${name}${required ? '（必填）' : ''}` }
  }
}

/** 形状校验：只做前端即时反馈，服务端必须再校验一次 */
function validate(schema: { properties: Record<string, Field>; required?: string[] }, value: Record<string, unknown>): string[] {
  const errs: string[] = []
  for (const key of schema.required ?? []) {
    const v = value[key]
    if (v === undefined || v === null || v === '') errs.push(`${key} 必填`)
  }
  for (const [key, f] of Object.entries(schema.properties)) {
    const v = value[key]
    if (v === undefined) continue
    if (f.type === 'number' && typeof v === 'number') {
      if (f.minimum !== undefined && v < f.minimum) errs.push(`${key} 不能小于 ${f.minimum}`)
      if (f.maximum !== undefined && v > f.maximum) errs.push(`${key} 不能大于 ${f.maximum}`)
    }
    if (f.enum && typeof v === 'string' && !f.enum.includes(v)) errs.push(`${key} 必须是 ${f.enum.join(' / ')}`)
  }
  return errs
}

/** 结果渲染器分派：主类型 + 通配，未知类型必须降级 */
const RENDERERS: Record<string, string> = {
  'text/markdown': 'Markdown 渲染',
  'application/json': '可折叠 JSON 树',
  'text/x-diff': 'Diff 视图',
  'text/csv': '表格',
  'image/png': '图片',
  'image/jpeg': '图片',
  'image/svg+xml': '图片',
}

function pickRenderer(mime: string): string {
  if (RENDERERS[mime]) return RENDERERS[mime]
  const major = mime.split('/')[0] + '/*'
  if (RENDERERS[major]) return RENDERERS[major]
  // 兜底：永远给可复制的原始文本 + 类型标注，绝不白屏
  return `未知类型 ${mime}：等宽文本 + 复制按钮`
}

// ---- 演示 ----
const schema = {
  properties: {
    channel: { type: 'string' as const, enum: ['email', 'sms', 'inbox'] },
    retries: { type: 'number' as const, minimum: 0, maximum: 5 },
    dryRun: { type: 'boolean' as const },
    tags: { type: 'array' as const, items: { type: 'string' as const } },
  },
  required: ['channel'],
}
console.log(renderField('channel', schema.properties.channel, true))
console.log(validate(schema, { channel: 'email', retries: 9 }))  // [ 'retries 不能大于 5' ]
console.log(validate(schema, { retries: 1 }))                    // [ 'channel 必填' ]
console.log([pickRenderer('image/svg+xml'), pickRenderer('application/pdf')])
// [ '图片', '未知类型 application/pdf：等宽文本 + 复制按钮' ]
```

### 核心对照：硬编码工具分支 vs 注册表 + JSON Schema 兜底架构

| 工具渲染层级 | 实现方式 | 适用场景 | 工程兜底原则 |
| --- | --- | --- | --- |
| 高频核心工具（20%） | 在 `ToolCardRegistry` 注册专属精调组件 | 检索证据卡、代码 Diff、SQL 图表、闪卡审批 | 按 `toolName` 查表，支持按需懒加载 |
| 常规与动态 MCP 工具（80%） | 基于 JSON Schema 自动生成参数表与表单 | 新增内部工具、外部接入的未知 MCP Server | **零前端发版即可渲染**，绝不因新工具白屏 |
| 异常与超大返回体 | 通用结构化 JSON 折叠树 + Artifact 抽屉 | 返回 > 5KB 数据、非预期字段或工具报错 | 错误态清晰展示错误码与重试/忽略操作，表单草稿独立于 Store |

## 四、三个常见误区

### 误区一：表单受控值直接写进 store 的消息对象

用户每敲一个字都触发整条消息的不可变更新，长对话里非常贵。草稿应该放在局部 state 或用 `callId` 分片的轻量 store，提交时才写回。

### 误区二：结果一律 JSON.stringify 展示

看着「通用」，实际把图片、diff、表格全降级成噪音。产品上这是最容易被吐槽的一处 —— 用户需要的是「看懂」，不是「看到原始数据」。

### 误区三：确认框做成「确定/取消」两个按钮

没有上下文。用户不知道要删多少行、发给谁。确认框必须展示关键参数（脱敏后）与影响范围，必要时要求二次输入（如输入资源名）。

## 五、边界与代价

Schema 驱动表单的代价是「复杂字段难受」：文件上传、富文本、代码编辑器都需要 `ui:widget` 扩展，而且布局（两列、分组）schema 表达力有限。实践是「80% 用 schema，20% 允许工具注册自定义组件」。

结果渲染器的数量会随集成方增长，需要一份注册表与约定（谁维护、如何降级、超时）。否则半年后会有一堆渲染器没人知道是干什么的。

反例：如果只有 2 个内部工具、参数都是简单字符串，手写表单更快更清楚。判断标准是「工具数量是否会增长到 10 个以上」。

## 六、动手任务

第一，实现 `renderField` 的五个基础控件（string/number/boolean/enum/textarea），并用一份真实工具的 schema 生成表单。

第二，实现 `pickRenderer`，要求 `image/svg+xml` 命中 `image/*`，未知类型返回 fallback，并写断言。

第三，给一个「危险工具」加确认流程：展示关键参数 + 输出「将影响 N 条记录」的预估，确认后才执行。

## 七、一句话总结

- 工具表单由 JSON Schema 生成，加工具只加 schema，不加页面。
- 校验两层：前端给即时反馈，服务端才是安全边界。
- 结果按类型分派渲染器，未知类型必须降级为可复制文本，不能白屏。
- 危险操作靠工具声明 risk，不靠工具名猜；确认框要展示影响范围。
- 草稿按 callId 隔离，别直接写进消息对象。

---

## 过关验收清单

- [ ] 新增一个未知工具名时，注册表自动回退到通用 JSON Schema 表单与结构化预览卡，页面不白屏崩溃。
- [ ] 修改审批表单参数草稿按 `callId` 独立保存，不会直接污染原始历史消息对象。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 Haolo Space 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/agent-frontend)
- 🧭 章节导航：[← 上一篇：07 · 事件协议：别把过程塞进正文](/blog/posts/agent-frontend-roadmap-07-agent-event-protocol/) ｜ [路线目录](/blog/agent-frontend-roadmap/) ｜ [下一篇：09 · 信任与控制：中断、批准、耗时与归因 →](/blog/posts/agent-frontend-roadmap-09-trust-approval-and-control/)
