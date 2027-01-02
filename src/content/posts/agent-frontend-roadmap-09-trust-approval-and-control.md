---
title: "09 · 信任与控制：中断、批准、耗时与归因"
published: 2026-12-14T13:30:00+08:00
updated: 2027-01-02
description: "建立让用户敢交付真实工作的 Agent 前端信任机制：长耗时过程透出、双端中断、非阻塞内联审批（HITL）、参数 Diff 审阅与耗时/归因溯源。"
tags: ["AI Agent", "过程可视化", "学习路线"]
category: "AI Agent前端学习路线"
draft: false
---

> **教材学习卡 · 阶段 3：过程可视化（3/3）**
> - **先修要求**：已完成 [08 · 工具卡片：JSON Schema 到表单](/blog/posts/agent-frontend-roadmap-08-tool-cards-and-schema/)。
> - **预计学时**：约 45 分钟。
> - **本章目标**：① 设计长耗时语义进度、可中止控制与非阻塞内联审批；② 把错误拆成「原始 / 可读原因 / 可执行动作」三层；③ 为高危操作提供参数 Diff 与归因视图。
> - **随堂自测**：前往 [Haolo Space 交互阅读器](https://haolo.cloud/learn/languages/agent-frontend) 打卡进度与作答 4 道自测题。

## 一、先看一个会出事的场景

Agent 跑一个多步任务，第一个工具调用花 12 秒。界面只有一个转圈，用户在第 5 秒就点了两次「停止」，然后关掉页面 —— 之后产品侧看到「完成率 40%」，其实是没人知道它还在跑。

第二个场景是「无法打断」。用户看到 Agent 已经走错方向（在查一个不相关的文档），只能干等到它跑完，再重新提问 —— 这次调用已经烧掉了几万 token。

第三个场景是「不知道贵在哪」。月底账单涨了三倍，产品问「哪个环节贵」，前端只有总 token，没有按步骤的归因。

## 二、原理：它到底怎么运作

第一，**可中断是协议能力，不是前端按钮。** 客户端的「停止」要能真正让服务端停止（或至少停止后续步骤）。协议上要有一个 `runId` + `interrupt` 接口，服务端在步骤边界检查取消标志。只在本地 `abort()` 断流，服务端会继续跑完并计费。

第二，**批准（approve）是两段式。** 危险动作前，服务端发 `tool.pending` 事件并挂住；前端展示参数与影响范围，用户点「批准」后发 `approve(toolCallId)`，服务端才执行。注意超时策略：无人批准要能自动过期，不能永远挂着。

第三，**耗时与成本要按步骤归因。** 每个步骤（模型思考 / 工具执行 / 检索）记录 `startAt/endAt` 与 token 用量，聚合出「本次共 8.4s，其中检索 5.1s」。这不只是给用户看的，也是你自己排查性能的唯一依据。

第四，**错误要「可读化」到用户能行动。** 三层：原始错误（日志）→ 人类可读原因（配额用尽 / 工具超时 / 网络中断）→ 可执行动作（重试 / 换工具 / 联系管理员）。只给第一层的产品等于没有错误处理。

第五，**状态要能「说人话」。** `streaming` 对用户没有意义，「正在检索文档（第 2 次）」才有。状态文案应该由事件摘要驱动，而不是前端硬编码几句。

## 三、代码逐行

下面实现一个 `runTracker`：记录步骤耗时与 token、支持 interrupt 与 approve 的挂起/唤醒，并输出一段可读的执行报告。

关键行说明：

第一，`steps` 用 `runId` 分组，每次 `begin/end` 成对出现；`end` 找不到对应 `begin` 时要记录异常而不是静默 —— 这能在协议不一致时立刻暴露问题。

第二，`awaitApproval()` 返回一个可 resolve 的 promise，同时启动超时定时器。用户批准走 resolve('approve')，超时走 resolve('timeout')，两者都要清定时器（否则内存里留一堆待触发的 timer）。

第三，`report()` 只做聚合，不做格式化 —— 格式化交给 i18n 层，否则多语言时到处是模板字符串。


## 完整示例代码

```ts
// af-09 可运行示例：步骤耗时与用量归因 + 审批挂起/超时
// 运行方式：tsx af-09.ts

type Step = { id: string; kind: 'think' | 'tool' | 'answer'; label: string; ms: number; tokens: number }

function createRunTracker() {
  const started = new Map<string, number>()
  const steps: Step[] = []

  return {
    begin(id: string, kind: Step['kind'], label: string) {
      started.set(id, Date.now())
      return { id, kind, label }
    },
    end(id: string, tokens = 0) {
      const t0 = started.get(id)
      if (t0 === undefined) {
        // 协议不一致要暴露，不要静默
        console.warn('end 未匹配到 begin:', id)
        return
      }
      started.delete(id)
      const meta = steps.find((s) => s.id === id)
      if (!meta) return
      meta.ms = Date.now() - t0
      meta.tokens = tokens
    },
    register(id: string, kind: Step['kind'], label: string) {
      const s: Step = { id, kind, label, ms: 0, tokens: 0 }
      steps.push(s)
      return s
    },
    report() {
      const total = steps.reduce((s, x) => s + x.ms, 0)
      return {
        steps: steps.map((s) => ({ ...s })),
        totalMs: total,
        tokens: steps.reduce((s, x) => s + x.tokens, 0),
        slowest: steps.slice().sort((a, b) => b.ms - a.ms)[0],
      }
    },
  }
}

/** 审批：返回 promise，支持批准与超时，且清理定时器 */
function awaitApproval(timeoutMs = 2000): Promise<'approve' | 'reject' | 'timeout'> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), timeoutMs)
    // 真实项目里把 resolve 存起来，供 approve(callId) / reject(callId) 调用
    const done = (v: 'approve' | 'reject') => {
      clearTimeout(timer)
      resolve(v)
    }
    ;(globalThis as unknown as { __approve: typeof done }).__approve = done
  })
}

// ---- 演示：三步任务 + 归因 ----
const tracker = createRunTracker()

async function run() {
  const s1 = tracker.register('s1', 'think', '规划步骤')
  tracker.begin('s1', 'think', '规划步骤')
  await new Promise((r) => setTimeout(r, 60))
  tracker.end('s1', 320)

  const s2 = tracker.register('s2', 'tool', '检索文档')
  tracker.begin('s2', 'tool', '检索文档')
  await new Promise((r) => setTimeout(r, 120))
  tracker.end('s2', 80)

  // 危险动作前挂住等审批；这里演示超时分支
  const verdict = await awaitApproval(50)
  console.log('审批结果：', verdict)

  const s3 = tracker.register('s3', 'answer', '生成回答')
  tracker.begin('s3', 'answer', '生成回答')
  await new Promise((r) => setTimeout(r, 80))
  tracker.end('s3', 640)

  const rep = tracker.report()
  console.log('总耗时', rep.totalMs, 'ms / token', rep.tokens, '/ 最慢步骤', rep.slowest.label)
  console.log(rep.steps.map((s) => `${s.label}:${s.ms}ms`).join(' | '))
}

run()
```

### 核心对照：让用户敢授权的 Agent 信任与控制矩阵

| 风险等级 | 典型工具动作 | 推荐前端控制形态 | 关键防线 |
| --- | --- | --- | --- |
| 只读安全动作 | 检索文档、查订单、读进度 | 自动执行 + 折叠步骤条实时展示耗时 | 耗时超过 1.5s 必须给出明确阶段文案，防盲等 |
| 可逆轻写动作 | 起草笔记、写入草稿、本地保存 | 执行前简明摘要确认，执行后提供一键撤销 | 透出影响条目数与写入目标位置 |
| 不可逆高危写动作 | 发邮件、退款、改线上配置、整库覆盖 | **非阻塞内联 HITL 审批卡（可编辑参数 + Diff 预览）** | 提交即上锁防连点 + 后端 CAS 幂等 + 跨刷新恢复审批态 |

## 四、三个常见误区

### 误区一：前端 abort 就等于停止

服务端如果不配合，前端断流后它继续跑完、继续计费。必须在协议层有 cancel 语义，并在 UI 上区分「已停止」与「停止中」。

### 误区二：把 token 也算在前端

前端拿不到准确 token（分词在服务端/模型侧）。前端应该展示服务端下发的用量，自己只做「展示与归因」，别试图估算 —— 估算值一旦与账单对不上就是信任危机。

### 误区三：审批弹窗阻塞整个界面

用全屏 modal 阻塞会让用户无法查看上下文（他需要看参数才能决定）。审批应该是一个可并存的卡片/侧栏，允许用户滚动查看完整调用链后再决定。

## 五、边界与代价

中断的实现代价在服务端：要在每个步骤边界检查取消标志，长事务还要能回滚部分副作用。做不到「真中断」时，至少要在 UI 上诚实标注「已请求停止，正在收尾」。

归因数据会增加事件体积，建议只保留聚合值（每步 ms + tokens），不要把原始 payload 全存。

反例：如果产品是单步问答（一问一答，无工具），这套中断/审批是多余的 —— 有「停止生成」就够了。

## 六、动手任务

第一，实现 `runTracker`，写一个脚本模拟「思考 2s → 检索 5s → 生成 1.4s」，输出报告与总耗时。

第二，实现审批流程：`pending` 后 10 秒无人批准自动过期，断言定时器被清理（用 fake timer 或检查 activeHandles）。

第三，把三类错误（配额、超时、网络）分别映射到「原因 + 建议动作」的文案，并写出映射表。

## 七、一句话总结

- 中断是协议能力：前端 abort 只是断流，服务端要能真停。
- 审批两段式：pending 挂住 → 用户批准 → 执行，并且必须能超时。
- 耗时与 token 按步骤归因，既给用户看也给自己排查。
- 错误三层：原始 / 可读原因 / 可执行动作。
- 审批不要用阻塞式全屏 modal，用户需要看上下文才能决策。

---

## 过关验收清单

- [ ] 高危写操作采用非阻塞内联审批卡片，用户审批前可滚动回看上方全部上下文与参数变更 Diff。
- [ ] 点击审批/批准按钮后立刻进入防重提交锁态，避免弱网连点发出两次恢复请求。

---

## 随堂自测与章节导航

- 🎯 本节配套 **4 道随堂自测题**与云端进度打卡：[前往 Haolo Space 交互阅读器作答 ↗](https://haolo.cloud/learn/languages/agent-frontend)
- 🧭 章节导航：[← 上一篇：08 · 工具卡片：JSON Schema 到表单，结果到渲染器](/blog/posts/agent-frontend-roadmap-08-tool-cards-and-schema/) ｜ [路线目录](/blog/agent-frontend-roadmap/) ｜ [下一篇：10 · 画布地基：三层坐标、缩放平移与命中测试 →](/blog/posts/agent-frontend-roadmap-10-canvas-coords-and-hittest/)
