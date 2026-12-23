package cloud.haolo.bi;

import static cloud.haolo.bi.Catalog.*;
import java.util.*;
import java.util.regex.*;

record Plan(String metric, String dimension, int days, Map<String,String> filters,
            String sort, int limit, String chart) {
    static final Set<String> SORTS=Set.of("value","decline","rise","time");
    static final Pattern DAYS=Pattern.compile("(\\d+)\\s*(?:天|日)");
    static final Pattern TOP=Pattern.compile("(?:前|top|最大|最多|最明显的?|最少|最小)\\s*([0-9]+|[一二三四五六七八九十两])",Pattern.CASE_INSENSITIVE);
    static final Pattern UNSAFE=Pattern.compile("(?i)\\b(select|drop|delete|update|insert|alter|union|truncate|grant|execute)\\b|;|--|/\\*|手机号|密码|客户名单|明细|用户信息");
    static final Plan BASE=new Plan("gmv","day",30,Map.of(),"time",0,"line");

    Plan validate(Map<String,List<String>> values) {
        if(metric==null||dimension==null||sort==null||chart==null||filters==null
            || !METRICS.containsKey(metric)||!DIMS.containsKey(dimension)||days<1||days>90
            ||!SORTS.contains(sort)||limit<0||limit>90||!Set.of("line","bar","pie").contains(chart))
            throw new IllegalArgumentException("查询计划超出指标、维度或 1 至 90 天的范围");
        filters.forEach((k,v)->{
            if(!values.containsKey(k)||!values.get(k).contains(v))
                throw new IllegalArgumentException("请使用数据字典中的筛选值");
        });
        if(chart.equals("pie")&&!Set.of("gmv","orders","net").contains(metric))
            throw new IllegalArgumentException("比率和均价不适合计算占比，请改用柱状图");
        return this;
    }
    static String find(String q,String fallback,String... patterns) {
        for(int i=0;i<patterns.length;i+=2) if(Pattern.compile(patterns[i],Pattern.CASE_INSENSITIVE).matcher(q).find())
            return patterns[i+1];
        return fallback;
    }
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
}
