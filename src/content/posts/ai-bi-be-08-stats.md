---
title: '后端 08 · 对齐环比窗口与五个经营指标'
published: 2026-12-23T18:28:00+08:00
description: '用同一条查询计算两期数据，避免平均数再平均，补齐缺失日并核对前期为零的情况。'
tags: [项目实战, AI全栈, Java, Spring AI, 数据分析]
category: AI智能数据分析实战
draft: false
---

[智能数据分析实战目录](/blog/ai-bi/) · [在线打开 Prism BI](https://haolo.cloud/ai-bi/) · [下载完整源码和电商 CSV](/blog/ai-bi/source.tar.gz)

日报上显示的客单价是 286.59 元。如果把所有城市的客单价相加再除以城市数，通常会得出另一个数字。这里用同一套可加指标计算明细和总计，避免分组后改变业务含义。

## 1. 一次取两个窗口

截止日为 2026-12-22，窗口长度为 30 天。闭区间的起点是截止日向前 29 天，前期起点则向前 59 天。数据库返回每个日期与城市组合的订单量、支付分、退款笔数、净支付分。

```java
Map<String,Pair> groups=new TreeMap<>(),cities=new TreeMap<>();
Pair total=new Pair();
if(p.dimension().equals("day"))
    start.datesUntil(end.plusDays(1)).forEach(d->groups.put(d.toString(),new Pair()));
db.shops.get(source).query(query.sql(),rs->{
    if(rs.getRow()>10000) throw new IllegalArgumentException("结果过大，请缩短时间范围");
    var day=rs.getObject("paid_day",LocalDate.class);
    boolean current=!day.isBefore(start);
    String group=p.dimension().equals("day")?(current?day:day.plusDays(p.days())).toString():rs.getString(p.dimension());
    long[] facts={rs.getLong("orders"),rs.getLong("cents"),rs.getLong("refunds"),rs.getLong("net")};
    total.add(current,facts);
    groups.computeIfAbsent(group,k->new Pair()).add(current,facts);
    cities.computeIfAbsent(rs.getString("city"),k->new Pair()).add(current,facts);
},query.parameters().toArray());
var rows=groups.entrySet().stream().map(e->e.getValue().row(e.getKey())).toList();
```

日期趋势图使用本期日期作横轴。前期 10 月 24 日的数值要放在本期 11 月 23 日下方，因此前期日期向后平移 30 天。非时间维度直接使用原分组名。日期组预先填满，所以无订单日也会保留。其他维度下两期都没记录的分组不会凭空出现。

## 2. 聚合完成再算比率

```java
static final class Sum {
    long cents,count,refunded,net;
    void add(long[] a) { count+=a[0]; cents+=a[1]; refunded+=a[2]; net+=a[3]; }
    Stats stats() {
        return new Stats(cents/100.0,count,count==0?0:round(cents/100.0/count),
            count==0?0:round(100.0*refunded/count),net/100.0);
    }
}
static final class Pair {
    final Sum now=new Sum(), old=new Sum();
    void add(boolean current,long[] data) { (current?now:old).add(data); }
    Row row(String name) { return new Row(name,now.stats(),old.stats()); }
}
```

每条事实先后累加到总计、当前维度、城市三个位置，它们是三种独立视角。五项输出口径如下。

| 名称 | 计算方法 |
| --- | --- |
| 销售额 | 支付分合计除以 100 |
| 订单量 | 全部支付笔数 |
| 客单价 | 支付分合计除以 100，再除以笔数 |
| 退款率 | 退款笔数除以支付笔数，再乘 100 |
| 净销售额 | 未退款的支付分合计除以 100 |

如果甲店有 1 笔 100 元，乙店有 9 笔各 200 元，两店客单价的平均数是 150 元，真实总客单价是 190 元。比率必须保留分子和分母，直到目标层级再计算。零订单组的客单价和退款率在当前实现中以 0 显示，分析时结合订单量判断是否有样本。

## 3. 在 MySQL 复算本期

```sql
SELECT COUNT(*) AS orders,
       SUM(amount_cents)/100 AS gmv,
       ROUND(AVG(amount_cents)/100,2) AS aov,
       ROUND(AVG(refunded)*100,2) AS refund
FROM sales
WHERE paid_day BETWEEN '2026-11-23' AND '2026-12-22';
```

旗舰店结果依次为 4461、1278455.80、286.59 和 6.34。再把日期替换成前期，检查销售额变化率约为 1.8%。前期为零时增长率没有有限基数，前端显示“无可比基数”。

---

[后端 07 · 用 JSqlParser 校验参数化 SQL](/blog/posts/ai-bi-be-07-sql/) · [后端 09 · 定位下滑城市与异常波动](/blog/posts/ai-bi-be-09-drops/)
