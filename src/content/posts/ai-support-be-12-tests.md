---
title: "后端 12 · 用 JUnit 和端到端脚本验证售后边界"
published: 2026-12-23T21:12:00+08:00
description: "把金额、超期和幂等写进单测，再用真实容器验证消息顺序、角色视图与跨空间隔离。"
tags: [项目实战, AI全栈, Java, Spring Boot]
category: AI电商智能客服实战
draft: false
---

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

一条接口返回成功，只能说明请求被接受。要证明系统按预期完成业务，需要观察工单状态、可见消息、评分以及其他演练空间。这里把快速定位问题和跨服务检查分两层做。

## 直接构造一张工单

打开 `service/src/test/java/cloud/haolo/care/DeskTest.java`。fixture 建立一笔 82923 分、已下单三天的交易。第一组测试刻意传入错误任务编号，再重复一次正确编号。

```java
@Test void approvedJobSettlesOnce(){
    var t=fixture();
    t.apply("物流异常",7);
    assertEquals("waiting",t.mode);
    assertThrows(IllegalArgumentException.class,()->t.apply("再申请",7));
    t.review(true,null);
    assertFalse(t.settle("other"));
    assertTrue(t.settle(t.job));
    assertFalse(t.settle(t.job));
    assertEquals("paid",t.refund);
    assertTrue(t.messages.getLast().text().contains("829.23"));
}
```

第二组先试两天期限，再试三天，检查驳回后能否重新提交。第三组确认消费者无法调用坐席动作。执行 `docker compose build --progress plain app` 时，Dockerfile 的 Maven package 阶段会运行测试。缓存命中时可在本机 JDK 21 和 Maven 环境进入 service 执行 `mvn test`。

## 用真实组件检查最终状态

```js
for (let n = 0; n < 50; n++) {
  t = await ticket();
  if (t.refund === "paid") break;
  await pause(450);
}
assert.equal(t.refund, "paid");
assert.equal(
  t.messages.filter((m) => m.text.includes("模拟退款已到账")).length,
  1,
);
await act("buyer", "rate", { value: 5 });
await act("buyer", "rate", { value: 4 }, 400);
assert.equal((await ticket("admin")).rating, 5);
assert.equal((await ticket("buyer", randomUUID())).refund, "none");
assert.ok(changed > 0);
console.log("PASS 并发审核、RabbitMQ 到账一次、评价与 WebSocket 通知");
```

每次运行创建全新的空间。脚本等到 paid 再数到账消息，给队列留出处理时间。随后买家打分，第二次打分必须被拒绝。管理员读到的值应该是第一次给出的 5 星。换一个 UUID 后订单应该回到初始状态。

## 怎样读失败信息

在源码目录执行 `node smoke.mjs http://127.0.0.1:8798/`，需要 Node 24 和默认演练配置。三组 PASS 分别对应会话权限、异步售后、运营修改。

- 第一组报错先核对是否误开私有模式，或请求前缀没有保留末尾斜杠。
- 已审核却一直读不到 paid，查 refund_jobs 与队列日志。
- 订单成功而文章检索失败，单独查看 pg 容器和知识初始化脚本。

测试还会检查收到 refresh。轮询最终读到正确内容不能替代这项断言，否则反向代理漏配 WebSocket 也可能被忽略。

---

[上一篇](/blog/posts/ai-support-be-11-queue/) · [回到三端实战目录](/blog/ai-support/) · [下一篇](/blog/posts/ai-support-fe-01-shell/)
