# Java 路线 · 从任务服务到工单

实验包提供可独立打开的工程。每次先在自己的分支里做一道变更，再对照下一份工程。每个项目使用独立数据库。下列命令在解压后的 `java-roadmap-labs` 根目录用 Bash 或 Git Bash 执行，使用 JDK 21、Maven 3.9、Docker Compose v2 和 Node.js 22。首次运行 Maven 需要下载依赖。

## 先准备本地数据库

```bash
java -version
mvn -v
node setup.mjs
set -a
source .env
set +a
docker compose up -d --wait mysql redis
```

MySQL 在本机 13306，Redis 在 16379。只在本地实验环境使用 `dev`，登录口令见第 17 章。数据库卷会保留数据和原口令。`.env` 与卷配套保存，别把它提交到自己的项目。

## 逐章运行

| 章节 | 在根目录执行 | 核对 |
| --- | --- | --- |
| 第 13 章 | `DB_URL=jdbc:mysql://127.0.0.1:13306/taskcenter mvn -f task-center/pom.xml test` | 先验证空标题和更新失败回滚 |
| 第 14 章 | `javac -encoding UTF-8 -d labs/13-proxy/out labs/13-proxy/src/com/demo/taskcenter/lab13/*.java`，再 `java -cp labs/13-proxy/out com.demo.taskcenter.lab13.Demo` | 两次任务都回滚，只有跨代理的独立事务保留日志 |
| 第 15 章 | `mvn -f task-mvc/pom.xml verify` | `TaskMvcIT` 断言 40000、201、traceId 和读回 |
| 第 16 章 | `docker compose exec -T mysql sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" mysql -udemo' < plan.sql` | 临时表生成十万行，对比加索引前后两组 EXPLAIN 的 key、rows 和 Extra，断开连接自动清理 |
| 第 17–19 章 | `SPRING_PROFILES_ACTIVE=dev mvn -f task-api/pom.xml verify` | `TaskQueryTest`、`TaskCacheServiceTest` 和 `TaskApiIT`，查看 target/surefire-reports 与 target/failsafe-reports |
| 第 20 章 | `docker compose up -d --build --wait task-api`，再 `node check.mjs tasks` | 宿主机 18081，登录、越权、导出和完成任务 |
| 第 21 章 | `SPRING_PROFILES_ACTIVE=dev mvn -f workorder/pom.xml verify`，再 `docker compose up -d --build --wait workorder`，最后 `node check.mjs orders` | 宿主机 18082，单测、MVC 切片、通知失败回滚和多用户抢单 |

第 15 章也可以 `mvn -f task-mvc/pom.xml spring-boot:run` 启动后在 8081 手动调试。第 17–20 章共用已集成权限、缓存和导出的 `task-api`。先读控制器与服务，再看缓存和导出包。第 21 章的 `workorder` 复用认证与错误处理，从自己的 V1 建表，使用 JdbcTemplate 和 JdbcClient 实现仓储。两个后端的启动类都叫 `TaskApplication`。本机启动时选一个工程运行，端口默认为 8081。容器运行时以表格中的映射端口为准。

## 一次回退演练

先按表格构建并验证 v1。保存一张工单的编号。修改一处可观察的行为并重新执行 `mvn verify`。下面以工单为例，回退只换镜像，保留数据库。使用不同标签，确认新版迁移兼容旧代码。

```bash
LAB_TAG=v2 docker compose up -d --build --wait workorder
node check.mjs orders
LAB_TAG=v1 docker compose up -d --no-build --wait workorder
node check.mjs orders
docker compose exec -T mysql sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" mysql -udemo workorder -e "SELECT MAX(version) FROM flyway_schema_history; SELECT id,status,version FROM work_order ORDER BY id LIMIT 10"'
```

验证旧工单仍可读。查看失败日志用 `docker compose logs --tail 80 workorder`。结束时执行 `docker compose --profile tasks --profile orders down`，下次从加载 `.env` 开始。

## 独立改一次需求

1. 给任务列表加优先级过滤。让查询结果与总数使用同一个条件，验证另一个账号的同名任务不可见。
2. 为工单增加退回原因。先写「空原因被拒，版本和审计不变」的测试，再补字段、迁移与页面契约。保留兼容旧客户端的方案。
3. 交付时附上复现命令、预期、实测结果和一次失败后的修复说明。然后关闭参考工程，进入第 22 篇设备借还挑战。
