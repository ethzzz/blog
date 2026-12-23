package cloud.haolo.bi;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Instant;
import java.util.*;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

@Service
final class Reports {
    final Catalog db;
    final Analysis engine;
    final ObjectMapper json;

    Reports(Catalog db,Analysis engine,ObjectMapper json) {
        this.db=db; this.engine=engine; this.json=json;
    }
    record History(UUID id,String question,String state,long elapsed,Instant created) {}
    void log(UUID id,UUID owner,String source,String question,Plan plan,String state,long began) throws Exception {
        db.meta.update("""
            INSERT INTO audit(id,owner,source,question,plan,state,elapsed) VALUES (?,?,?,?,?::jsonb,?,?)
            """,id,owner,source,question,json.writeValueAsString(plan),state,(System.nanoTime()-began)/1000000);
    }
    List<History> history(UUID owner,String source) {
        return db.meta.query("""
            SELECT id,question,state,elapsed,created FROM audit WHERE owner=? AND source=?
            ORDER BY created DESC LIMIT 40
            """,(r,i)->new History(r.getObject(1,UUID.class),r.getString(2),r.getString(3),r.getLong(4),
            r.getTimestamp(5).toInstant()),owner,source);
    }
    Plan saved(UUID owner,String source,UUID id) throws Exception {
        String plan=db.meta.query("""
            SELECT plan::text FROM audit WHERE owner=? AND source=? AND id=? AND state='ok'
            """,(r,i)->r.getString(1),owner,source,id).stream().findFirst()
            .orElseThrow(()->new ResponseStatusException(HttpStatus.NOT_FOUND,"查询不存在或已过期"));
        return json.readValue(plan,Plan.class);
    }
    @EventListener(ApplicationReadyEvent.class)
    @Scheduled(cron="0 0 8 * * *",zone="Asia/Shanghai")
    public void refresh() throws Exception {
        for(String source:Catalog.SHOPS.keySet()) {
            var daily=new Plan("gmv","category",1,Map.of(),"value",0,"bar");
            var report=engine.run(source,daily);
            db.meta.update("""
                INSERT INTO digest VALUES (?,?::jsonb,now())
                ON CONFLICT(source) DO UPDATE SET report=excluded.report,generated=now()
                """,source,json.writeValueAsString(report));
        }
        db.meta.update("DELETE FROM audit WHERE created < now()-interval '7 days'");
    }
    Map<String,Object> daily(String source) {
        return db.meta.queryForObject("SELECT report::text,generated FROM digest WHERE source=?",
            (rs,i)->Map.of("report",rs.getString(1),"generated",rs.getTimestamp(2).toInstant()),source);
    }
}
