---
title: "前端 07 · 让人工队列重排时仍选中当前买家"
published: 2026-12-23T21:19:00+08:00
description: "实现多条件排序、搜索和状态筛选，修复坐席接管后对话跳到其他订单的问题。"
tags: [项目实战, AI全栈, React, TypeScript]
category: AI电商智能客服实战
draft: false
---

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

在排队中列表选第二位买家。接管成功后，这条记录离开当前筛选范围。如果始终渲染列表第一条，客服刚准备发出的回复就可能落在另一位买家的窗口。这个问题在三端联调时很容易复现。

## 区分全量队列和筛选结果

```tsx
const rows = d.tickets.filter(
  (t) => !agent || t.messages.length || t.mode !== "bot",
);
const ranked = agent
  ? [...rows].sort(
      (a, b) =>
        Number(b.refund === "pending") - Number(a.refund === "pending") ||
        Number(b.mode === "waiting") - Number(a.mode === "waiting") ||
        (b.messages.at(-1)?.at || "").localeCompare(
          a.messages.at(-1)?.at || "",
        ),
    )
  : rows;
const filtered = ranked.filter(
  (t) =>
    (filter === "全部" ||
      labels[t.mode] === filter ||
      labels[t.refund] === filter) &&
    (t.id + d.members.find((m) => m.id === t.buyer)?.name).includes(
      search.trim(),
    ),
);
```

工作台只列出有消息或已进入特殊接待状态的工单。先看待审核，再看等待人工，最后按最后消息时间降序。拷贝数组后再排序，保留消费者看到的原有顺序。名称和订单号都能参与搜索，退款状态和会话状态都能作为筛选条件。

## 用稳定的订单号保留焦点

```tsx
// Keep the active order when another conversation moves up the queue.
const t = ranked.find((x) => x.id === id) || filtered[0];
const active = t?.id;
const inQueue = filtered.some((x) => x.id === active);
useEffect(() => {
  if (active && active !== id) pick(active);
  if (active && !inQueue) choose("全部");
}, [active, id, inQueue]);
```

首次进入页面先从过滤结果拿到一条，随后记下订单号。后台推送以后优先从完整队列找回它。若刚接管导致它离开原有筛选，自动切回全部。用户主动输入搜索词或点击分类时则清空选择，让新结果接管显示。两种变化需要不同处理。

## 对照真实操作验证

1. 新工作区点「排队中」，选徐南的 QJ23767，记录商品为晨露保湿乳。
2. 点击接管。状态改成人工接待，队列回到全部，标题与右侧详情仍为 QJ23767。
3. 在另一页发起新的申请，让待审单排到前面，当前客户应保持不变。
4. 主动搜 QJ23262，应切换到另一笔订单。清空搜索，再试不存在的单号，确认有空状态。

切换到不同订单时，消息和详情分别用订单号作为 key，上一位客户的草稿和备注编辑状态不会跟过来。

---

[上一篇](/blog/posts/ai-support-fe-06-refund/) · [回到三端实战目录](/blog/ai-support/) · [下一篇](/blog/posts/ai-support-fe-08-assist/)
