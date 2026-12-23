---
title: '前端 02 · 实现自然语言输入和追问'
published: 2026-12-23T18:32:00+08:00
description: '区分独立问题与上下文追问，保留上次成功结果，给失败和重试明确反馈。'
tags: [项目实战, AI全栈, React, TypeScript, ECharts]
category: AI智能数据分析实战
draft: false
---

[智能数据分析实战目录](/blog/ai-bi/) · [在线打开 Prism BI](https://haolo.cloud/ai-bi/) · [下载完整源码和电商 CSV](/blog/ai-bi/source.tar.gz)

一条追问往往只有几个字，例如“只看华东”。前端需要判断这条消息对应哪次成功查询，还要允许用户随时改为独立提问。直接把整段历史拼到下一条问题里会让作用范围难以复核。

## 1. 设计提交过程

打开 `ui/src/main.tsx`。保留当前输入 text、上一次成功结果 active、沿用开关 follow、进度 busy 和错误 error。表单提交前阻止浏览器默认跳转，输入最多 300 字符。

```tsx
async function query(question: string, useParent: boolean) {
  if (!question.trim() || busy) return;
  progress("正在准备分析");
  fail("");
  try {
    const result = await ask(
      source,
      question,
      useParent ? active?.id : undefined,
      progress,
    );
    pick(undefined);
    set(result);
    context(true);
    edit("");
  } catch (e) {
    fail((e as Error).message);
  } finally {
    progress("");
  }
}
```

入口首先排除空白和正在执行的请求。只有 useParent 为真时才传 active.id，后端按店铺和工作区取原计划。收到完整结果才替换旧报告、清空输入并自动启用下一次追问。若接口拒绝查询，保留输入和旧报告，用户可以直接改错。

## 2. 为新问题提供明确入口

表单使用当前 follow 开关，快捷问题固定传 false。用户看完品类占比后点击「订单量趋势」，即使之前只看深圳，也应切回全店的近 30 天订单量。读者可以在浏览器 Network 的请求负载中核对下面的差别。

```json
{"question":"近7天华东各品类销售额"}
```

```json
{"question":"按渠道看退款率","parent":"a792679d-5abe-4bf6-8ba5-5e37a33dacc9"}
```

第二个 UUID 仅示意结构，实际值来自第一次 result 事件。服务端保存的是已经验证过的计划。浏览器没有权限把另一家店的历史编号变成当前上下文。

## 3. 还原历史后允许继续问

```tsx
function open(a: Answer, p?: Pin) {
  pick(p);
  set(a);
  go(0);
  context(Boolean(a.id));
  edit("");
  fail("");
  window.scrollTo(0, 0);
}
```

打开记录要同步恢复提问、报告和上下文开关。首屏概览保存成看板后没有 id，重新打开它就从新问题开始。历史记录有 id，重新打开后可以直接追问。若看板里的原记录已经过期，图仍然能看，关闭沿用开关即可发起新查询。

## 4. 刻意制造一次失败

输入“近 7 天华东销售额趋势”，确认结果后再输入“最近 91 天订单量”。应出现范围错误，上次趋势图仍在。把 91 改为 14 再提交，打开「查看 SQL」应看到华东与 14 天。若此时地区丢失，检查失败时是否过早清空了 active。

---

[前端 01 · 搭建 React 数据分析工作区](/blog/posts/ai-bi-fe-01-state/) · [前端 03 · 在浏览器中解码 POST 事件流](/blog/posts/ai-bi-fe-03-stream/)
