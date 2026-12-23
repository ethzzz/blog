package cloud.haolo.bi;

import com.zaxxer.hikari.*;
import jakarta.annotation.PreDestroy;
import java.time.LocalDate;
import java.util.*;
import org.springframework.core.env.Environment;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

@Component
final class Catalog {
    static final Map<String,String> METRICS = Map.of(
        "gmv","销售额","orders","订单量","aov","客单价","refund","退款率","net","净销售额");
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
    static final Map<String,String> SHOPS = Map.of("mall","星河旗舰店","outlet","云集专营店");
    final JdbcTemplate meta;
    final Map<String,JdbcTemplate> shops;
    final Map<String,LocalDate> anchors = new HashMap<>();
    final Map<String,Map<String,List<String>>> filters = new HashMap<>();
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

    // Local character n-grams make retrieval reproducible without an embedding API.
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
    void requireShop(String key) {
        if(key==null||!shops.containsKey(key)) throw new IllegalArgumentException("请选择已配置的店铺");
    }
}
