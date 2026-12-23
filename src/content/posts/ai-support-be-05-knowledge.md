---
title: "后端 05 · 用 pgvector 为发票与保修问题检索依据"
published: 2026-12-23T21:05:00+08:00
description: "实现中文字符特征、知识入库和空间内余弦检索，验证编辑后能否立即召回新内容。"
tags: [项目实战, AI全栈, Java, Spring Boot]
category: AI电商智能客服实战
draft: false
---

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

「耳机现在到哪儿了」要查订单，「电子发票怎么开」则适合查店铺说明。把经常变动的文案放进知识库，运营更新后就能参与下一次答复。这里先完成检索，再将结果交给规则或生成模型。

## 在 PostgreSQL 准备向量列

```sql
\getenv password KB_PASS
CREATE EXTENSION IF NOT EXISTS vector;
CREATE ROLE reader LOGIN PASSWORD :'password';
CREATE TABLE knowledge (
  space uuid NOT NULL, id varchar(40) NOT NULL, title text NOT NULL, content text NOT NULL,
  embedding vector(256) NOT NULL, updated timestamptz DEFAULT now(), PRIMARY KEY(space,id)
);
GRANT SELECT,INSERT,UPDATE,DELETE ON knowledge TO reader;
```

`data/kb.sql` 在新卷第一次启动时执行。组合主键允许不同空间沿用 invoice 等相同标识。reader 只在这张表上持有业务读写权限，Java 使用独立 Hikari 连接池。修改脚本后重启旧卷不会重跑初始化，需要对已有库执行迁移。

## 为中文短句构造可复现的特征

```java
static String vector(String text){
    int[] vector=new int[256];
    var s=text.toLowerCase(Locale.ROOT);
    for(int i=0;i<s.length();i++){
        vector[s.charAt(i)%256]++;
        if(i>0)vector[Math.floorMod(s.substring(i-1,i+1).hashCode(),256)]+=4;
    }
    return Arrays.toString(vector);
}
```

以「发票」为例，发和票各加一，相邻片段发票所在桶加四。入库时计算 `vector(title+title+body)`，提高标题影响。新建与编辑共用一条 upsert，同时修改正文和向量。默认文章使用冲突跳过，防止初始化覆盖运营编辑。

```java
Article recall(String space,String question){
    ensure(space);
    return pg.queryForObject("""
        SELECT id,title,content FROM knowledge WHERE space=?::uuid
        ORDER BY embedding <=> ?::vector,id LIMIT 1
        """,(r,i)->new Article(r.getString(1),r.getString(2),r.getString(3)),space,vector(question));
}
```

先限定 space，再按余弦距离从小到大取一条，同分用 id 确定顺序。每个工作区只有少量文章，直接扫描便于复核。

## 做一次检索实验

后台打开知识库，在电子发票说明里加「测试入口 A17」，保存。消费者问「电子发票怎么开」，查看回复里的新文字和依据标题。再用另一个浏览器配置重复问题，应仍看到原来的内容。

字符哈希会碰撞，也难以理解「报销凭证」和「发票」的关系。当前实现没有最低相似度，冷门问题也会取到一条记录。扩展时先收集同义问法和无关问题，记录查询距离与正确标题，再确定拒答阈值。切换语义向量模型时需同时重建历史向量和查询向量。

---

[上一篇](/blog/posts/ai-support-be-04-ticket/) · [回到三端实战目录](/blog/ai-support/) · [下一篇](/blog/posts/ai-support-be-06-tools/)
