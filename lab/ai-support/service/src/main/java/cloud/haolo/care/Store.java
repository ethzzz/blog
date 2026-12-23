package cloud.haolo.care;

import static cloud.haolo.care.Desk.*;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.function.Consumer;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

@Component
final class Store {
    final JdbcTemplate db;
    final ObjectMapper json;
    final TransactionTemplate tx;
    final Events events;
    final String seed;

    Store(JdbcTemplate db,ObjectMapper json,TransactionTemplate tx,Events events) throws IOException {
        this.db=db;this.json=json;this.tx=tx;this.events=events;
        seed=new ClassPathResource("seed.json").getContentAsString(StandardCharsets.UTF_8);
        json.readValue(seed,Desk.class);
    }
    private Desk load(String space,boolean lock) {
        var found=db.query("SELECT payload FROM workspaces WHERE id=?"+(lock?" FOR UPDATE":""),
            (r,i)->r.getString(1),space);
        try { return json.readValue(found.isEmpty()?seed:found.getFirst(),Desk.class); }
        catch(IOException e){throw new IllegalStateException(e);}
    }
    Desk read(String space){ return load(space,false); }
    void change(String space,Consumer<Desk> edit) {
        tx.executeWithoutResult(status->{
            db.update("INSERT INTO workspaces(id,payload) VALUES (?,?) ON DUPLICATE KEY UPDATE id=id",space,seed);
            Desk desk=load(space,true);
            edit.accept(desk);
            desk.revision++;
            try {
                db.update("UPDATE workspaces SET payload=? WHERE id=?",json.writeValueAsString(desk),space);
            } catch(IOException e){throw new IllegalStateException(e);}
        });
        events.refresh(space);
    }
    void decide(String space,String id,boolean approve,String reason) {
        change(space,d->{
            Ticket t=d.ticket(id);
            t.review(approve,reason);
            if(approve) db.update("INSERT INTO refund_jobs(job,space,ticket,retry_at) VALUES (?,?,?,NOW(3))",t.job,space,id);
        });
    }
}
