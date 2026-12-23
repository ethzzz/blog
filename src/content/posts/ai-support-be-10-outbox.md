---
title: "后端 10 · 让审批与退款任务一起提交"
published: 2026-12-23T21:10:00+08:00
description: "用 MySQL 本地事务记录退款任务，分析重复审批、提交前崩溃和漏发消息三种情况。"
tags: [项目实战, AI全栈, Java, Spring Boot]
category: AI电商智能客服实战
draft: false
---

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

买家点完申请，客服点了通过，管理员也在另一页点了通过。如果两个请求都先从缓存读 pending 再写结果，就有机会产生两笔任务。先让服务端决定谁能完成状态迁移。

## 只把必要动作放进事务

```java
void decide(String space,String id,boolean approve,String reason) {
    change(space,d->{
        Ticket t=d.ticket(id);
        t.review(approve,reason);
        if(approve) db.update("INSERT INTO refund_jobs(job,space,ticket,retry_at) VALUES (?,?,?,NOW(3))",t.job,space,id);
    });
}
```

`change` 已经持有工作区行锁。`review` 要求退款状态仍是 pending。先拿到锁的请求生成任务 UUID 并登记，另一个请求拿到锁后会读到 processing 或 paid，校验失败。没有通过的申请不创建任务。

任务表上的主键只能防止同一个 UUID 重复插入。两个审批本可各生成一个新 UUID，真正阻止这类重复的是锁内的状态检查。任务和业务快照使用同一数据源，任一写入出错都会回滚。

## 用故障时间线检验设计

| 中断位置 | 数据库可见结果 | 恢复方式 |
| --- | --- | --- |
| 插入任务后、快照写回前 | 两者都未提交 | 重新读取待审单 |
| 事务提交后、通知前 | 处理中且有任务 | 页面重新拉取，发布器继续扫描 |
| 入队后、重试时间更新前 | 队列可能重复收到 ID | 消费时核对任务号和状态 |

这就是事务性发件箱的用途。提交后始终能从数据库定位尚待发送的工作，审批接口不需要等待消息中间件响应。

## 复现双人审批

```js
await act("buyer", "apply", { text: "物流延迟" });
await act("buyer", "apply", { text: "重复申请" }, 400);
await act("agent", "reject", { text: "请确认退款方式" });
assert.equal((await ticket()).refund, "rejected");
await act("buyer", "apply", { text: "确认原路退回" });
const approvals = await Promise.allSettled([
  act("admin", "approve"),
  act("agent", "approve"),
]);
assert.equal(approvals.filter((x) => x.status === "fulfilled").length, 1);
assert.match(
  String(approvals.find((x) => x.status === "rejected").reason),
  /已处理或不存在/,
);
```

脚本先拒绝一次再重提，随后并行调用同一个接口。`Promise.allSettled` 保留双方结果。检查失败原因同样重要，网络断开导致的失败不能算并发保护通过。用上一节的 MySQL 客户端执行 `SELECT ticket,done,COUNT(*) FROM refund_jobs GROUP BY space,ticket,done;`，新空间该订单应只出现一笔任务。

---

[上一篇](/blog/posts/ai-support-be-09-agent/) · [回到三端实战目录](/blog/ai-support/) · [下一篇](/blog/posts/ai-support-be-11-queue/)
