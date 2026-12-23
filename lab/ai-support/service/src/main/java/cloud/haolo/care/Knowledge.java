package cloud.haolo.care;

import com.zaxxer.hikari.*;
import jakarta.annotation.PreDestroy;
import java.util.*;
import org.springframework.core.env.Environment;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.scheduling.annotation.Scheduled;

@Component
final class Knowledge {
    record Article(String id,String title,String content) {}
    static final List<Article> DEFAULTS=List.of(
        new Article("ship","配送与物流时效","下单后通常 48 小时内发货，运输中请参考最新物流节点。超过 72 小时无更新可申请人工核查。"),
        new Article("invoice","电子发票怎么开","签收后在订单详情选择申请开票，填写抬头与邮箱。演练订单不发送真实发票。"),
        new Article("return","退换货与退款","退款按实付金额申请，提交后等待审核。退货请先保留包装并联系人工确认地址。"),
        new Article("warranty","商品保修服务","数码商品提供 12 个月模拟保修，请准备订单号和故障描述后联系人工客服。"),
        new Article("address","修改收货地址","待发货订单请转人工核实地址。已发货后需联系承运方，无法保证修改成功。"));
    final HikariDataSource pool;
    final JdbcTemplate pg;
    Knowledge(Environment env){
        var c=new HikariConfig();
        c.setJdbcUrl("jdbc:postgresql://pg:5432/care");c.setUsername("reader");
        c.setPassword(env.getRequiredProperty("KB_PASS"));c.setMaximumPoolSize(3);c.setMinimumIdle(1);
        pool=new HikariDataSource(c); pg=new JdbcTemplate(pool);
        pg.setQueryTimeout(4);
    }
    @PreDestroy void close(){pool.close();}
    static String vector(String text){
        int[] vector=new int[256];
        var s=text.toLowerCase(Locale.ROOT);
        for(int i=0;i<s.length();i++){
            vector[s.charAt(i)%256]++;
            if(i>0)vector[Math.floorMod(s.substring(i-1,i+1).hashCode(),256)]+=4;
        }
        return Arrays.toString(vector);
    }
    void ensure(String space) {
        if(Boolean.FALSE.equals(pg.queryForObject("SELECT EXISTS(SELECT 1 FROM knowledge WHERE space=?::uuid)",Boolean.class,space)))
            for(var a:DEFAULTS) save(space,a.id,a.title,a.content,true);
    }
    void save(String space,String id,String title,String body,boolean first){
        String key=id==null||id.isBlank()?UUID.randomUUID().toString():id;
        Desk.check(key.matches("[a-z0-9-]{1,40}"),"文章标识无效");
        if(!first&&key.length()==36&&pg.queryForObject("SELECT count(*) FROM knowledge WHERE space=?::uuid",Integer.class,space)>=30
            && !Boolean.TRUE.equals(pg.queryForObject("SELECT EXISTS(SELECT 1 FROM knowledge WHERE space=?::uuid AND id=?)",Boolean.class,space,key)))
            throw new IllegalArgumentException("最多保存 30 条知识");
        pg.update("""
            INSERT INTO knowledge(space,id,title,content,embedding) VALUES (?::uuid,?,?,?,?::vector)
            ON CONFLICT(space,id) DO
            """+(first?"NOTHING":"UPDATE SET title=excluded.title,content=excluded.content,embedding=excluded.embedding,updated=now()"),
            space,key,Desk.clean(title,48),Desk.clean(body,500),vector(title+title+body));
    }
    List<Article> list(String space){
        ensure(space);
        return pg.query("SELECT id,title,content FROM knowledge WHERE space=?::uuid ORDER BY id",
            (r,i)->new Article(r.getString(1),r.getString(2),r.getString(3)),space);
    }
    Article recall(String space,String question){
        ensure(space);
        return pg.queryForObject("""
            SELECT id,title,content FROM knowledge WHERE space=?::uuid
            ORDER BY embedding <=> ?::vector,id LIMIT 1
            """,(r,i)->new Article(r.getString(1),r.getString(2),r.getString(3)),space,vector(question));
    }
    @Scheduled(fixedDelay=3600000,initialDelay=120000)
    void expire(){
        pg.update("DELETE FROM knowledge WHERE space IN (SELECT space FROM knowledge GROUP BY space HAVING max(updated)<now()-interval '7 days')");
    }
}
