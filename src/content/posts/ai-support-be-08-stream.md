---
title: "后端 08 · 用 SSE 传递进度，拦住接管后迟到的机器人回复"
published: 2026-12-23T21:08:00+08:00
description: "把模型等待移出事务，使用请求标记和会话状态二次检查保护人工接待。"
tags: [项目实战, AI全栈, Java, Spring Boot]
category: AI电商智能客服实战
draft: false
---

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

假设买家 10 点整发问，模型还在等待网关。两秒后客服接管，五秒后模型才返回。只在开始时检查一次 bot，会让买家同时收到两种答复。

## 先保证消息已写入

```java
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
```

`Api.chat` 接受 POST，创建 60 秒 SseEmitter，并尝试获取并发许可。先在短事务中检查归属、写消息和标记。关闭的会话收到新问题时重新进入接待。问题包含转人工时，同一事务内就能进入队列。校验失败必须归还许可。

## 等待模型时释放数据库锁

```java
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
```

虚拟线程负责后续查询。第一道标记检查省掉已过时的调用，第二道检查位于写事务内，防止等待过程中发生变化。`Ticket.say` 每次写消息都会清空 last。即使客服接管后又把会话交还给机器人，旧请求也无法仅凭 mode 相等写回。

这里的流传递送达和核对进度，完整答案持久化后才发 done。断开连接不能充当数据库回滚信号。客户端重连后应先读当前会话。

## 观察时序

用 Bash 开一个独立的演练空间，关闭 curl 的输出缓冲。

```bash
curl -N http://127.0.0.1:8798/api/chat \
  -H 'X-Workspace: 7fdc1f99-36bf-417b-9072-499ebb714873' \
  -H 'Content-Type: application/json' \
  -d '{"id":"QJ23454","text":"物流到哪了"}'
```

正常情况下先有两条 progress，再出现 done。把问题改为「转人工」，这次不需要核对知识库。若代理后一口气收到所有进度，检查 Nginx 缓冲和客户端是否使用了整包读取。

---

[上一篇](/blog/posts/ai-support-be-07-model/) · [回到三端实战目录](/blog/ai-support/) · [下一篇](/blog/posts/ai-support-be-09-agent/)
