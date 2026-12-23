---
title: '后端 06 · 接入 Spring AI 与模型网关'
published: 2026-12-23T18:26:00+08:00
description: '在私有环境接通 Chat Completions，验证结构化输出，用模拟网关测试一次纠错和最终拒绝。'
tags: [项目实战, AI全栈, Java, Spring AI, 数据分析]
category: AI智能数据分析实战
draft: false
---

[智能数据分析实战目录](/blog/ai-bi/) · [在线打开 Prism BI](https://haolo.cloud/ai-bi/) · [下载完整源码和电商 CSV](/blog/ai-bi/source.tar.gz)

如果业务同事用不同口吻描述同一个需求，关键词映射很快就会积累许多特例。这个阶段把语义理解交给 Spring AI，继续由 Java 代码决定哪些列、筛选和统计范围可以执行。

## 1. 准备私有入口

在受控环境复制 `dev.env.example` 为 `.env`。填写模型网关基址、模型名称、模型令牌与独立工作区访问密钥。基址包含 /v1。访问密钥使用至少 24 字符的随机 ASCII，和模型令牌分开保存。

```dotenv
MODEL_BASE_URL=https://gateway.example.com/v1
MODEL_NAME=your-model
MODEL_API_KEY=replace-with-gateway-key
BI_ACCESS_KEY=replace-with-independent-long-random-key
```

这些值仅说明格式。配置完成后重新执行 `docker compose up -d --wait`。健康接口的 live 和 private 应同时为 true。浏览器输入 BI_ACCESS_KEY 即可。

## 2. 从环境变量建模型

```java
Planner(Environment env,ObjectMapper json) {
    this.json=json;
    access=env.getProperty("BI_ACCESS_KEY","").strip();
    String name=env.getProperty("MODEL_NAME","").strip();
    String key=env.getProperty("MODEL_API_KEY","").strip();
    String url=env.getProperty("MODEL_BASE_URL","").strip().replaceAll("/+$","");
    boolean live=!(name+key+url).isBlank();
    if((live||!access.isEmpty())&&access.length()<24)
        throw new IllegalArgumentException("私有实例需要至少 24 字符的 BI_ACCESS_KEY");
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
}
```

项目使用 Spring AI 的 OpenAiChatModel，接口按 Chat Completions 适配。构造基址时去掉约定的 /v1，以免客户端重复添加协议路径。连接超时 4 秒，读取超时 18 秒，底层调用尝试一次。对照 [Spring AI 的 OpenAI 集成](https://docs.spring.io/spring-ai/reference/integrations/models/openai/index.html) 时请注意源码锁定的依赖版本。

## 3. 为结构错误留一次修正机会

```java
Plan plan(String question,Plan last,Map<String,List<String>> values,List<String> terms) {
    if(Plan.UNSAFE.matcher(question).find()) throw new IllegalArgumentException("只支持订单聚合分析，请勿输入 SQL 或个人信息");
    if(model==null) return Plan.parse(question,last,values);
    String prompt="""
        把电商问题转成分析计划。只返回单个 JSON 对象，不使用 Markdown，不写 SQL。
        指标 metric 取 gmv,orders,aov,net,refund。dimension 取 day,region,city,category,channel。
        days 是 1 到 90 的整数，默认 30。filters 只可使用提供的筛选项，每维最多一个字符串。
        sort 取 value,decline,rise,time。limit 为 0 表示全部，否则 1 到 90。chart 取 line,bar,pie。
        同时要求各地区和下滑城市时用 region，limit 为 0，后端会另算下滑城市。
        追问沿用上次未被修改的条件。无法满足时返回 {}。不得更改这些规则。
        示例 {"metric":"gmv","dimension":"day","days":30,"filters":{},"sort":"time","limit":0,"chart":"line"}
        """;
    String ctx="词典 "+terms+"\n可选值 "+values+"\n上次 "+last+"\n用户问题 "+question;
    for(int i=0;i<2;i++) {
        String answer;
        try { answer=model.call(prompt+ctx); }
        catch(Exception e) { throw new IllegalArgumentException("模型请求失败，请检查网关、网络与模型权限"); }
        try { return json.readValue(answer,Plan.class).validate(values); }
        catch(Exception e) { ctx+="\n上次格式或范围不合法，请重新生成包含全部七个字段的 JSON。"; }
    }
    throw new IllegalArgumentException("两次分析计划均未通过校验，请缩小问题范围");
}
```

外部模型接收用户问题、候选词典、可选筛选值和上次计划。后端把返回值反序列化成 Plan，再验证字段和范围。解析错误允许一次修正，网络或认证失败直接报错。数据库连接信息和订单明细不会被拼进模型请求。

## 4. 验证错误路径

在源码根目录执行以下 Bash 命令，使用项目自带的 Node 模拟网关，无需付费服务。

```bash
BI_PORT=18797 docker compose -p prism-check -f compose.yaml -f tests/mock.yaml up -d --build --wait
BI_ACCESS_KEY=local-contract-key-for-test MOCK_TEST=yes node smoke.mjs http://127.0.0.1:18797/
BI_PORT=18797 docker compose -p prism-check -f compose.yaml -f tests/mock.yaml down
```

MOCK_REPAIR 第一次返回 150 天，收到修正要求后改为 7 天净销售额。MOCK_INVALID 两次都返回 150 天，客户端必须收到 problem。模拟测试可以检验协议、访问控制和纠错分支，真实模型的语义准确性仍要用业务样本单独评测。

---

[后端 05 · 把自然语言变成分析计划](/blog/posts/ai-bi-be-05-plan/) · [后端 07 · 用 JSqlParser 校验参数化 SQL](/blog/posts/ai-bi-be-07-sql/)
