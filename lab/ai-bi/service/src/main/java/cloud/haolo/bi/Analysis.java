package cloud.haolo.bi;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.*;
import java.util.*;
import net.sf.jsqlparser.parser.CCJSqlParserUtil;
import net.sf.jsqlparser.statement.select.PlainSelect;
import net.sf.jsqlparser.schema.Table;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

@Service
final class Analysis {
    final Catalog db;
    final ObjectMapper json;
    final StringRedisTemplate redis;

    Analysis(Catalog db,ObjectMapper json,StringRedisTemplate redis) {
        this.db=db; this.json=json; this.redis=redis;
    }
    record Query(String sql,List<Object> parameters) {}
    record Stats(double gmv,long orders,double aov,double refund,double net) {
        double get(String key) {
            return switch(key) {
                case "orders"->orders; case "aov"->aov; case "refund"->refund;
                case "net"->net; default->gmv;
            };
        }
    }
    record Row(String name,Stats current,Stats previous) {}
    record Drop(String name,double loss,double volume,double price) {}
    record Result(Plan plan,LocalDate start,LocalDate end,Query query,Row total,List<Row> rows,
                  List<Drop> drops,List<String> alerts) {}
    static double round(double n) { return Math.round(n*100.0)/100.0; }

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
        if(!(CCJSqlParserUtil.parse(sql.toString()) instanceof PlainSelect select)
            ||!(select.getFromItem() instanceof Table t)||!"sales".equals(t.getName())
            ||select.getJoins()!=null||select.getLimit()==null)
            throw new IllegalArgumentException("仅执行限定的销售聚合查询");
        return new Query(sql.toString(),args);
    }
    Result run(String source,Plan p) throws Exception {
        db.requireShop(source);
        p.validate(db.filters.get(source));
        LocalDate end=db.anchors.get(source), start=end.minusDays(p.days()-1);
        String key="prism:v1:"+source+":"+end+":"+json.writeValueAsString(p);
        String cached=redis.opsForValue().get(key);
        if(cached!=null) return json.readValue(cached,Result.class);
        Query query=compile(p,end);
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
        var alerts=new ArrayList<String>();
        for(Row r:rows) {
            double before=r.previous.get(p.metric()),now=r.current.get(p.metric());
            if(before>0&&Math.abs(now-before)/before>=0.3&&r.previous.orders>=10)
                alerts.add(r.name+" 较前期"+(now<before?"下降":"上升")+round(Math.abs(now-before)*100/before)+"%");
        }
        Comparator<Row> cmp=switch(p.sort()) {
            case "decline" ->Comparator.comparingDouble(r->delta(r,p));
            case "rise" ->Comparator.comparingDouble((Row r)->delta(r,p)).reversed();
            case "time" ->Comparator.comparing(Row::name);
            default ->Comparator.comparingDouble((Row r)->r.current.get(p.metric())).reversed();
        };
        rows=rows.stream().filter(r->switch(p.sort()){
            case "decline"->delta(r,p)<0; case "rise"->delta(r,p)>0; default->true;
        }).sorted(cmp).limit(p.limit()==0?90:p.limit()).toList();
        var drops=cities.entrySet().stream().map(e->e.getValue().row(e.getKey()))
            .filter(r->r.previous.gmv>r.current.gmv).map(r->{
                double loss=round(r.previous.gmv-r.current.gmv);
                double volume=round((r.previous.orders-r.current.orders)*r.previous.gmv/r.previous.orders);
                return new Drop(r.name,loss,volume,round(loss-volume));
            }).sorted(Comparator.comparingDouble(Drop::loss).reversed()).limit(3).toList();
        var result=new Result(p,start,end,query,total.row("合计"),rows,drops,alerts);
        redis.opsForValue().set(key,json.writeValueAsString(result),Duration.ofMinutes(5));
        return result;
    }
    static double delta(Row r,Plan p) {
        return r.current.get(p.metric())-r.previous.get(p.metric());
    }
}
