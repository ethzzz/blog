---
title: '前端 07 · 保存看板、回查历史与打开日报'
published: 2026-12-23T18:37:00+08:00
description: '实现三种不同生命周期的报告入口，验证跨店铺隔离与快照恢复。'
tags: [项目实战, AI全栈, React, TypeScript, ECharts]
category: AI智能数据分析实战
draft: false
---

[智能数据分析实战目录](/blog/ai-bi/) · [在线打开 Prism BI](https://haolo.cloud/ai-bi/) · [下载完整源码和电商 CSV](/blog/ai-bi/source.tar.gz)

业务同事可能希望保留上周会议时的图，也可能想按同一条件重新取最新数据。前者需要冻结结果，后者应当保存计划。Prism BI 把这两种操作分开，并额外提供定时生成的日报。

## 1. 用 Zustand 保存本机快照

`ui/src/api.ts` 实现选择店铺、写入看板和移除卡片。每条 Pin 同时保存店铺、图形种类和完整 Answer。

```ts
export type Pin = { source: string; key: string; answer: Answer; chart: Chart };
export const shops: Record<string, string> = {
  mall: "星河旗舰店",
  outlet: "云集专营店",
};
type Store = {
  source: string;
  pins: Pin[];
  select: (source: string) => void;
  save: (p: Pin) => void;
  remove: (key: string) => void;
};
export const useStore = create<Store>()(
  persist(
    (set) => ({
      source: "mall",
      pins: [],
      select: (source) => set({ source }),
      save: (p) =>
        set((s) => ({
          pins: [p, ...s.pins.filter((i) => i.key !== p.key)].slice(0, 12),
        })),
      remove: (key) =>
        set((s) => ({ pins: s.pins.filter((p) => p.key !== key) })),
    }),
    { name: "prism.workspace.v1" },
  ),
);
```

保存时用店铺加序列化计划组成键，同键更新并移到最前。两家店共用 12 张上限，展示时只筛出当前店铺。浏览器刷新可以恢复，清除本地站点数据则会丢失。存储中含问题和聚合结果，因此公共演练只使用模拟材料。

## 2. 从历史记录重新执行

打开 `main.tsx`。历史页只取工作区最近 40 条摘要，包含时间、问题、耗时与结果状态。点击成功记录才加载报告。

```tsx
async function replay(row: History) {
  progress("读取历史");
  fail("");
  try {
    open({
      question: row.question,
      id: row.id,
      report: await api<Report>("history/" + row.id, source),
    });
  } catch (e) {
    fail((e as Error).message);
  } finally {
    progress("");
  }
}
```

后端用 owner、source 和 id 找回计划，然后调用 Analysis.run。查询可能命中五分钟缓存。这个动作不会再次向模型发送原问题。若数据变化，重新查询结果可能与本地快照不同。未完成的记录没有合法计划，因此不展示“打开分析”。

## 3. 展示每日经营报告

进入「经营日报」触发 daily 请求。接口返回 generated 和序列化的 report，前端解析一次，交给同一个 Result 组件。每日任务按北京时间 08:00 执行，应用启动也会刷新。画面上同时显示生成时间和支付日期，避免把最新生成的样本日报当成当天真实交易。

## 4. 用两家店验收隔离

1. 在旗舰店问“各品类销售额占比”，保存饼图。
2. 切到专营店，检查历史与看板看不到旗舰店记录。
3. 返回旗舰店，刷新页面后打开刚保存的图，核对占比和日期。
4. 从查询历史打开同一条记录，继续问“只看直播渠道”，保存的第一张图应保持不变。

若本地看板还在但追问失败，先检查是否已经超过七天的历史保留窗口。可以关闭沿用上次条件并重新描述需求。

---

[前端 06 · 对照分组表、SQL 和指标字典](/blog/posts/ai-bi-fe-06-evidence/) · [前端 08 · 导出 Excel、打印 PDF 和适配手机](/blog/posts/ai-bi-fe-08-export/)
