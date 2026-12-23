---
title: '后端 03 · 用 Java 21 管理多数据源'
published: 2026-12-23T18:23:00+08:00
description: '配置 HikariCP 连接池，从支付日和真实列值构建目录，实现按店铺路由和超时控制。'
tags: [项目实战, AI全栈, Java, Spring AI, 数据分析]
category: AI智能数据分析实战
draft: false
---

[智能数据分析实战目录](/blog/ai-bi/) · [在线打开 Prism BI](https://haolo.cloud/ai-bi/) · [下载完整源码和电商 CSV](/blog/ai-bi/source.tar.gz)

在界面切换店铺时，浏览器只发送 mall 或 outlet。真正的连接地址来自后端配置。这个边界可以让两家店使用完全不同的数据库，又能复用同一组接口。

## 1. 为三种职责建池

进入 `service/src/main/java/cloud/haolo/bi`。Prism 关闭默认单数据源自动配置，Catalog 手动构建元数据池和两个只读查询池。下面是初始化入口。

```java
final List<HikariDataSource> pools = new ArrayList<>();

Catalog(Environment env) {
    String pg="jdbc:postgresql://pg:5432/prism";
    String my="jdbc:mysql://mysql:3306/mart?allowPublicKeyRetrieval=true&sslMode=DISABLED&characterEncoding=UTF-8";
    meta=pool(pg,"prism",env.getRequiredProperty("META_PASS"));
    String pass=env.getRequiredProperty("READER_PASS");
    shops=Map.of("mall",pool(my,"analyst",pass),"outlet",pool(pg,"analyst",pass));
    shops.forEach((key,jdbc)->{
        anchors.put(key,jdbc.queryForObject("SELECT max(paid_day) FROM sales",LocalDate.class));
        Map<String,List<String>> values=new TreeMap<>();
        for(String dim:List.of("region","city","category","channel")) {
            values.put(dim,jdbc.queryForList("SELECT DISTINCT "+dim+" FROM sales ORDER BY "+dim,String.class));
        }
        filters.put(key,values);
    });
    TERMS.forEach((id,term)->meta.update("""
        INSERT INTO dictionary VALUES (?,?,?::vector)
        ON CONFLICT(id) DO UPDATE SET description=excluded.description, embedding=excluded.embedding
        """,id,term,vector(term)));
}
```

MySQL 在 Compose 网络里的服务名是 mysql，PostgreSQL 是 pg。从应用容器访问 127.0.0.1 只会指向应用自身。浏览器使用的 8797 是应用发布端口，数据库不需要映射到公网。

## 2. 把连接预算写进实现

```java
JdbcTemplate pool(String url,String user,String password) {
    HikariConfig config=new HikariConfig();
    config.setJdbcUrl(url);
    config.setUsername(user);
    config.setPassword(password);
    config.setReadOnly(user.equals("analyst"));
    config.setMaximumPoolSize(4);
    config.setMinimumIdle(1);
    config.setConnectionTimeout(5000);
    var ds=new HikariDataSource(config);
    pools.add(ds);
    var jdbc=new JdbcTemplate(ds);
    jdbc.setQueryTimeout(5);
    return jdbc;
}
@PreDestroy void stop() { pools.forEach(HikariDataSource::close); }
```

三个池各最多 4 个连接。因此 PostgreSQL 应用侧最多占用 8 个，MySQL 最多占用 4 个。获取连接与执行查询分别设 5 秒上限。只读标志有助于表达意图，真正的数据库授权由上一章建立。

## 3. 读取数据目录

首次启动时，分别取最大支付日和地区、城市、品类、渠道的不同值。只有这四个预先约定的列参与动态查询。用下面的命令查看专营店返回的筛选项。

```bash
docker compose up -d --build --wait
wid=$(node -p 'crypto.randomUUID()')
curl -fsS -H "X-Workspace: $wid" 'http://127.0.0.1:8797/api/catalog?source=outlet'
```

anchor 应为 2026-12-22，filters.city 应有十个值。把 outlet 改成 unknown，预期 HTTP 400。换成 mall 后访问 overview，销售额应从 718,125.38 元变成 1,278,455.80 元。

## 4. 扩展第三家店的步骤

先给新库提供同名视图，使金额、退款和日期含义一致。再注册连接池与固定店铺编号，补充前端店铺菜单和独立测试数据。不要让浏览器提交 JDBC URL。现有样本固定不变，日期与枚举在启动时读取。接持续写入的生产库时，应在批次完成后刷新目录，并使旧日期的聚合缓存失效。

---

[后端 02 · 初始化 MySQL 和 PostgreSQL](/blog/posts/ai-bi-be-02-storage/) · [后端 04 · 指标字典与 pgvector 检索](/blog/posts/ai-bi-be-04-vector/)
