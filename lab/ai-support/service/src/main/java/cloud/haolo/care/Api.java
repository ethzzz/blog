package cloud.haolo.care;

import static cloud.haolo.care.Desk.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.Semaphore;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@RestController
@RequestMapping("/api")
class Api {
    final Store store;
    final Assistant ai;
    final StringRedisTemplate redis;
    final Semaphore slots=new Semaphore(6);
    final DefaultRedisScript<Long> limit=new DefaultRedisScript<>("""
        local n=redis.call('INCR',KEYS[1])
        if n==1 then redis.call('EXPIRE',KEYS[1],60) end
        return n
        """,Long.class);

    Api(Store store,Assistant ai,StringRedisTemplate redis){
        this.store=store;this.ai=ai;this.redis=redis;
    }
    record Actor(String space,String role,String buyer){
        void require(String... allowed) {
            if(!List.of(allowed).contains(role)) throw new ResponseStatusException(HttpStatus.FORBIDDEN,"当前身份没有操作权限");
        }
        Ticket own(Desk d,String id){
            require("buyer");
            var t=d.ticket(id);
            check(t.buyer.equals(buyer),"订单不属于当前买家");
            return t;
        }
    }
    record Action(String op,String id,String text,String title,int value,boolean enabled) {}
    @ExceptionHandler(IllegalArgumentException.class)
    ResponseEntity<?> invalid(IllegalArgumentException e){
        return ResponseEntity.badRequest().body(Map.of("detail",e.getMessage()));
    }
    @ModelAttribute("actor")
    Actor actor(@RequestHeader(value="X-Workspace",required=false)UUID space,
        @RequestHeader(value="X-Role",defaultValue="buyer")String role,
        @RequestHeader(value="X-Buyer",defaultValue="B01")String buyer,
        @RequestHeader(value="X-Access-Key",defaultValue="")String access,HttpServletRequest request){
        if(request.getServletPath().equals("/api/health")) return new Actor("","","");
        if(space==null||!ai.keys.containsKey(role)||ai.restricted&&!MessageDigest.isEqual(
            ai.keys.get(role).getBytes(StandardCharsets.UTF_8),access.getBytes(StandardCharsets.UTF_8)))
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED,"请检查工作区和角色密钥");
        if(request.getMethod().equals("POST")){
            var count=redis.execute(limit,List.of("write:"+space));
            if(count==null||count>60) throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS,"操作频繁，请稍候");
        }
        return new Actor(space.toString(),role,ai.restricted?"B01":buyer);
    }
    @GetMapping("/health")
    Object health(){return Map.of("status","ok","restricted",ai.restricted,"live",ai.model!=null);}

    @GetMapping("/desk")
    Object desk(@ModelAttribute("actor") Actor a){
        var d=store.read(a.space());
        var buyers=ai.restricted?List.of():d.members;
        return Map.of("desk",d.visible(a.role(),a.buyer()),"profiles",buyers,
            "model",a.role().equals("admin")?ai.name:"");
    }
    @GetMapping("/articles")
    Object articles(@ModelAttribute("actor") Actor a){
        a.require("admin","agent");
        return ai.knowledge.list(a.space());
    }
    @PostMapping("/action")
    Object action(@ModelAttribute("actor") Actor a,@RequestBody Action req){
        String op=clean(req.op(),32);
        String id=req.id();
        if(op.equals("article")){
            a.require("admin");
            if(id!=null&&!id.isBlank()) check(ai.knowledge.list(a.space()).stream().anyMatch(k->k.id().equals(id)),"知识不存在");
            ai.knowledge.save(a.space(),id,req.title(),req.text(),false);
            store.events.refresh(a.space());
        } else if(op.equals("approve")||op.equals("reject")){
            a.require("admin","agent");
            store.decide(a.space(),id,op.equals("approve"),req.text());
        } else store.change(a.space(),d->{
            switch(op){
                case "apply" -> a.own(d,id).apply(req.text(),d.days);
                case "handoff" -> a.own(d,id).handoff();
                case "rate" -> {
                    var t=a.own(d,id);
                    check(t.mode.equals("closed")&&t.rating==0&&req.value()>=1&&req.value()<=5,"本次服务暂不可评价");
                    t.rating=req.value();
                    t.say("system","已评价 "+t.rating+" 星，谢谢您的反馈。");
                }
                case "take","reply","close","note","release" -> agent(a,d,req);
                case "settings" -> {
                    a.require("admin");check(req.value()>=1&&req.value()<=30,"售后期限为 1 到 30 天");
                    d.days=req.value();d.policy=clean(req.text(),300);d.enabled=req.enabled();
                }
                case "product" -> {
                    a.require("admin");var p=d.product(id);
                    d.products.set(d.products.indexOf(p),new Product(id,clean(req.title(),42),p.spec(),clean(req.text(),360)));
                }
                case "ship" -> {
                    a.require("admin");var t=d.ticket(id);
                    check(!t.activeRefund()&&!t.refund.equals("paid")&&!t.stage.equals("已签收"),"当前订单不能更新物流");
                    t.stage=t.stage.equals("待发货")?"运输中":"已签收";
                    t.track.add("模拟更新 · "+t.stage+" · "+clean(req.text(),80));
                    t.say("system",t.track.getLast());
                }
                default -> throw new IllegalArgumentException("未知操作");
            }
        });
        return Map.of("ok",true);
    }
    static void agent(Actor a,Desk d,Action req){
        a.require("agent");
        Ticket t=d.ticket(req.id());
        switch(req.op()){
            case "take" -> {
                check(!t.mode.equals("human"),"已接管");
                t.mode="human";t.rating=0;t.say("system","人工客服小栖已接入。");
            }
            case "reply" -> {
                check(t.mode.equals("human"),"请先接管会话");
                t.say("agent",clean(req.text(),500));
            }
            case "close","release" -> {
                check(!t.activeRefund(),"请先完成退款处理");
                check(t.mode.equals("human"),"请先接管会话");
                t.mode=req.op().equals("close")?"closed":"bot";
                t.say("system",t.mode.equals("closed")?"会话已结束，欢迎评价。":"已交回智能助手。");
            }
            case "note" -> t.note=clean(req.text(),400);
        }
    }
    @PostMapping("/suggest")
    Object suggest(@ModelAttribute("actor")Actor a,@RequestBody Action req){
        a.require("agent");
        var d=store.read(a.space());
        var t=d.ticket(req.id());
        String question=t.messages.reversed().stream().filter(m->m.who().equals("buyer"))
            .findFirst().map(Message::text).orElse("物流进度");
        if(!slots.tryAcquire())throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS,"当前繁忙");
        try { return ai.suggest(a.space(),d,t,question); }
        catch(Exception e){throw new IllegalArgumentException("暂时无法生成建议，请人工回复");}
        finally{ slots.release(); }
    }
    @PostMapping(value="/chat",produces=MediaType.TEXT_EVENT_STREAM_VALUE)
    SseEmitter chat(@ModelAttribute("actor")Actor a,@RequestBody Action req){
        String q=clean(req.text(),300).replaceAll("\\s+"," ");
        var stream=new SseEmitter(60000L);
        if(!slots.tryAcquire())throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS,"当前繁忙");
        String marker=UUID.randomUUID().toString();
        try{
            store.change(a.space(),d->{
                Ticket t=a.own(d,req.id());
                if(t.mode.equals("closed")){t.mode="bot";t.rating=0;}
                t.say("buyer",q);
                t.last=marker;
                if(q.matches(".*(转人工|人工客服|找人工).*"))t.handoff();
            });
        }catch(RuntimeException e){slots.release();throw e;}
        Thread.startVirtualThread(()->{
            try{
                stream.send(SseEmitter.event().name("progress").data("消息已送达"));
                var d=store.read(a.space());
                var ticket=d.ticket(req.id());
                if(ticket.mode.equals("bot")&&marker.equals(ticket.last)){
                    stream.send(SseEmitter.event().name("progress").data("正在核对订单与知识库"));
                    Assistant.Advice answer;
                    try{answer=ai.suggest(a.space(),d,ticket,q);}
                    catch(Exception unavailable){answer=new Assistant.Advice("暂时无法查询，请稍后再试或转人工。","服务提示");}
                    var result=answer;
                    store.change(a.space(),latest->{
                        Ticket t=latest.ticket(req.id());
                        if(t.mode.equals("bot")&&marker.equals(t.last))
                            t.say("bot",result.text()+"\n依据 · "+result.citation());
                    });
                }
                stream.send(SseEmitter.event().name("done").data("ok"));
                stream.complete();
            }catch(Exception e){stream.completeWithError(e);}
            finally{slots.release();}
        });
        return stream;
    }
}
