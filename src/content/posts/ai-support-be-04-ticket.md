---
title: "后端 04 · 把会话流转和退款进度拆成两组状态"
published: 2026-12-23T21:04:00+08:00
description: "在 Java Ticket 上实现申请、驳回、重提与评价条件，避免把客服接入当成审批。"
tags: [项目实战, AI全栈, Java, Spring Boot]
category: AI电商智能客服实战
draft: false
---

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

一笔运输中的订单可以同时处于人工接待和待审核。用一个 status 描述三件事，客服一接入就容易抹掉买家的申请。打开 `Desk.Ticket`，先给每个字段指定唯一的问题。

| 字段 | 回答的问题 | 示例 |
| --- | --- | --- |
| stage | 商品走到哪里 | 运输中 |
| mode | 现在由谁接待 | bot、waiting、human、closed |
| refund | 钱款处理到哪一步 | none、pending、processing、paid、rejected |

## 买家明确确认后创建申请

```java
boolean activeRefund() { return "pending".equals(refund)||"processing".equals(refund); }
void handoff() {
    if(!mode.equals("human")&&!mode.equals("waiting")){
        mode="waiting";
        say("system","已转入人工队列，客服接入后会在这里回复。");
    }
}
void apply(String why,int window) {
    check(refund.equals("none")||refund.equals("rejected"),"该订单已申请或已退款");
    check(days<=window,"已超出当前售后期限，请联系人工客服");
    reason=clean(why,160); decision=""; rating=0; refund="pending";
    handoff();
    say("system","已确认申请全额退款，等待审核。申请原因："+reason);
}
```

天数恰好等于规则仍允许申请。空理由、重复提交、已到账三种情况都不能创建新任务。人工正在接待时，handoff 保持原会话，否则进入队列。系统消息保存了买家当时给出的原因。

## 驳回和通过的差异

```java
void review(boolean approve,String text) {
    check(refund.equals("pending"),"申请已处理或不存在");
    if(approve){
        refund="processing"; job=UUID.randomUUID().toString(); decision="审核通过";
        say("system","退款已获批准，正在模拟原路退回。");
    } else {
        decision=clean(text,160); refund="rejected";
        say("system","暂未通过退款审核。原因："+decision);
    }
}
```

通过只分配任务号并进入 processing。驳回必须给买家一条可执行的反馈。再次申请时 decision 被清空，旧消息仍可回看。客服关闭或交回机器人之前要检查 activeRefund，防止尚未处理的单子从队列里消失。

## 复演一个边界条件

1. 在管理后台把期限设为 2 天。林夏的三天订单会提示超期。
2. 调到 3 天，申请并填写「尺寸不合适」。管理员驳回，写「请说明是否拆封」。
3. 买家补充「未拆封」重新申请。应看到新原因和待审核，不能沿用上次判断。
4. 通过后等到账再评价。`Api.action` 只允许已结束、未评价的服务提交 1 到 5 星。

如果聊天里说「帮我退」就创建了申请，检查是否误把聊天意图接到了 apply。这个项目把聊天和明确提交拆成两个 HTTP 入口。

---

[上一篇](/blog/posts/ai-support-be-03-auth/) · [回到三端实战目录](/blog/ai-support/) · [下一篇](/blog/posts/ai-support-be-05-knowledge/)
