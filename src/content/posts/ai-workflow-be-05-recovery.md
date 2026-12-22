---
title: '后端 05 · 保存执行现场，推送进度与失败续跑'
published: 2026-12-22T21:25:00+08:00
description: '把每层步骤写入 MySQL，通过 WebSocket 通知页面，演练失败、服务重启和子路径部署。'
tags: [项目实战, AI全栈, Java, Spring Boot, MySQL]
category: AI工作流实战
draft: false
---

[AI 工作流实战目录](/blog/ai-workflow/) · [在线演练](https://haolo.cloud/ai-workflow/) · [下载完整源码](/blog/ai-workflow/source.tar.gz)

让 HTTP 查时限成功、逐行处理失败，然后点一次“从原输入续跑”。怎样证明查询没有再执行？先看服务端在什么时候保存结果，再检查新运行如何复用步骤。最后把状态变化接到浏览器。

## 1. 用一条更新写入完整步骤

```java
void create(String owner, String id, long version, String input) {
    db.update("""
        INSERT INTO executions(id,owner,revision,payload,state,steps)
        VALUES (?,?,?,?,'running','[]')
        """, id, owner, version, input);
}

void update(String owner, String id, String state, Collection<Step> steps) {
    db.update("UPDATE executions SET state=?,steps=? WHERE id=? AND owner=?", state, encode(steps), id, owner);
    events.changed(owner, id);
}
```

创建运行时先写入原输入和空步骤数组，再调度任务。每层开始时，执行器把待执行的节点标为 running。整层结束后，统一保存已完成、已跳过或失败的步骤。如果有一个失败，保留同层其他节点的成功结果并停止后续调度。

数据库更新完成后才调用 changed，浏览器收到通知就可以重新查询。对于最多 30 个节点的小图，整份 JSON 便于还原。大型流程可以把步骤单独建表，以减少重复写入。

## 2. 续跑生成新的运行编号

```java
String start(String owner, Start request) {
    check(request.input() != null && !request.input().isBlank() && request.input().length() <= 2000,
            "请提供 1 至 2000 字的运行输入");
    Workflow graph = store.graph(owner, request.version());
    var layers = graph.layers();
    Map<String, Step> done = new LinkedHashMap<>();
    if (request.resume() != null && !request.resume().isBlank()) {
        Run previous = store.run(owner, request.resume());
        check(previous.version() == request.version() && previous.input().equals(request.input())
                && Set.of("failed", "interrupted").contains(previous.state()), "续跑需要原版本、原输入和失败记录");
        previous.steps().stream().filter(s -> Set.of("ok", "skipped").contains(s.state()))
                .forEach(s -> done.put(s.id(), s));
    }
```

原记录继续保留。新任务先把可复用步骤放进 done，分层时跳过已有记录。已经确定的 skipped 同样保留，防止本来未激活的支路意外执行。

在并行模板粘贴 21 行短文本触发失败。展开成功的 HTTP 步骤，记下输出、耗时和尝试次数，再点“从原输入续跑”。两次运行编号不同，HTTP 步骤保持原值，逐行处理仍会失败，因为输入没有变。要修正内容就删掉一行并发起普通运行。要复现真正的临时故障恢复，可先让私有查询服务连续返回两次 503，修复服务后再用原输入续跑。

有一段时间无法通过本地快照消除。外部请求可能已经成功，但进程还未保存整层结果就退出了。此时续跑可能再次发送请求。当前内置操作只查询数据，接入发券、派单等写操作时，需要下游使用稳定的业务幂等键。

## 3. 把 WebSocket 用作变化通知

`Events.java` 使用 [Spring WebSocket](https://docs.spring.io/spring-framework/reference/web/websocket/server.html) 的文本处理器。客户端连接 `/api/events` 后，首帧发送工作区 UUID。会话和工作区的映射保存在当前进程。

```java

// Notifications contain only a run ID. The HTTP endpoint checks ownership again.
void changed(String owner, String id) {
    clients.forEach((session, workspace) -> {
        if (!workspace.equals(owner)) return;
        try {
            synchronized (session) {
                session.sendMessage(new TextMessage(id));
            }
        } catch (IOException | IllegalStateException disconnected) {
            clients.remove(session);
        }
    });
}
```

消息内容只有运行编号。浏览器通过带工作区和私有访问头的 HTTP 查询获取步骤。同步发送避免多个调度线程同时写入同一会话。客户端断开后清除引用，错过通知也能重新读取 MySQL 快照。

## 4. 验证服务重启

在自己的测试环境把查询服务设置为延迟数秒返回。启动流程，在 HTTP 节点运行时从另一个终端执行 `docker compose restart app`，等健康检查恢复后再打开历史。

```java
Repository(JdbcTemplate db, ObjectMapper json, Events events) {
    this.db = db;
    this.json = json;
    this.events = events;
    // Single application instance. Finished layers survive a restart.
    db.update("UPDATE executions SET state='interrupted' WHERE state='running'");
}
```

如果进程在写入终态之前退出，启动逻辑会将遗留的 running 改为 interrupted，可以从最后落盘的步骤继续。若流程已经执行完，历史仍是 success。**这个恢复策略只适用于单实例**。多副本部署还需要任务归属、租约和跨实例消息分发，否则一个副本启动可能误改另一个副本的任务。

## 5. 从本地切到站点子路径

先执行 `node smoke.mjs`，确认分支、图校验、跨工作区查询、并行汇合、续跑与通知都通过。源码里的 `ops/nginx.conf` 可引入已有 HTTPS server 块。它做了以下处理。

- 将没有尾斜线的地址重定向到 `/ai-workflow/`，让相对资源与 API 地址稳定。
- 通过 `proxy_pass http://127.0.0.1:8796/;` 去掉路径前缀，保留 Host 并传递协议。
- 转发 Upgrade 与 Connection，允许浏览器从 HTTPS 页面建立 WSS 连接。

站点配置用 `nginx -t` 校验后再平滑重载。对默认演练模式运行下列回归脚本。若页面有结果但脚本报告未收到事件，说明轮询可能掩盖了 WebSocket 代理问题，应先检查握手和路径。

```bash
node smoke.mjs https://haolo.cloud/ai-workflow/
```

最后检查保留策略。服务启动一分钟后开始定期清理，随后每小时处理约七天前的数据。仍被近期运行引用的版本会保留更久。这个时间窗口适合演练，需要长期追踪的业务应先设计归档。

---

[后端 04 · 接入大模型和 HTTP 服务](/blog/posts/ai-workflow-be-04-connectors/) · [前端 01 · 用 React 和 TypeScript 建立画布模型](/blog/posts/ai-workflow-fe-01-model/)
