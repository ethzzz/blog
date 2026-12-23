---
title: '后端 04 · 指标字典与 pgvector 检索'
published: 2026-12-23T18:24:00+08:00
description: '把业务别名转换为可复现的字词向量，观察余弦距离排序并评估相近指标的混淆。'
tags: [项目实战, AI全栈, Java, Spring AI, 数据分析]
category: AI智能数据分析实战
draft: false
---

[智能数据分析实战目录](/blog/ai-bi/) · [在线打开 Prism BI](https://haolo.cloud/ai-bi/) · [下载完整源码和电商 CSV](/blog/ai-bi/source.tar.gz)

运营说“成交额”，数据库却只有 amount_cents。开发者最先要回答的是成交额是否扣退款、按哪个日期统计。在 Prism BI 里，这些口径先写入指标字典，再按问题检索。这样同一条定义能在界面、模型和复核过程之间共享。

## 1. 列出可以回答的问题

在 `Catalog.java` 查看 TERMS。字典共有五个指标和五种分组。每条记录包含机器标识、运营常用说法和计算含义。比如 gmv 包含退款，net 扣除退款，refund 则计算退款订单占比。即便问题里都有“退款”二字，三个指标的单位与分母也不同。

```java
static final Map<String,String> DIMS = Map.of(
    "day","日期","region","地区","city","城市","category","品类","channel","渠道");
static final Map<String,String> TERMS = Map.ofEntries(
    Map.entry("gmv","销售额 成交额 GMV 营收，支付金额合计，含后续退款，单位元"),
    Map.entry("orders","订单量 单量 订单数，每行代表一笔支付订单"),
    Map.entry("aov","客单价 平均订单金额，销售额除以订单量，单位元"),
    Map.entry("refund","退款率 退单比例，全额退款订单数除以支付订单量，单位 %"),
    Map.entry("net","净销售额 净收入，扣除全额退款订单后的成交金额，单位元"),
    Map.entry("day","日期 每日 趋势 走势 按支付日比较等长前期"),
    Map.entry("category","品类 商品分类 类目，包括数码、家居、美妆、服饰、食品"),
    Map.entry("city","城市 城市排名，覆盖上海、北京等十座城市"),
    Map.entry("region","地区 大区 区域，包括华东、华北、华南、华中、西南"),
    Map.entry("channel","渠道 来源，按 App、网页、直播、小程序拆分"));
```

## 2. 用本地特征复现向量检索

样本只有十条定义。为了让项目在没有外部密钥的环境也能检索，编码器对单字符和相邻双字符做哈希计数，双字符权重为 3。每条向量长度为 256，与 PostgreSQL 列声明一致。

```java
static String vector(String text) {
    int[] values=new int[256];
    String s=text.toLowerCase(Locale.ROOT).strip();
    for(int i=0;i<s.length();i++) {
        values[s.charAt(i)%256]++;
        if(i>0) values[Math.floorMod(s.substring(i-1,i+1).hashCode(),256)]+=3;
    }
    return Arrays.toString(values);
}
List<String> recall(String query) {
    return meta.queryForList("SELECT description FROM dictionary ORDER BY embedding <=> ?::vector,id LIMIT 3",
        String.class,vector(query));
}
```

`<=>` 表示余弦距离，值越小方向越接近。按距离升序取三条，同距离再按 id 排序。这里直接扫描十行，便于逐项核对。要理解运算符和索引选择，可以阅读 [pgvector 项目说明](https://github.com/pgvector/pgvector)。

## 3. 从数据库观察近邻

进入元数据库，检查词典是否写入成功。

```bash
docker compose exec pg sh -c 'PGPASSWORD="$META_PASS" psql -h 127.0.0.1 -U prism -d prism'
```

```sql
SELECT id, vector_dims(embedding) AS dims,
       embedding <=> (SELECT embedding FROM dictionary WHERE id='gmv') AS distance
FROM dictionary ORDER BY distance, id LIMIT 3;
```

gmv 与自身距离接近零。接着在页面问“近 30 天成交额”，点「查看 SQL」查看向量检索命中，再换成“净收入”。记录目标指标是否进入前三位。

## 4. 确认检索的能力边界

哈希特征依赖共同字词，会遇到碰撞，也不会自动理解所有同义词。规则模式根据 Plan.parse 决定指标，检索结果供查看。模型模式会把三条候选说明送入提示词。两种模式都必须经过指标白名单。若改用语义嵌入服务，要一起迁移向量列维度、重算全量词典并确保查询与入库使用同一版编码器。

---

[后端 03 · 用 Java 21 管理多数据源](/blog/posts/ai-bi-be-03-sources/) · [后端 05 · 把自然语言变成分析计划](/blog/posts/ai-bi-be-05-plan/)
