---
title: '后端 10 · 串联 SSE、审计、缓存与定时日报'
published: 2026-12-23T18:30:00+08:00
description: '从提交问题到报告落库，约束并发、隔离工作区、配置 Redis 和每日任务。'
tags: [项目实战, AI全栈, Java, Spring AI, 数据分析]
category: AI智能数据分析实战
draft: false
---

[智能数据分析实战目录](/blog/ai-bi/) · [在线打开 Prism BI](https://haolo.cloud/ai-bi/) · [下载完整源码和电商 CSV](/blog/ai-bi/source.tar.gz)

分析任务既可能在几十毫秒内从缓存命中，也可能等待数秒的模型响应。接口需要让页面知道任务进行到哪一步，还要在用户关闭页面后能回查运行记录。本章将各个服务串起来。

## 1. 先确认请求归属

`Api.owner` 校验工作区 UUID、可选的入口密钥和店铺编号。Redis 用 INCR 和首次 EXPIRE 做 60 秒窗口计数。每工作区最多 120 次业务请求，读取和写入都计数。问数另有六个在途席位，入口饱和返回 HTTP 429。公开演练的 UUID 由浏览器生成，不能替代真实组织账号。

追问时读取原计划必须同时匹配工作区、店铺与成功记录。打开 `Reports.java` 核对查询条件。

```java
Plan saved(UUID owner,String source,UUID id) throws Exception {
    String plan=db.meta.query("""
        SELECT plan::text FROM audit WHERE owner=? AND source=? AND id=? AND state='ok'
        """,(r,i)->r.getString(1),owner,source,id).stream().findFirst()
        .orElseThrow(()->new ResponseStatusException(HttpStatus.NOT_FOUND,"查询不存在或已过期"));
    return json.readValue(plan,Plan.class);
}
```

## 2. 用 SSE 交付最终结果

```java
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
```

拿到席位后启动 Java 21 虚拟线程。progress 说明当前阶段，result 返回记录编号、报告和词典候选。进入事件流之前的参数错误使用 HTTP 状态码，已经开始推送后遇到的业务错误改发 problem。finally 归还席位并关闭事件流。记录在发送结果前写入，避免客户端收到编号却查不到历史。

## 3. 选择缓存边界

```java
Result run(String source,Plan p) throws Exception {
    db.requireShop(source);
    p.validate(db.filters.get(source));
    LocalDate end=db.anchors.get(source), start=end.minusDays(p.days()-1);
    String key="prism:v1:"+source+":"+end+":"+json.writeValueAsString(p);
    String cached=redis.opsForValue().get(key);
    if(cached!=null) return json.readValue(cached,Result.class);
    Query query=compile(p,end);
```

同店同计划共用五分钟的聚合结果，用户问题和工作区不放入这个值。提问仍会走计划生成和审计，所以重复执行模型问题仍会调用模型。若未来不同用户只能看不同地区，必须在查询前注入授权范围并把权限版本纳入缓存键。当前两个店铺都只有公开样本。

## 4. 生成经营日报

```java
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
```

Spring 启动完成后先生成一份日报，之后每天北京时间 08:00 刷新。以店铺为键更新最近一份结果，报告的交易日来自样本截止日，generated 表示实际生成时间。清理任务一并删除七天前的审计记录。

在本地执行 `docker compose restart app`，恢复后刷新日报。预期生成时间更新而交易日不变。再问一个超出 90 天范围的问题，检查历史中的未完成记录。两项实验分别验证定时任务入口与失败审计。

---

[后端 09 · 定位下滑城市与异常波动](/blog/posts/ai-bi-be-09-drops/) · [前端 01 · 搭建 React 数据分析工作区](/blog/posts/ai-bi-fe-01-state/)
