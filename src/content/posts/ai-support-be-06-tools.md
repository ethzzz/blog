---
title: "后端 06 · 给 Spring AI 两个只能读取当前订单的工具"
published: 2026-12-23T21:06:00+08:00
description: "在订单归属通过校验之后构造 Facts，复用同一组事实回答物流与退款咨询。"
tags: [项目实战, AI全栈, Java, Spring Boot]
category: AI电商智能客服实战
draft: false
---

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

消费者在耳机订单里问「请查另一个人的单号」。如果工具暴露一个任填的订单号，即使提示词强调只查本人，也要在每次执行时重新核对授权。这个场景里，界面已经选定了订单，可以把工具参数收窄到零个。

## 将查询范围绑定到对象

在 `Assistant.java` 中构造 Facts。实例随本次请求创建，持有已选票据、商品和当前店铺规则。

```java
public static final class Facts {
    final Desk d;
    final Desk.Ticket t;
    final Desk.Product product;
    Facts(Desk d,Desk.Ticket t){this.d=d;this.t=t;product=d.product(t.sku);}
    @Tool(description="查询当前订单实付、商品型号、状态和最近物流节点，无需订单号")
    public String orderStatus(){
        return product.name()+"（"+product.spec()+"）实付 ¥"+Desk.money(t.cents)+"，"+t.stage+
            "。最近记录："+t.track.getLast()+"。";
    }
    @Tool(description="只读查询当前订单售后条件和退款状态，不能申请或批准退款")
    public String afterSale(){
        String state=switch(t.refund){
            case "paid"->"模拟退款已到账。";
            case "pending"->"已申请，正在等待审核。";
            case "processing"->"已通过审核，正在模拟退款。";
            default->t.days<=d.days?"在 "+d.days+" 天售后期内，可点「申请退款」并确认。":"已超过 "+d.days+" 天售后期限，请转人工核实。";
        };
        return state+d.policy;
    }
}
```

orderStatus 读实付、规格、配送状态和最后一条轨迹。造数时每笔订单至少保留付款节点，保证 getLast 可用。afterSale 优先解释现有的退款状态，只有尚未申请或已驳回才计算期限。模型拿不到审批代码、数据库连接或支付凭证。

## 让本地路径与模型路径共享事实

```java
if(model==null||!d.enabled) {
    boolean shipping=question.matches(".*(物流|配送|发货|快递|送到|到哪|没收到|什么时候到|订单状态|还没到).*");
    boolean refund=question.matches(".*(售后|退货|退款|换货|退钱).*");
    if(shipping||refund)return new Advice((shipping?f.orderStatus():"")+(refund?f.afterSale():"暂时无法保证具体送达时间。"),
        "订单 "+t.id+(refund?" · 售后规则":" · 物流轨迹"));
```

这两个条件可以同时命中。问「耳机还没收到，如果今天不能送到就申请退款」，应先看到上海转运中心，再看到可以申请的期限。规则返回后没有执行任何写款操作。商品资料和知识条目另有分支，试问「耳机保修多久」可以检查是否避开单纯的商品介绍。

## 如何确认权限边界

先在林夏的耳机订单提问，观察返回的实付和商品。切到保温杯后重复，回复应随当前订单变化。然后直接运行 `node smoke.mjs`，脚本还会检查其他买家的申请被拒绝，以及同时命中物流和退款时 refund 仍为 none。

可对照 [Spring AI 的工具调用说明](https://docs.spring.io/spring-ai/reference/api/tools.html) 阅读工具定义和执行两个环节。下一篇只注册这里的两个方法，执行次数与回填内容都由应用控制。

---

[上一篇](/blog/posts/ai-support-be-05-knowledge/) · [回到三端实战目录](/blog/ai-support/) · [下一篇](/blog/posts/ai-support-be-07-model/)
