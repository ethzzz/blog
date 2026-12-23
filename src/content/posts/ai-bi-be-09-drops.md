---
title: '后端 09 · 定位下滑城市与异常波动'
published: 2026-12-23T18:29:00+08:00
description: '把销售差额分解为单量和客单价贡献，计算异常阈值并解释不同排序下的结果。'
tags: [项目实战, AI全栈, Java, Spring AI, 数据分析]
category: AI智能数据分析实战
draft: false
---

[智能数据分析实战目录](/blog/ai-bi/) · [在线打开 Prism BI](https://haolo.cloud/ai-bi/) · [下载完整源码和电商 CSV](/blog/ai-bi/source.tar.gz)

“为什么深圳下降这么多”是一个比“深圳下降多少”更难的问题。订单表能回答量价贡献，所以把能验证的部分算出来，再说明还缺哪些证据。

## 1. 确定排序口径

按减少金额和减少百分比排序会选出不同城市。一个城市从 100 元降到 10 元，跌幅 90%，损失 90 元。另一座从 10 万元降到 9 万元，只降 10%，但损失达到 1 万元。这里的城市榜按减少的销售额排序，优先展示对整体销售影响最大的三座城市。

```java
Comparator<Row> cmp=switch(p.sort()) {
    case "decline" ->Comparator.comparingDouble(r->delta(r,p));
    case "rise" ->Comparator.comparingDouble((Row r)->delta(r,p)).reversed();
    case "time" ->Comparator.comparing(Row::name);
    default ->Comparator.comparingDouble((Row r)->r.current.get(p.metric())).reversed();
};
rows=rows.stream().filter(r->switch(p.sort()){
    case "decline"->delta(r,p)<0; case "rise"->delta(r,p)>0; default->true;
}).sorted(cmp).limit(p.limit()==0?90:p.limit()).toList();
```

主表还支持按当前数值、上升值、下降值和时间排序。先完成两期汇总，再筛出有变化的行，最后截取前 N 行。主表若看退款率，差值用百分点解释。右侧榜单始终分析销售额，并有独立标题。

## 2. 把减少额拆成两部分

令前期订单量和均价为 Q0、P0，本期为 Q1、P1。先假设价格保持前期水平，只改变订单量，然后再切换到本期价格。

```text
销售额减少 = Q0 × P0 − Q1 × P1
           = (Q0 − Q1) × P0 + Q1 × (P0 − P1)
                   单量影响          均价影响
```

```java
var drops=cities.entrySet().stream().map(e->e.getValue().row(e.getKey()))
    .filter(r->r.previous.gmv>r.current.gmv).map(r->{
        double loss=round(r.previous.gmv-r.current.gmv);
        double volume=round((r.previous.orders-r.current.orders)*r.previous.gmv/r.previous.orders);
        return new Drop(r.name,loss,volume,round(loss-volume));
    }).sorted(Comparator.comparingDouble(Drop::loss).reversed()).limit(3).toList();
```

用原始合计和笔数计算前期均价，避免使用页面上已经四舍五入的均价。先把单量影响保留两位小数，再用总差额扣除这一项取得价格影响，使两项相加能回到总额。只有前期金额更高时才进入榜单，样本中的订单金额都为正。

## 3. 核对旗舰店近 30 天

| 城市 | 单量导致的减少 | 均价导致的减少 | 净减少（元） |
| --- | ---: | ---: | ---: |
| 深圳 | 80,494.05 | 1,482.18 | 81,976.23 |
| 北京 | 25,276.64 | 34,859.74 | 60,136.38 |
| 成都 | 48,868.05 | −2,929.34 | 45,938.71 |

成都的均价在抵消单量损失。界面按对销售额的正负贡献展示，因此该项为正。要进一步解释北京的客单价下滑，可追问“北京按品类看客单价”。若还需要判断促销效果，就得补充原价、折扣和活动信息。

## 4. 给波动加筛选阈值

```java
var alerts=new ArrayList<String>();
for(Row r:rows) {
    double before=r.previous.get(p.metric()),now=r.current.get(p.metric());
    if(before>0&&Math.abs(now-before)/before>=0.3&&r.previous.orders>=10)
        alerts.add(r.name+" 较前期"+(now<before?"下降":"上升")+round(Math.abs(now-before)*100/before)+"%");
}
```

只有前期至少 10 笔订单且指标大于零，才计算相对变化。绝对变化达到 30% 即标记，先检测全部分组再应用 Top N。它是透明的业务提醒规则，不能当成显著性检验。把范围缩成 1 天观察提醒减少，检查究竟是波动变小还是前期样本不够。

---

[后端 08 · 对齐环比窗口与五个经营指标](/blog/posts/ai-bi-be-08-stats/) · [后端 10 · 串联 SSE、审计、缓存与定时日报](/blog/posts/ai-bi-be-10-service/)
