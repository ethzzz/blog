---
title: '后端 05 · 把自然语言变成分析计划'
published: 2026-12-23T18:25:00+08:00
description: '定义七个受约束的字段，处理时间范围、复合问题、过滤值和连续追问的继承规则。'
tags: [项目实战, AI全栈, Java, Spring AI, 数据分析]
category: AI智能数据分析实战
draft: false
---

[智能数据分析实战目录](/blog/ai-bi/) · [在线打开 Prism BI](https://haolo.cloud/ai-bi/) · [下载完整源码和电商 CSV](/blog/ai-bi/source.tar.gz)

把“近 7 天华东销售额趋势”改成“按品类看退款率”，正确的系统应该保留华东和 7 天，替换指标与分组。为此需要一份结构化中间结果，让追问可以准确指出哪些条件发生了变化。

## 1. 定义分析计划

打开 `Plan.java`。七个字段足以表达本项目支持的问题。第一次提问会产生下面的对象。

```json
{"metric":"gmv","dimension":"day","days":7,"filters":{"region":"华东"},"sort":"time","limit":0,"chart":"line"}
```

metric 决定主图的数值，dimension 决定分组，filters 限定样本范围。sort 为 time、value、rise 或 decline，后两种比较两期差值。limit 为零保留全部分组。chart 只影响显示。

## 2. 让追问继承可复用条件

```java
static Plan parse(String q,Plan previous,Map<String,List<String>> values) {
    if(q.matches(".*(昨天|昨日|上周|上月|本月|今年|去年|本周|季度|同比|[0-9]月|[0-9]年|利润|成本|用户数|转化率).*"))
        throw new IllegalArgumentException("演练支持截至最新样本日的近 1 至 90 天，请按数据字典选择指标");
    var old=previous==null?BASE:previous;
    String metric=find(q,null,"净销售额|净收入","net","退款率|退单率","refund","客单价|平均订单","aov",
        "销售额|成交额|营收|GMV|收入","gmv","订单|单量","orders");
    String dim=find(q,null,"按地区|各地区|按区域|按大区","region","按城市|各城市","city",
        "品类|分类|类目","category","渠道|来源","channel","区域|地区|大区","region","城市","city",
        "每天|每日|按天|逐日|趋势|走势|日期","day");
    int days=old.days;
    var match=DAYS.matcher(q);
    if(match.find()) days=Integer.parseInt(match.group(1));
    else if(q.matches(".*(一周|近周|七天).*")) days=7;
    else if(q.matches(".*(一个月|近月|三十天).*")) days=30;
    else if(q.contains("当天")||q.contains("最新一天")) days=1;
    Map<String,String> filters=new TreeMap<>(old.filters);
    if(q.matches(".*(不限|去掉筛选|全部|全店).*")) filters.clear();
    values.forEach((k,list)->{
        var found=list.stream().filter(v->q.toLowerCase(Locale.ROOT).contains(v.toLowerCase(Locale.ROOT))).toList();
        if(found.size()>1) throw new IllegalArgumentException("演练模式下每个维度只能筛选一个值");
        if(!found.isEmpty()) filters.put(k,found.getFirst());
    });
```

没有上一次计划就从 BASE 开始。先判断明确出现的指标与维度，再提取天数和枚举值。新筛选项与旧项同名时覆盖，不同名时叠加。“全店”或“去掉筛选”会先清空旧条件。规则只支持每维一个值，因此同一句出现两个地区会被拒绝。不同维度若相互矛盾，例如华东加深圳，则没有符合条件的订单。

在同一浏览器依次提交下面三句，每次都检查「查看 SQL」中的计划。

| 问题 | 指标 | 分组 | 筛选 |
| --- | --- | --- | --- |
| 近 7 天华东销售额趋势 | gmv | day | 华东 |
| 按品类看退款率 | refund | category | 华东 |
| 全店按渠道看订单量 | orders | channel | 无 |

三个结果都应是 7 天。切换店铺后工作区组件重建，旧店的追问上下文也随之清空。

## 3. 合并地区主图与城市诊断

```java
    if(metric==null&&dim==null&&filters.equals(old.filters)
        &&!q.matches(".*(占比|下降|跌幅|增长|环比|趋势|销售情况|经营概况|不限|全店|全部|改成|换成|改为|前[一二三四五六七八九十0-9]).*")
        &&days==old.days&&!DAYS.matcher(q).find()) throw new IllegalArgumentException("请说明要看的指标，例如“近 30 天各地区销售额”");
    if(metric==null) metric=old.metric;
    boolean changed=dim!=null&&!dim.equals(old.dimension);
    if(dim==null) dim=old.dimension;
    boolean combined=dim.equals("region")&&q.contains("城市");
    String sort=combined?"value":find(q,changed?(dim.equals("day")?"time":"value"):old.sort,
        "下降|下滑|跌幅|降幅","decline","增长|涨幅","rise","排名|最高|最多|前","value");
    int limit=changed||q.contains("全部")?0:old.limit;
    var top=TOP.matcher(q);
    if(top.find()&&!combined) {
        String n=top.group(1).replace("两","二");
        limit=Character.isDigit(n.charAt(0))?Integer.parseInt(n):"一二三四五六七八九十".indexOf(n)+1;
    }
    String chart=q.contains("占比")||q.contains("饼图")?"pie":dim.equals("day")?"line":"bar";
    return new Plan(metric,dim,days,filters,sort,limit,chart).validate(values);
}
```

遇到“按地区统计销售额，并列出下降最明显的三个城市”，主图保留全部地区，城市前三由另一个聚合计算。若问题只问城市，主表就按下降额排名并截取三行。两种请求不应产生同一张图。

## 4. 验证输入边界

在 service 目录使用 JDK 21 执行 `mvn -Dtest=PlanTest test`。单测覆盖继承地区、切换指标、拒绝 91 天和不合理的饼图。规则模式只识别预设表达，复杂问题要查看计划，尤其注意“近一个月”在这里按滚动 30 天处理。

---

[后端 04 · 指标字典与 pgvector 检索](/blog/posts/ai-bi-be-04-vector/) · [后端 06 · 接入 Spring AI 与模型网关](/blog/posts/ai-bi-be-06-model/)
