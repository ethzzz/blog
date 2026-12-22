---
title: '后端 04 · 接入大模型和 HTTP 服务'
published: 2026-12-22T21:24:00+08:00
description: '实现兼容 Chat Completions 的模型调用和固定地址查询，用本地模拟服务复现重试和输出异常。'
tags: [项目实战, AI全栈, Java, Spring Boot, MySQL]
category: AI工作流实战
draft: false
---

[AI 工作流实战目录](/blog/ai-workflow/) · [在线演练](https://haolo.cloud/ai-workflow/) · [下载完整源码](/blog/ai-workflow/source.tar.gz)

工单模板中有一个 AI 节点。在公开演练里输入“无法支付”，它会稳定输出“紧急”。要让“本周出现三次相同投诉，请结合业务影响判断优先级”这样的提示词真正生效，需要把渲染后的内容交给模型。本篇先用可验证的模拟服务跑通协议，再切换到自己的网关。

## 1. 让地址由部署者配置

`Connectors.java` 从环境变量读取模型地址、名称、令牌以及固定查询服务地址。前端只提交节点模板。这样可以在不同环境复用一张图，也能限制用户能向哪些服务发送参数。

```java
if ((!model.isEmpty() || !key.isEmpty() || !base.isEmpty())
        && (key.isEmpty() || model.isEmpty() || base.isEmpty())) {
    throw new IllegalArgumentException("请同时配置 MODEL_NAME、MODEL_BASE_URL 和 MODEL_API_KEY");
}
if ((!base.isEmpty() || !lookup.isEmpty() || !accessKey.isEmpty()) && accessKey.length() < 24) {
    throw new IllegalArgumentException("私有连接器需要至少 24 字符的 FLOW_ACCESS_KEY");
}
for (String url : List.of(base, lookup)) {
    if (url.isBlank()) continue;
    URI uri = URI.create(url);
    if (uri.getHost() == null || uri.getUserInfo() != null || uri.getQuery() != null
            || uri.getFragment() != null || !List.of("http", "https").contains(uri.getScheme())) {
        throw new IllegalArgumentException("连接器地址需要使用 HTTP(S)，请移除凭据和查询参数");
    }
}
```

三个模型配置必须一起出现。使用外部连接器时还要设置至少 24 字符的独立访问密钥。地址不能带用户名、密码、查询串或片段。部署者仍需确认所配服务可信，并限制其网络访问范围。

## 2. 检查请求和返回格式

```java
String classify(String prompt, String value) throws IOException, InterruptedException {
    if (!live()) return URGENT.matcher(value).find() ? "紧急" : "常规";
    var body = Map.of("model", model, "max_tokens", 400, "messages", List.of(
            Map.of("role", "system", "content", "按用户的任务要求输出纯文本结果。"),
            Map.of("role", "user", "content", prompt)));
    var request = HttpRequest.newBuilder(URI.create(base + "/chat/completions"))
            .header("Authorization", "Bearer " + key).header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body)));
    var data = json.readTree(send(request));
    String reply = data == null ? "" : data.path("choices").path(0).path("message").path("content").asText("");
    if (reply.isBlank()) throw new IOException("模型返回空内容");
    return reply.strip();
}
```

classify 收到两个值。prompt 是展开后的提示词，value 是上游原文。演练模式只对 value 匹配关键词，模型模式把 prompt 放到 user 消息，读取第一个候选答案。收到空回复会让节点失败，避免业务误以为模型做出了“常规”判断。

为了让下一步条件判断可靠，先要求“只回复紧急或常规”，再检查实际输出。这个示例使用包含匹配，模型若输出“不紧急”仍会命中“紧急”。正式派单可增加枚举校验，仅接受两个完整标签，其他值转人工复核。演练里的结束节点只生成文本。

## 3. 让只读查询可以重试

```java
String lookup(String value) throws IOException, InterruptedException {
    String url = lookup.isEmpty() ? "http://127.0.0.1:8080/api/sla" : lookup;
    if (value.length() > 500) throw new IOException("查询参数过长");
    return send(HttpRequest.newBuilder(URI.create(url + "?q=" + URLEncoder.encode(value, StandardCharsets.UTF_8))).GET());
}

private String send(HttpRequest.Builder builder) throws IOException, InterruptedException {
    var response = client.send(builder.timeout(Duration.ofSeconds(12)).build(), HttpResponse.BodyHandlers.ofString());
    if (response.statusCode() / 100 != 2 || response.body().length() > 65536) {
        throw new IOException("连接器响应异常");
    }
    return response.body();
}
```

内置 SLA 服务在应用容器内的 8080 端口。查询内容包含“紧急”时返回 P1，其余返回 P3。传给 GET 的 q 通过 UTF-8 编码，避免 A&B 被拆成两个参数。连接超时为 3 秒，单次请求设置 12 秒超时。服务会在读取响应后检查状态码和长度，仍应让上游限制响应体积。

`Engine.evaluate` 捕获 IOException。只有 HTTP 节点在第一次异常后等待 250 毫秒再尝试一次。模型只请求一次，避免重复计费。暂时的 503 可以通过重试恢复；若输入超过 500 字符，重试仍会失败，应缩短查询模板。

## 4. 不用真实密钥跑通私有路径

源码根目录的 tests 包含一个本地网关。下面用单独的 Compose 项目和 18796 端口，避免干扰默认实例。需要 Node.js 24 和 Bash。

```bash
FLOW_PORT=18796 docker compose -p flowdesk-check -f compose.yaml -f tests/mock.yaml up -d --build --wait
node tests/private.mjs
FLOW_PORT=18796 docker compose -p flowdesk-check -f compose.yaml -f tests/mock.yaml down
```

打开 `tests/stub.mjs`。模拟网关先校验 Bearer 请求头和模型名，再把提示词加上 echo 前缀返回。第一次查相同内容故意返回 503，第二次返回收到的查询值。

| 输入或操作 | 预期结果 | 能定位的问题 |
| --- | --- | --- |
| 不带入口密钥读版本 | 401 | 私有入口是否生效 |
| 中文和 A&B + 特殊符号 | 结束节点原样保留参数 | 提示词、JSON 与查询编码 |
| 首次 GET 返回 503 | 节点 attempts 为 2，流程成功 | 重试条件与上限 |
| 输入 EMPTY | AI 节点失败，attempts 为 1 | 空内容是否被误当成有效结果 |

## 5. 切换自己的网关

在私有环境复制 `dev.env.example` 为 `.env`，保留已有的数据库配置，按实际情况填入以下字段。示意值需要替换，切勿把密钥放入节点文本或提交到仓库。

```dotenv
MODEL_BASE_URL=https://gateway.example.com/v1
MODEL_NAME=your-model
MODEL_API_KEY=replace-with-model-token
FLOW_ACCESS_KEY=replace-with-a-long-random-private-key
```

执行 `docker compose up -d --wait`，访问 `/api/health` 确认 live 和 private 为 true。浏览器输入的是 FLOW_ACCESS_KEY，模型令牌只由服务端使用。LOOKUP_URL 留空时仍走内置查询。用虚构材料逐个验证提示词与分支，确认网关收到的内容符合数据使用要求。

---

[后端 03 · 并行执行、条件分支和逐行循环](/blog/posts/ai-workflow-be-03-engine/) · [后端 05 · 保存执行现场，推送进度与失败续跑](/blog/posts/ai-workflow-be-05-recovery/)
