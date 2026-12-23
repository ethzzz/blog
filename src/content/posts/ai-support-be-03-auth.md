---
title: "后端 03 · 在请求入口校验角色、订单归属与写入频率"
published: 2026-12-23T21:03:00+08:00
description: "用 Spring MVC 构建 Actor，在服务端过滤买家视图，并用 Redis 限制工作区写入。"
tags: [项目实战, AI全栈, Java, Spring Boot]
category: AI电商智能客服实战
draft: false
---

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

把「通过退款」按钮从消费者页面移除之后，仍要回答一个问题。有人直接发送 approve，服务端会发生什么？先在 `Api.java` 建立统一的请求上下文。

## 每个请求带上谁和哪间店

```java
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
```

Spring 负责把工作区头解析为 UUID。健康探针跳过身份检查。公开体验允许在三种角色间切换，私有模式要求对应角色口令，并把买家固定到 B01。工作区标识用于区分演练数据，本身不能证明身份。真正的店铺应从登录会话确定组织、员工和会员关系。

## 把读和写分开验权

买家发送、评价、申请时都会走 `Actor.own`。它先检查角色，再用当前工作区的票据核对 buyer 字段。审核分支单独要求 agent 或 admin。读接口同样需要裁剪。

```java
Desk visible(String role,String buyer) {
    if("buyer".equals(role)){
        tickets=tickets.stream().filter(t->t.buyer.equals(buyer)).toList();
        tickets.forEach(t->{ t.note=""; t.job=""; });
        members=members.stream().filter(m->m.id().equals(buyer)).toList();
    }
    return this;
}
```

公开模式的 profiles 供切换虚构用户，desk 内只保留自己的工单。内部备注与退款任务号在 Java 侧已经清空。不要把完整的内部对象发给浏览器再用样式隐藏。

## 验证拒绝路径

在终端中给同一个演练空间发送越权请求，下面用 Bash。预期是 HTTP 403。

```bash
curl -i http://127.0.0.1:8798/api/action \
  -H 'X-Workspace: 93d23969-302e-4720-8db9-25c11af9c751' \
  -H 'X-Role: buyer' -H 'Content-Type: application/json' \
  -d '{"op":"approve","id":"QJ23454"}'
```

把 op 改成 apply 并加上原因，带 `X-Buyer: B02` 再试，会触发归属校验。Redis 的 Lua 脚本在第一次增加计数时设置 60 秒过期，超过 60 次 POST 返回 429。三个端共用这个额度。公开环境若需要抵御大量新建空间，还要在网关增加来源限流。

---

[上一篇](/blog/posts/ai-support-be-02-schema/) · [回到三端实战目录](/blog/ai-support/) · [下一篇](/blog/posts/ai-support-be-04-ticket/)
