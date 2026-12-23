---
title: "前端 09 · 搭建运营总览、订单履约和售后审核"
published: 2026-12-23T21:21:00+08:00
description: "从同一份快照计算待办与评分，让客服和运营复用一套有二次确认的审核组件。"
tags: [项目实战, AI全栈, React, TypeScript]
category: AI电商智能客服实战
draft: false
---

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

管理员今天有几笔申请需要处理？如果直接数售后列表，已经到账与驳回的订单也会算入待办。先在 `ui/src/Admin.tsx` 里确定每张卡片的统计口径，再设计操作入口。

## 从快照派生指标和列表

```tsx
const tickets = d.tickets;
const live = tickets.filter((t) => t.messages.length > 0);
const pending = tickets.filter((t) => t.refund === "pending");
const ratings = tickets.filter((t) => t.rating);
const paid = tickets.filter((t) => t.refund === "paid");
const ordered = (
  tab === 2 ? tickets.filter((t) => t.refund !== "none") : tickets
).filter((t) =>
  (
    t.id +
    d.members.find((m) => m.id === t.buyer)?.name +
    d.products.find((p) => p.id === t.sku)?.name
  ).includes(search.trim()),
);
const totals = [
  ["有消息的会话", live.length],
  ["排队中", live.filter((t) => t.mode === "waiting").length],
  ["待审核", pending.length],
  [
    "平均评分",
    ratings.length
      ? (ratings.reduce((n, t) => n + t.rating, 0) / ratings.length).toFixed(
          1,
        ) + " / 5"
      : "暂无",
  ],
];
```

有消息的会话包括已结束服务，排队只看 waiting，待审核只看 pending。评分用实际打过分的交易作分母。首次加载样本里两笔 5 星、一笔 4 星，平均显示 4.7。搜索只影响表格，顶部总数仍对应整个工作区。

## 发货和审核分两个页面

```tsx
  {tab === 1 &&
    t.stage !== "已签收" &&
    ["none", "rejected"].includes(t.refund) && (
      <Button onClick={() => edit({ op: "ship", id: t.id })}>
        {t.stage === "待发货" ? "模拟发货" : "模拟签收"}
      </Button>
    )}
  {tab === 2 && <Review t={t} busy={busy} act={act} />}
</div>
```

订单管理允许推进一次运输状态。已签收、退款申请中、退款中或已经退款都会移除发货入口。点模拟发货，填写「杭州仓揽件」，成功后消费者应看到新增轨迹与系统通知。

售后审核保留所有曾申请订单，只有 pending 渲染 Review。坐席同样使用这个组件。通过时弹窗列出订单与金额，驳回时让处理者填写说明。

```tsx
<Modal
  open={!!mode}
  title={mode === "approve" ? "确认通过退款" : "说明驳回原因"}
  okText="确认审核"
  cancelText="取消"
  confirmLoading={busy}
  onCancel={() => show("")}
  onOk={async () => {
    try {
      await act({ op: mode, id: t.id, text: reason });
      show("");
      message.success("已提交审核结果");
    } catch (e) {
      message.error((e as Error).message);
    }
  }}
```

## 验证两个操作员看到同一结果

用买家提交一个新申请。管理员和客服各自打开审核弹窗，先在客服端通过，再在管理员端查看。如果页面已刷新，审核按钮会消失；若网络较慢，旧弹窗提交会被后端状态检查拒绝。最后确认列表仍能查到这笔历史记录，待审核数量减一，消费者收到一次模拟到账。

---

[上一篇](/blog/posts/ai-support-fe-08-assist/) · [回到三端实战目录](/blog/ai-support/) · [下一篇](/blog/posts/ai-support-fe-10-policy/)
