---
title: '前端 03 · 在浏览器中解码 POST 事件流'
published: 2026-12-23T18:33:00+08:00
description: '用 Fetch 和 TextDecoderStream 处理中文跨包、多个事件、错误响应与连接结束。'
tags: [项目实战, AI全栈, React, TypeScript, ECharts]
category: AI智能数据分析实战
draft: false
---

[智能数据分析实战目录](/blog/ai-bi/) · [在线打开 Prism BI](https://haolo.cloud/ai-bi/) · [下载完整源码和电商 CSV](/blog/ai-bi/source.tar.gz)

服务端返回 HTTP 200 后，页面仍可能收到“计划超出范围”。这是因为 SSE 连接已经建立，后续业务结果通过命名事件传输。前端需要同时识别 HTTP 错误和事件错误。

## 1. 先看报文

在源码根目录用 Bash 发起请求。curl 的 -N 关闭本地缓冲，方便观察进度。

```bash
wid=$(node -p 'crypto.randomUUID()')
curl -N 'http://127.0.0.1:8797/api/ask?source=mall' \
  -H "X-Workspace: $wid" -H 'Content-Type: application/json' \
  -d '{"question":"近7天各渠道订单量"}'
```

每个事件包含 event 与 data 行，空行表示结束。正常路径是多个 progress，最后一条 result 携带 JSON。改为“近 91 天订单量”，在默认规则实例中会看到 problem。

## 2. 发出带请求体的事件流请求

原生 EventSource 的构造参数不能直接表达这里的 POST 请求体与自定义工作区请求头。`ui/src/api.ts` 改用 fetch，先通过 check 检查响应状态，再把字节流交给 TextDecoderStream。

```ts
export async function ask(
  source: string,
  question: string,
  parent: string | undefined,
  progress: (s: string) => void,
): Promise<Answer> {
  const r = await check(
    await fetch(url("ask", source), {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ question, parent }),
      signal: AbortSignal.timeout(65000),
    }),
  );
  const reader = r.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
```

请求从 document.baseURI 计算相对地址，开发环境与线上子目录复用一套代码。超时比服务端的 60 秒多留五秒，便于接收最后的错误消息。

## 3. 用残留缓冲处理半帧

```ts
    for (;;) {
      const { done, value } = await reader.read();
      buffer = (buffer + (value || "")).replace(/\r\n/g, "\n");
      const frames = buffer.split("\n\n");
      buffer = frames.pop()!;
      for (const frame of frames) {
        const lines = frame.split("\n");
        const type = lines
          .find((l) => l.startsWith("event:"))
          ?.slice(6)
          .trim();
        const data = lines
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trimStart())
          .join("\n");
        if (type === "progress") progress(data);
        if (type === "problem") throw Error(data);
        if (type === "result") return { ...JSON.parse(data), question };
      }
      if (done) throw Error("未收到完整结果，请查看查询历史");
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
```

网络读取的边界与事件边界无关。一块数据可能只有汉字的部分字节，也可能打包了三条完整事件。文本解码器负责前一种情况。解码后把新文本追加到 buffer，统一换行，再按空行拆分。取出末尾未完成的片段，等待下一次 read。

progress 更新阶段文案，result 解析后立即返回，problem 抛出错误。若服务端已关闭但没有 result，不能把上次报告当作本次结果。finally 中取消读取，避免页面完成后继续占用连接。

## 4. 区分代理缓冲与前端解析问题

在本机直接访问 8797，再用公开地址重复同一条命令。若直连能够逐条收到事件，而代理延迟到最后才显示，检查 Nginx 的 proxy_buffering。若 curl 两边都正常但页面一直转圈，在开发工具中查看最后一个事件的 data 是否完整。模拟数据查询很快，React 可能合并多次状态更新，不保证每条进度文案都在屏幕上停留。

---

[前端 02 · 实现自然语言输入和追问](/blog/posts/ai-bi-fe-02-question/) · [前端 04 · ECharts 趋势、对比和占比图](/blog/posts/ai-bi-fe-04-charts/)
