---
title: "前端 06 · 把退款咨询、明确申请和服务评分分开"
published: 2026-12-23T21:18:00+08:00
description: "实现金额确认弹窗、超期提示、驳回重提与到账后的单次评分。"
tags: [项目实战, AI全栈, React, TypeScript]
category: AI电商智能客服实战
draft: false
---

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

买家说「如果晚到我就退款」，与点击确认申请是不同的动作。在消费者对话底部，查物流和商品咨询会提交一条消息，申请退款只打开弹窗。下面沿着这条交互路径检查每一步。

## 限制入口与提交时机

```tsx
<button
  disabled={disabled || !["none", "rejected"].includes(t.refund)}
  onClick={() => show(true)}
>
  <RotateCcw />
  {["none", "rejected"].includes(t.refund)
    ? "申请退款"
    : labels[t.refund]}
</button>
```

只有 none 和 rejected 允许打开申请。处于待审、处理或已到账时，按钮展示真实状态。即使有资格打开，也要等买家读完商品、规格、金额和服务政策后才能提交。

```tsx
<Modal
  open={modal}
  title="申请模拟退款"
  onCancel={() => show(false)}
  okText="确认申请"
  cancelText="取消"
  confirmLoading={busy}
  okButtonProps={{ disabled: !why.trim() || t.days > d.days }}
  onOk={() => command("apply")}
>
  <Goods t={t} item={p} />
  <p>{t.days > d.days ? "订单已超期，请联系人工客服。" : d.policy}</p>
  <Input.TextArea
    aria-label="退款原因"
    maxLength={160}
    placeholder="请填写退款原因"
    value={why}
    onChange={(e) => reason(e.target.value)}
  />
</Modal>
```

原因最多 160 字，空白或超期时禁用确认。命令提交订单号和原因，金额由后端取值。服务端再读一次当前期限，防止运营刚缩短时间或者另一个页面已申请。错误时保留弹窗供用户核对。

## 到账后才进入本次服务评价

```tsx
{!agent && t.mode === "closed" && (
  <div className="rating">
    {t.rating ? "已评价" : "本次服务满意吗？"}{" "}
    <Rate
      disabled={!!t.rating || busy}
      allowClear={false}
      value={t.rating}
      onChange={(n) => command("rate", n)}
    />
  </div>
)}
```

评分入口属于已关闭的会话。正常人工结束也可以评价。禁止清空与重复提交，成功后从重新获取的快照读取星数。买家之后继续提问会重新开始服务，示例只保存最近一次评分。

## 验收这三个常见误操作

第一，咨询「能否退款」后查看详情，仍应未申请。第二，打开弹窗后取消，客服队列不应增加待审。第三，提交并让客服驳回，核对驳回原因后重新申请。审批通过到消息到账之间不能重新申请。最后换到超期咖啡订单，确认页面引导转人工。

---

[上一篇](/blog/posts/ai-support-fe-05-chat/) · [回到三端实战目录](/blog/ai-support/) · [下一篇](/blog/posts/ai-support-fe-07-queue/)
