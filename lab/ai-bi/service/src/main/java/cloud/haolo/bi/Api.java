package cloud.haolo.bi;

import java.util.*;
import java.util.concurrent.*;
import java.security.MessageDigest;
import java.nio.charset.StandardCharsets;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@RestController
@RequestMapping("/api")
class Api {
    final Catalog db;
    final Planner planner;
    final Analysis engine;
    final Reports reports;
    final Semaphore seats=new Semaphore(6);
    final DefaultRedisScript<Long> budget=new DefaultRedisScript<>("""
        local n=redis.call('INCR',KEYS[1])
        if n==1 then redis.call('EXPIRE',KEYS[1],60) end
        return n
        """,Long.class);

    Api(Catalog db,Planner planner,Analysis engine,Reports reports) {
        this.db=db; this.planner=planner; this.engine=engine; this.reports=reports;
    }
    record Ask(String question,UUID parent) {}
    @ModelAttribute("owner")
    UUID owner(@RequestHeader(value="X-Workspace",required=false)UUID owner,
        @RequestHeader(value="X-Access-Key",defaultValue="")String access,
        @RequestParam(required=false)String source,HttpServletRequest request) {
        if(request.getServletPath().equals("/api/health")) return new UUID(0,0);
        if(owner==null||!planner.access.isEmpty()&&!MessageDigest.isEqual(
            access.getBytes(StandardCharsets.UTF_8),planner.access.getBytes(StandardCharsets.UTF_8)))
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED,"工作区或访问密钥无效");
        if(source==null||!Catalog.SHOPS.containsKey(source))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"未知店铺");
        Long n=engine.redis.execute(budget,List.of("quota:"+owner));
        if(n==null||n>120) throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS,"请稍后重试");
        return owner;
    }
    @GetMapping("/health") Map<String,Object> health() {
        return Map.of("status","ok","live",planner.model!=null,"private",!planner.access.isEmpty());
    }
    @GetMapping("/catalog") Object catalog(@RequestParam String source) {
        return Map.of("terms",Catalog.TERMS,"shops",Catalog.SHOPS,"filters",db.filters.get(source),
            "anchor",db.anchors.get(source),"metrics",Catalog.METRICS,"dimensions",Catalog.DIMS);
    }
    @GetMapping("/overview") Object overview(@RequestParam String source) throws Exception {
        return engine.run(source,Plan.BASE);
    }
    @GetMapping("/history") Object history(@ModelAttribute("owner") UUID owner,@RequestParam String source) {
        return reports.history(owner,source);
    }
    @GetMapping("/history/{id}") Object replay(@ModelAttribute("owner") UUID owner,
        @RequestParam String source,@PathVariable UUID id) throws Exception {
        return engine.run(source,reports.saved(owner,source,id));
    }
    @GetMapping("/daily") Object daily(@RequestParam String source) { return reports.daily(source); }

    @PostMapping(value="/ask",produces=MediaType.TEXT_EVENT_STREAM_VALUE)
    SseEmitter ask(@ModelAttribute("owner")UUID owner,@RequestParam String source,@RequestBody Ask input) throws Exception {
        if(input.question()==null||input.question().isBlank()||input.question().length()>300)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"问题需为 1 到 300 个字符");
        Plan previous=input.parent()==null?null:reports.saved(owner,source,input.parent());
        if(!seats.tryAcquire()) throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS,"分析席位已满");
        String q=input.question().strip().replaceAll("\\s+"," ");
        SseEmitter stream=new SseEmitter(60000L);
        Thread.startVirtualThread(()->{
            UUID id=UUID.randomUUID();
            long started=System.nanoTime();
            boolean recorded=false;
            try {
                send(stream,"progress","正在检索指标与维度");
                var terms=db.recall(q);
                send(stream,"progress",planner.model==null?"正在解析筛选条件":"模型正在生成分析计划");
                Plan plan=planner.plan(q,previous,db.filters.get(source),terms);
                send(stream,"progress","正在核对本期与前期订单");
                var result=engine.run(source,plan);
                reports.log(id,owner,source,q,plan,"ok",started);
                recorded=true;
                send(stream,"result",Map.of("id",id,"report",result,"terms",terms));
            } catch(Exception e) {
                try {
                    if(!recorded) reports.log(id,owner,source,q,null,"failed",started);
                    send(stream,"problem",e instanceof IllegalArgumentException && !(e instanceof NumberFormatException)
                        ?e.getMessage():"分析失败，请检查问题范围或稍后重试");
                } catch(Exception ignored) { stream.completeWithError(e); }
            } finally {
                seats.release();
                stream.complete();
            }
        });
        return stream;
    }
    private void send(SseEmitter out,String name,Object data) throws Exception {
        out.send(SseEmitter.event().name(name).data(data));
    }
}
