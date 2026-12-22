---
title: '后端 01 · 搭建 Spring Boot 服务与版本库'
published: 2026-12-22T21:21:00+08:00
description: '用 Compose 拉起三项服务，建立 MySQL 版本表、执行表和 Redis 写入限流，亲手保存第一个版本。'
tags: [项目实战, AI全栈, Java, Spring Boot, MySQL]
category: AI工作流实战
draft: false
---

[AI 工作流实战目录](/blog/ai-workflow/) · [在线演练](https://haolo.cloud/ai-workflow/) · [下载完整源码](/blog/ai-workflow/source.tar.gz)

第一步只做一件事。让同一张流程图保存后还能按版本读回，即使页面刷新或服务重启，也能知道某次运行到底用了哪些配置。先从 Docker 启动顺序入手，再落到 Java 的写入路径。

## 1. 从服务依赖开始

下载本页源码并解压，进入 `ai-workflow`。Compose 为这个项目创建独立网络。MySQL 使用命名卷，Redis 只保存短期计数。应用通过服务名 mysql 和 redis 连接它们。

```bash
docker compose up -d --build --wait
docker compose ps
curl -fsS http://127.0.0.1:8796/api/health
```

看到三个 healthy 和 `"status":"ok"` 后再测试写入。MySQL 的健康检查用业务账号实际执行 `SELECT 1`，Redis 执行 PING。应用的 `depends_on` 对两者都设置 `condition: service_healthy`。如果只等待数据库进程启动，首次创建库的时间可能比 Spring 初始化连接池更长。可对照 [Compose 的启动顺序说明](https://docs.docker.com/compose/how-tos/startup-order/)。

要单独调试 Java，准备 JDK 17、Maven、独立开发库 flowdesk 和本机 Redis，然后在同一终端执行以下命令。这里使用已有的开发账号，密码通过交互输入。Compose 默认没有发布数据库端口。

```bash
cd service
export SPRING_DATASOURCE_URL='jdbc:mysql://127.0.0.1:3306/flowdesk?connectionTimeZone=UTC'
export SPRING_DATASOURCE_USERNAME=flowdesk
read -rs -p 'MySQL password ' SPRING_DATASOURCE_PASSWORD
export SPRING_DATASOURCE_PASSWORD
export SPRING_DATA_REDIS_HOST=127.0.0.1
mvn spring-boot:run
```

独立服务默认监听 8080。`service/pom.xml` 中的 Web 模块接收 JSON，JDBC 执行参数化 SQL，Redis 模块执行脚本，WebSocket 模块发送进度。Java 源码都在 `service/src/main/java/cloud/haolo/flow/`。

## 2. 分开存图和运行

`application.properties` 开启 `spring.sql.init.mode=always`。下面是可重复执行的建表脚本。

```sql
CREATE TABLE IF NOT EXISTS revisions (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  owner CHAR(36) NOT NULL,
  title VARCHAR(60) NOT NULL,
  graph JSON NOT NULL,
  created DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  INDEX revision_owner (owner, id)
);
CREATE TABLE IF NOT EXISTS executions (
  id CHAR(36) PRIMARY KEY,
  owner CHAR(36) NOT NULL,
  revision BIGINT NOT NULL,
  payload TEXT NOT NULL,
  state VARCHAR(16) NOT NULL,
  steps JSON NOT NULL,
  created DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  INDEX run_owner (owner, created),
  FOREIGN KEY (revision) REFERENCES revisions(id) ON DELETE CASCADE
);
```

一条 revisions 可以被多条 executions 引用。坐标和连线放进 graph JSON，查询历史时只查标题、编号和时间。执行表记录原始输入与步骤数组，按工作区和创建时间找最近记录。把状态提到独立列后，重启恢复无需逐条解析 JSON。

在工作台点击「保存版本」。打开数据库客户端核对写入情况，密码由容器内环境提供。

```bash
docker compose exec mysql sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" mysql -u flowdesk flowdesk'
```

```sql
SELECT id, title, JSON_LENGTH(graph, '$.nodes') AS nodes
FROM revisions ORDER BY id DESC LIMIT 3;
SELECT revision, state, JSON_LENGTH(steps) AS steps_count
FROM executions ORDER BY created DESC LIMIT 3;
```

工单模板应有 5 个节点。只保存时第二条查询不会因此多出执行记录。在页面上先后运行两条不同的输入，确认它们的 revision 一致。

## 3. 让每次保存都产生独立的快照

`FlowController.save` 从请求体取得 Workflow，从请求头解析工作区，然后委托给 Repository。

```java
long save(String owner, Workflow graph) {
    graph.layers();
    var keys = new GeneratedKeyHolder();
    db.update(connection -> {
        var insert = connection.prepareStatement(
                "INSERT INTO revisions(owner,title,graph) VALUES (?,?,?)", Statement.RETURN_GENERATED_KEYS);
        insert.setString(1, owner);
        insert.setString(2, graph.name());
        insert.setString(3, encode(graph));
        return insert;
    }, keys);
    return Objects.requireNonNull(keys.getKey()).longValue();
}
```

这里先校验，再插入，最后返回数据库生成的主键。不要用 `SELECT MAX(id)` 猜刚写入的编号，并发保存时可能读到其他人的记录。编号全局递增，出现间隔很正常。

读取时同时使用工作区和版本号。把总览脚本中的 owner 换成新的 UUID 来读旧版本，会得到 404。

```java
Workflow graph(String owner, long id) {
    return db.query("SELECT graph FROM revisions WHERE owner=? AND id=?",
            (rs, index) -> decode(rs.getString(1), Workflow.class), owner, id)
            .stream().findFirst().orElseThrow(Repository::missing);
}
```

## 4. 用 Redis 限制写入频率

如果用户连续点运行，保存版本和创建运行都会占用资源。`FlowController` 把两类 POST 计入同一窗口。

```java
private static final DefaultRedisScript<Long> LIMIT = new DefaultRedisScript<>("""
    local hits = redis.call('INCR', KEYS[1])
    if hits == 1 then redis.call('EXPIRE', KEYS[1], 60) end
    return hits
    """, Long.class);
```

第一次写入同时设置 60 秒过期，后续命中只累加。把两步放进同一个脚本，避免应用在计数与设置过期之间退出。每个工作区窗口内第 61 次写入返回 429。读取详情不消耗这个额度。工作区可由客户端生成，因此面向公网大流量时还要在入口做整体容量控制。

**排错练习**。若健康接口正常但保存失败，先看 `docker compose logs --tail 80 app`，再检查 Redis 和数据库状态。健康接口能说明应用在响应，但写请求还要经过 Redis 和 SQL。若修改了 .env 里的数据库密码，已有数据卷里的用户密码仍需同步修改，保留数据卷再排查。

---

[00 · AI 工作流自动化平台，从一条工单到可回放的流程](/blog/posts/ai-workflow-00-overview/) · [后端 02 · 把画布编译成可执行的 DAG](/blog/posts/ai-workflow-be-02-dag/)
