package cloud.haolo.care;

import org.springframework.amqp.core.Queue;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.context.annotation.Bean;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
class Refunds {
    static final String NAME="care.refund.v1";
    final Store store;
    final RabbitTemplate broker;
    Refunds(Store store,RabbitTemplate broker){ this.store=store;this.broker=broker; }
    @Bean Queue refundQueue(){return new Queue(NAME,true);}
    @Scheduled(fixedDelay=1500)
    void publish(){
        var jobs=store.db.queryForList("""
            SELECT job FROM refund_jobs WHERE done=FALSE AND retry_at<=NOW(3)
            ORDER BY retry_at LIMIT 20
            """,String.class);
        for(String id:jobs){
            broker.convertAndSend(NAME,id);
            store.db.update("UPDATE refund_jobs SET retry_at=NOW(3)+INTERVAL 20 SECOND WHERE job=? AND done=FALSE",id);
        }
    }
    record Work(String space,String ticket) {}
    @RabbitListener(queues=NAME)
    public void settle(String id){
        var jobs=store.db.query("SELECT space,ticket FROM refund_jobs WHERE job=? AND done=FALSE",
            (r,n)->new Work(r.getString(1),r.getString(2)),id);
        for(var job:jobs) store.change(job.space(),d->{
            var t=d.ticket(job.ticket());
            if(t.settle(id)) store.db.update("UPDATE refund_jobs SET done=TRUE WHERE job=?",id);
        });
    }
    @Scheduled(fixedDelay=3600000,initialDelay=60000)
    void cleanup(){
        store.db.update("""
            DELETE FROM workspaces WHERE updated < NOW()-INTERVAL 7 DAY
            AND NOT EXISTS(SELECT 1 FROM refund_jobs WHERE space=workspaces.id AND done=FALSE)
            """);
    }
}
