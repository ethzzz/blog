---
title: "后端 02 · MySQL 如何保存一间独立演练店铺"
published: 2026-12-23T21:02:00+08:00
description: "搭建工作区快照与退款任务表，跟踪首次写入、行锁、事务回滚和提交后的通知。"
tags: [项目实战, AI全栈, Java, Spring Boot]
category: AI电商智能客服实战
draft: false
---

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

两个人打开公开站，都能看到订单 QJ23454。甲批准了退款，乙还在练习如何拒绝申请。只用订单号查表就会互相干扰。先画出数据边界，再决定哪里加锁。

## 两种数据，两个查询入口

打开 `service/src/main/resources/schema.sql`。MySQL 以工作区 UUID 保存一份有界快照，退款任务单独建表，让定时器能走索引。

```sql
CREATE TABLE IF NOT EXISTS workspaces (
  id CHAR(36) PRIMARY KEY,
  payload JSON NOT NULL,
  updated TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX last_edit(updated)
);
CREATE TABLE IF NOT EXISTS refund_jobs (
  job CHAR(36) PRIMARY KEY,
  space CHAR(36) NOT NULL,
  ticket VARCHAR(32) NOT NULL,
  done BOOLEAN DEFAULT FALSE,
  retry_at DATETIME(3) NOT NULL,
  INDEX pending(done,retry_at),
  FOREIGN KEY(space) REFERENCES workspaces(id) ON DELETE CASCADE
);
```

用户翻页只读自己的快照。发布器关心还没完成且到了重试时间的任务，所以复合索引先放等值条件 done，再放范围条件 retry_at。外键让已结算任务随过期工作区一起清理。

## 第一次读和第一次写

Java 文件位于 `service/src/main/java/cloud/haolo/care`。阅读 `Store.load` 可以看到，没有记录时从打包进来的 seed.json 反序列化。每次读都产生新的对象，后续按角色裁剪不会污染其他访问者。

```java
void change(String space,Consumer<Desk> edit) {
    tx.executeWithoutResult(status->{
        db.update("INSERT INTO workspaces(id,payload) VALUES (?,?) ON DUPLICATE KEY UPDATE id=id",space,seed);
        Desk desk=load(space,true);
        edit.accept(desk);
        desk.revision++;
        try {
            db.update("UPDATE workspaces SET payload=? WHERE id=?",json.writeValueAsString(desk),space);
        } catch(IOException e){throw new IllegalStateException(e);}
    });
    events.refresh(space);
}
```

两位操作员同时提交时，先插入或命中同一主键，再用 `SELECT ... FOR UPDATE` 读取最新版本。第二个请求等第一个提交以后再执行 edit。校验抛出异常会回滚整个事务。通知放在事务模板返回之后，收到信号的页面才能读到刚提交的状态。

## 做一次可观察的写入

用新浏览器访问首页，再发送一条消息。进入本机数据库，观察 revision 和订单数。

```bash
docker compose exec mysql sh -c 'MYSQL_PWD=$MYSQL_PASSWORD mysql -u care care'
```

```sql
SELECT JSON_EXTRACT(payload,'$.revision') AS rev,
       JSON_LENGTH(payload,'$.tickets') AS orders
FROM workspaces ORDER BY updated DESC LIMIT 3;
```

一次提问可能产生买家写入和机器人答复两次修订。订单总数仍应是 24。锁的粒度覆盖整间演练店铺，所以不会把模型等待时间放入事务。若迁移到真实商城，应按会话和订单拆表，按单锁定并分页读取消息。

---

[上一篇](/blog/posts/ai-support-be-01-data/) · [回到三端实战目录](/blog/ai-support/) · [下一篇](/blog/posts/ai-support-be-03-auth/)
