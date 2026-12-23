---
title: "后端 09 · 实现人工接管、回复建议与内部备注"
published: 2026-12-23T21:09:00+08:00
description: "区分草稿生成与正式发送，限制关闭会话的时机，并向其他标签页分发更新信号。"
tags: [项目实战, AI全栈, Java, Spring Boot]
category: AI电商智能客服实战
draft: false
---

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

接管后客服需要时间核对。生成建议时若立即写入聊天记录，买家就会读到还未审核的措辞。我们将建议设计成一次返回文本的请求，把实际发送保留在命令入口。

## 先定义坐席能执行的动作

```java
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
```

接管会写一条系统消息。回复要求当前状态为 human，关闭和交回机器人还要求没有未完成的退款。备注直接写入 note，后续读取时按角色移除。这个练习仅有统一的客服角色，多名真实坐席需要增加处理人 ID 并检查转派权限。

## 建议取哪一条问题

```java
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
```

最近一条记录可能是「人工已接入」。倒序查找买家的发言能跳过系统事件。找不到就从物流进度入手。生成过程没有调用 store.change，坐席可以自由编辑。触发并发上限时仍可手动输入回复。

## 如何让买家及时看到变化

```java
public void afterConnectionClosed(WebSocketSession session,CloseStatus status){ sessions.remove(session); }
void refresh(String space){
    sessions.forEach((session,id)->{
        if(id.equals(space)) try {
            synchronized(session){session.sendMessage(new TextMessage("refresh"));}
        } catch(Exception e){sessions.remove(session);}
    });
}
```

`Events` 在连接的首帧读取空间 UUID。事务成功后，只向同空间的连接发送 refresh，浏览器再次用自己的请求头读取视图。这条连接不会携带备注原文。断开连接时移除会话，发送失败也清理引用。

打开两个角色标签页。接管后点生成建议，买家端不应新增消息。修改建议再发送，买家只应读到修改后的内容。写入备注后检查消费者请求的返回体，note 应为空。多实例部署还要用共享事件通道把通知转给持有连接的实例。

---

[上一篇](/blog/posts/ai-support-be-08-stream/) · [回到三端实战目录](/blog/ai-support/) · [下一篇](/blog/posts/ai-support-be-10-outbox/)
