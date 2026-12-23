---
title: "后端 11 · RabbitMQ 如何应对重投与模拟到账"
published: 2026-12-23T21:11:00+08:00
description: "从定时扫描到消费回写，跟踪任务编号并用业务状态消除重复到账消息。"
tags: [项目实战, AI全栈, Java, Spring Boot]
category: AI电商智能客服实战
draft: false
---

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

审批提交后，买家可能短暂看到「退款中」。这段时间发生了两件事。发布器把任务编号交给队列，消费者用编号找到正确的订单。沿着 `Refunds.java` 的两个入口验证。

## 先让任务可以重发

```java
@Bean Queue refundQueue(){return new Queue(NAME,true);}
@Scheduled(fixedDelay=1500)
void publish(){
    var jobs=store.db.queryForList("""
        SELECT job FROM refund_jobs WHERE done=FALSE AND retry_at<=NOW(3)
        ORDER BY retry_at LIMIT 20
        """,String.class);
    for(String id:jobs){
        broker.convertAndSend(NAME,id);
        store.db.update("UPDATE refund_jobs SET retry_at=NOW(3)+INTERVAL 20 SECOND WHERE job=? AND done=FALSE",id);
    }
}
```

服务声明持久队列 care.refund.v1。每轮结束后间隔 1.5 秒再扫描，最多取 20 笔。发布后把下一次检查时间推迟 20 秒。如果消费已完成，带 done 条件的更新不会覆盖它。发送失败的记录仍留在表内，后续轮次可以继续。

## 消费只携带任务号

```java
record Work(String space,String ticket) {}
@RabbitListener(queues=NAME)
public void settle(String id){
    var jobs=store.db.query("SELECT space,ticket FROM refund_jobs WHERE job=? AND done=FALSE",
        (r,n)->new Work(r.getString(1),r.getString(2)),id);
    for(var job:jobs) store.change(job.space(),d->{
        var t=d.ticket(job.ticket());
        if(t.settle(id)) store.db.update("UPDATE refund_jobs SET done=TRUE WHERE job=?",id);
    });
}
```

第一次查找过滤掉已完成任务。两个消费者若同时查到未完成记录，仍需进入 workspace 写锁后做第二次判断。

```java
boolean settle(String expected) {
    if(!"processing".equals(refund)||!job.equals(expected)) return false;
    refund="paid"; mode="closed";
    say("system","模拟退款已到账，金额 ¥"+money(cents)+"。本次服务已结束，欢迎评价。");
    return true;
}
```

只有状态与任务号都匹配才追加到账消息并关闭服务。同一个事务将 done 写为真。哪怕处理完毕后丢了确认，下一次投递也不会再次追加消息。

## 验证两种结果

用新空间提交申请并审批。运行 `docker compose logs --tail 50 app rabbit` 检查连接，再在 MySQL 执行下面的查询。

```sql
SELECT ticket,done,retry_at FROM refund_jobs
ORDER BY retry_at DESC LIMIT 5;
```

处理成功后 done 为 1，买家只有一条到账通知。若持续为 0，先核对 RabbitMQ 是否健康、应用日志是否报告队列连接失败，再核对工单里的任务号。这里的副作用只发生在本地数据库。接真实支付还需渠道幂等请求号、结果查询、对账和人工异常处理，不能根据队列消费成功直接认定钱已退回。

---

[上一篇](/blog/posts/ai-support-be-10-outbox/) · [回到三端实战目录](/blog/ai-support/) · [下一篇](/blog/posts/ai-support-be-12-tests/)
