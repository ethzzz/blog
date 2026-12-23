---
title: "后端 07 · 接入兼容网关并手动执行工具调用"
published: 2026-12-23T21:07:00+08:00
description: "配置受控模型模式，限定工具白名单和调用次数，用本地网关替身验证结果回填。"
tags: [项目实战, AI全栈, Java, Spring Boot]
category: AI电商智能客服实战
draft: false
---

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

把本地规则换成大模型后，需要回答三个问题。什么配置会启动模型？模型看到了哪些数据？它选择工具后，谁负责执行？打开 `Assistant` 构造方法逐项确认。

## 准备私有演练环境

复制 `dev.env.example` 为 `.env`。写入以 `/v1` 结尾的 HTTPS 网关、支持工具调用的模型名与服务端密钥，同时给 BUYER_KEY、AGENT_KEY、ADMIN_KEY 分别生成至少 24 位的不同随机字符。不要把这些值放进 Vite 的环境或提交到源码。

```java
boolean live=!(name+key+url).isBlank();
restricted=live||keys.values().stream().anyMatch(s->!s.isEmpty());
if(restricted&&(keys.values().stream().anyMatch(s->s.length()<24)||new HashSet<>(keys.values()).size()!=3))
    throw new IllegalArgumentException("私有模式需要三个互异且至少 24 字符的角色密钥");
if(!live) { model=null; return; }
if(name.isEmpty()||key.isEmpty()||!url.matches("https?://[^?#@]+/v1"))
    throw new IllegalArgumentException("请配置模型名称、密钥和以 /v1 结尾的网关地址");
var http=new SimpleClientHttpRequestFactory();
http.setConnectTimeout(Duration.ofSeconds(4));
http.setReadTimeout(Duration.ofSeconds(18));
var api=OpenAiApi.builder().baseUrl(url.substring(0,url.length()-3)).apiKey(key)
    .restClientBuilder(RestClient.builder().requestFactory(http)).build();
model=OpenAiChatModel.builder().openAiApi(api)
    .retryTemplate(RetryTemplate.builder().maxAttempts(1).build())
    .defaultOptions(OpenAiChatOptions.builder().model(name).temperature(0.0).build()).build();
```

设置任一模型字段便进入完整性检查。构造 SDK 前移除尾部 /v1，避免重复路径。执行 `docker compose up -d --build --wait`，健康接口应显示 live 和 restricted 都为 true。三端分别输入自己的口令，买家固定 B01。

## 把一次工具往返拆成两段

提示词包含商品、命中的一篇文章、最近六条消息和问题。连接外部模型意味着这些内容可能被传到对应服务端，请只用演练数据。

```java
var tools=ToolCallbacks.from(f);
var options=OpenAiChatOptions.builder().model(name).toolCallbacks(Arrays.asList(tools))
    .internalToolExecutionEnabled(false).temperature(0.0).build();
var message=model.call(new Prompt(prompt,options)).getResult().getOutput();
String text=message.getText();
List<String> evidence=new ArrayList<>();
for(var call:message.getToolCalls().stream().limit(2).toList()){
    var tool=Arrays.stream(tools).filter(c->c.getToolDefinition().name().equals(call.name())).findFirst().orElseThrow();
    evidence.add(tool.call("{}"));
}
if(!evidence.isEmpty())text=model.call(prompt+"\n只读查询结果："+evidence+"\n请依据查询结果直接回答。");
if(text==null||text.isBlank())throw new IllegalStateException("模型未返回文字");
return new Advice(text.substring(0,Math.min(600,text.length())),"模型 · "+doc.title()+(evidence.isEmpty()?"":" · 只读工具"));
```

第一次请求带工具定义并关闭内部自动执行。代码只在注册过的回调中按名字匹配，最多处理两个调用，用固定空参数读取当前单。若拿到证据，第二次请求只负责根据事实作答。没有工具调用时直接取首轮文字。模型异常时聊天提供人工入口，坐席建议则提示自行回复。

## 没有 API Key 也能验证协议

在没有私有配置的源码目录先完成一次标准构建，然后用 Bash 启动独立项目。

```bash
export CARE_PORT=18798
docker compose -p qiji-check -f compose.yaml -f tests/mock.yaml up -d --no-build --wait
CARE_MOCK=yes node smoke.mjs http://127.0.0.1:18798/
docker compose -p qiji-check -f compose.yaml -f tests/mock.yaml down
```

`tests/stub.mjs` 模拟兼容网关。只有第二轮收到查单结果，测试才会识别成功标记。这个测试验证请求协议与应用代码。接入自己的服务商后，还需复核模型是否正确选工具、是否编造到货时间。

---

[上一篇](/blog/posts/ai-support-be-06-tools/) · [回到三端实战目录](/blog/ai-support/) · [下一篇](/blog/posts/ai-support-be-08-stream/)
