---
title: '后端 07 · 用 JSqlParser 校验参数化 SQL'
published: 2026-12-23T18:27:00+08:00
description: '编译受限 Text2SQL，核对允许的表与列、日期占位符、AST 和实际数据库授权。'
tags: [项目实战, AI全栈, Java, Spring AI, 数据分析]
category: AI智能数据分析实战
draft: false
---

[智能数据分析实战目录](/blog/ai-bi/) · [在线打开 Prism BI](https://haolo.cloud/ai-bi/) · [下载完整源码和电商 CSV](/blog/ai-bi/source.tar.gz)

收到模型输出的计划后，下一步是生成 SQL。我们只需要一张销售事实表、四种可筛选维度和一个日期范围，因此完全可以把查询形状限定在 Java 里。用户和模型都只选择这份模板允许的参数。

## 1. 先区分列名与值

SQL 占位符可以绑定“华东”这个值，不能拿来充当分组列名。打开 `Analysis.compile`，先用 switch 把 day 映射成 paid_day，其余合法维度映射到同名列。表名固定为 sales。

```java
static Query compile(Plan plan,LocalDate end) throws Exception {
    String column=switch(plan.dimension()) {
        case "day" -> "paid_day";
        case "region","channel","city","category" -> plan.dimension();
        default -> throw new IllegalArgumentException("不支持该维度");
    };
    String fields="paid_day, city"+(Set.of("city","paid_day").contains(column)?"":", "+column);
    List<Object> args=new ArrayList<>();
    args.add(end.minusDays(2L*plan.days()-1)); args.add(end);
    StringBuilder sql=new StringBuilder("SELECT "+fields+", COUNT(*) AS orders, SUM(amount_cents) AS cents, "
        +"SUM(refunded) AS refunds, SUM(CASE WHEN refunded=0 THEN amount_cents ELSE 0 END) AS net "
        +"FROM sales WHERE paid_day BETWEEN ? AND ?");
    new TreeMap<>(plan.filters()).forEach((k,v)->{
        if(!Set.of("city","region","channel","category").contains(k))
            throw new IllegalArgumentException("未知筛选项");
        sql.append(" AND ").append(k).append(" = ?");
        args.add(v);
    });
    sql.append(" GROUP BY ").append(fields).append(" LIMIT 10001");
```

查询始终取支付日和城市，即便主图按地区分组。后面需要按日拆成两期，也需要按城市比较差额。若分组本身就是日期或城市，跳过重复字段。按键排序后追加过滤条件，让多个占位符的顺序与参数列表一致。

## 2. 用 AST 检查最终语句

```java
    if(!(CCJSqlParserUtil.parse(sql.toString()) instanceof PlainSelect select)
        ||!(select.getFromItem() instanceof Table t)||!"sales".equals(t.getName())
        ||select.getJoins()!=null||select.getLimit()==null)
        throw new IllegalArgumentException("仅执行限定的销售聚合查询");
    return new Query(sql.toString(),args);
}
```

[JSqlParser](https://jsqlparser.github.io/JSqlParser/usage.html) 把 SQL 解析成语法树。这里只接受 PlainSelect、指定事实表、无联表且有结果上限的形状。这段检查专门服务于上面的固定生成器，不能单独用于开放任意 SQL 的控制台。即使将来调整生成器，也应继续限制列、绑定参数并使用只读账号。

## 3. 核对一条具体查询

问“近 30 天华东各品类销售额”。点击「查看 SQL」，检查四件事。

1. SELECT 与 GROUP BY 包含 paid_day、city、category。
2. WHERE 只有两期总范围和 region 等值条件。
3. 三个参数依次是 2026-10-24、2026-12-22、华东。
4. 页面标题的本期从 11 月 23 日开始，查询多取前 30 天以提供对照。

SQL 中看不到“华东”的字面量。它作为 JDBC 参数传入，单测也覆盖了这个断言。

## 4. 防止截断后算出错误总额

数据库最多返回 10,001 个聚合行。Java 一旦看到第 10,001 行就报错，避免把截断后的样本误当成完整总计。两期最多 180 天、十个城市、五个品类，现有样本最大组合数为 9,000。查询“前 3 名”的限制发生在应用聚合之后。若把 SQL 直接改成 LIMIT 3，只会取回三个日级分组，无法得到真实前三名。

---

[后端 06 · 接入 Spring AI 与模型网关](/blog/posts/ai-bi-be-06-model/) · [后端 08 · 对齐环比窗口与五个经营指标](/blog/posts/ai-bi-be-08-stats/)
