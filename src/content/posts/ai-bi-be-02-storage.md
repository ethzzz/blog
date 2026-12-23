---
title: '后端 02 · 初始化 MySQL 和 PostgreSQL'
published: 2026-12-23T18:22:00+08:00
description: '用 Compose 挂载 CSV、初始化表和索引，分开查询账户与元数据账户，验证只读权限。'
tags: [项目实战, AI全栈, Java, Spring AI, 数据分析]
category: AI智能数据分析实战
draft: false
---

[智能数据分析实战目录](/blog/ai-bi/) · [在线打开 Prism BI](https://haolo.cloud/ai-bi/) · [下载完整源码和电商 CSV](/blog/ai-bi/source.tar.gz)

打开源码根目录的 compose.yaml。两个业务库都提供一张叫 sales 的表，字段一致。这样同一份查询模板能在不同数据库上复用。仪表盘状态和审计只写 PostgreSQL，由单独的账户负责。

## 1. MySQL 初始化顺序

先看 `data/mysql.sql`。

```sql
USE mart;
CREATE TABLE sales (
 id BIGINT PRIMARY KEY, paid_day DATE NOT NULL, region VARCHAR(16) NOT NULL,
 city VARCHAR(16) NOT NULL, category VARCHAR(16) NOT NULL, channel VARCHAR(16) NOT NULL,
 amount_cents INT NOT NULL, refunded SMALLINT NOT NULL, INDEX ix_day(paid_day)
);
LOAD DATA INFILE '/var/lib/mysql-files/mall.csv' INTO TABLE sales
 CHARACTER SET utf8mb4 FIELDS TERMINATED BY ',' LINES TERMINATED BY '\n' IGNORE 1 LINES;
REVOKE ALL PRIVILEGES ON mart.* FROM 'analyst'@'%';
GRANT SELECT ON mart.sales TO 'analyst'@'%';
```

MySQL 官方镜像先创建业务库与 analyst 账户，再按文件名顺序执行初始化文件。项目把 CSV 以只读方式挂在 /sample 下，`data/import.sh` 由 00.sh 入口调用，将 CSV 复制进服务器允许读取的目录，随后 01.sql 执行 LOAD DATA。若直接把只读文件挂到镜像会调整属主的目录里，启动阶段可能报 Read-only file system。

显式指定 utf8mb4，跳过表头，最后撤销默认业务库权限，只为 analyst 授予 sales 查询权。这里的查询账号用于应用，不承担建表任务。

## 2. PostgreSQL 的表与角色

```sql
\getenv reader READER_PASS
\getenv appkey META_PASS
CREATE EXTENSION IF NOT EXISTS vector;
CREATE ROLE analyst LOGIN PASSWORD :'reader';
CREATE ROLE prism LOGIN PASSWORD :'appkey';
CREATE TABLE sales (
 id bigint PRIMARY KEY, paid_day date NOT NULL, region text NOT NULL, city text NOT NULL,
 category text NOT NULL, channel text NOT NULL, amount_cents int NOT NULL, refunded smallint NOT NULL
);
COPY sales FROM '/sample/outlet.csv' WITH (FORMAT csv,HEADER true);
CREATE INDEX ix_day ON sales(paid_day);
GRANT SELECT ON sales TO analyst;
CREATE TABLE dictionary (id text PRIMARY KEY, description text NOT NULL, embedding vector(256) NOT NULL);
CREATE TABLE audit (id uuid PRIMARY KEY, owner uuid NOT NULL, source text NOT NULL,
 question text NOT NULL, plan jsonb, state text NOT NULL, elapsed bigint NOT NULL,
 created timestamptz DEFAULT now());
CREATE INDEX audit_recent ON audit(owner,created DESC);
CREATE TABLE digest (source text PRIMARY KEY, report jsonb NOT NULL, generated timestamptz NOT NULL);
GRANT SELECT,INSERT,UPDATE,DELETE ON dictionary,audit,digest TO prism;
```

COPY 使用服务端路径。psql 的 getenv 从容器环境读取凭据，SQL 文件里无需写真实密码。analyst 只能读取业务表。prism 维护向量字典、问数记录和日报。按工作区和创建时间建组合索引，历史列表可以从最近记录向前读。

## 3. 实际检查数据

```bash
docker compose up -d --wait mysql pg redis
docker compose exec mysql sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" mysql -u analyst mart -e "SHOW GRANTS; SELECT COUNT(*), MIN(paid_day), MAX(paid_day) FROM sales"'
docker compose exec pg sh -c 'PGPASSWORD="$READER_PASS" psql -h 127.0.0.1 -U analyst -d prism -c "SELECT COUNT(*), MIN(paid_day), MAX(paid_day) FROM sales"'
```

应分别返回 24,010 和 13,940，首末日期相同。检查 MySQL 的授权输出，确认销售表权限为 SELECT。再用 PostgreSQL 的 analyst 连接读取 dictionary，应提示权限不足。

## 4. 区分首次初始化和日常重启

两个数据库只在空卷时执行初始化脚本。修改 CSV 后重启服务不会重新导入。需要对照环境时用 `BI_PORT=18798 docker compose -p prism-review up -d --build --wait`。如果健康检查失败，先看 `docker compose logs --tail 60 mysql pg`，分别检查文件挂载、表头与角色是否已创建。

---

[后端 01 · 用固定种子构造两家店铺的订单](/blog/posts/ai-bi-be-01-seed/) · [后端 03 · 用 Java 21 管理多数据源](/blog/posts/ai-bi-be-03-sources/)
