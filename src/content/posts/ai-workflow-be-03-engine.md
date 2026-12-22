---
title: '后端 03 · 并行执行、条件分支和逐行循环'
published: 2026-12-22T21:23:00+08:00
description: '用两个线程池运行工作流，追踪分支跳过规则和汇合顺序，给变量展开与批处理加上限。'
tags: [项目实战, AI全栈, Java, Spring Boot, MySQL]
category: AI工作流实战
draft: false
---

[AI 工作流实战目录](/blog/ai-workflow/) · [在线演练](https://haolo.cloud/ai-workflow/) · [下载完整源码](/blog/ai-workflow/source.tar.gz)

这次把两种图交给同一段执行代码。工单分流只有一个结束节点真正产生输出，服务摘要则需要两路结果。要同时支持这两种行为，先决定何时能调度一个节点，再决定该次输入是否激活它。

## 1. 分开调度线程和节点线程

打开 `Engine.java`。调度任务需要等待子任务完成。若它们共享一个很小的固定线程池，多个流程可能同时占满线程并等待排在自己后面的节点。

```java
private final ExecutorService jobs = Executors.newFixedThreadPool(3);
private final ExecutorService workers = Executors.newFixedThreadPool(6);
private final Semaphore capacity = new Semaphore(9);
```

jobs 最多推进 3 个流程，workers 同时执行最多 6 个节点。提交前尝试获取许可，最多接纳 9 个在途运行。拿不到许可时返回 429。任务提交失败和正常结束都要释放许可，否则多次异常后服务将无法再接单。

## 2. 先提交一层，再等待结果

```java
for (var layer : layers) {
    var snapshot = Map.copyOf(done);
    var pending = layer.stream().filter(n -> !snapshot.containsKey(n.id())).toList();
    if (pending.isEmpty()) continue;
    for (Block node : pending) {
        done.put(node.id(), new Step(node.id(), node.label(), "running", "", "", 0, 0));
    }
    store.update(owner, id, "running", done.values());
    var tasks = pending.stream().map(node -> CompletableFuture.supplyAsync(
            () -> evaluate(node, graph.incoming(node.id()), snapshot, input), workers)).toList();
    for (var task : tasks) {
        Step step = task.join();
        done.put(step.id(), step);
    }
    if (done.values().stream().anyMatch(s -> s.state().equals("failed"))) {
        store.update(owner, id, "failed", done.values());
        return;
    }
    store.update(owner, id, "running", done.values());
}
store.update(owner, id, "success", done.values());
```

关键在 `toList()` 的位置。先将所有 supplyAsync 提交，再逐个 join，两个并行节点已经有机会同时工作。如果在同一条惰性流里紧接着 join，可能会变成提交一个就等待一个。

本层所有任务只读同一份 snapshot。调度线程独自更新 done，在开始和整层结束时各写一次进度。这样汇合节点读取的是完整的一层，即便 HTTP 比文本处理慢，也不会拿到半份摘要。代价是独立的快分支也要等这一层最慢的节点。

## 3. 条件结果决定哪些边有效

```java
private Step evaluate(Block node, List<Link> incoming, Map<String, Step> done, String input) {
    long start = System.nanoTime();
    var parents = incoming.stream().filter(edge -> {
        Step parent = done.get(edge.source());
        return parent.state().equals("ok") && (edge.port().equals("out") || edge.port().equals(parent.output()));
    }).map(edge -> done.get(edge.source())).toList();
    if (!incoming.isEmpty() && parents.isEmpty()) {
        return new Step(node.id(), node.label(), "skipped", "", "", 0, 0);
    }
    String previous = parents.isEmpty() ? input :
            parents.stream().map(Step::output).collect(Collectors.joining("\n"));
    Map<String, String> variables = new HashMap<>();
    done.values().stream().filter(s -> s.state().equals("ok")).forEach(s -> variables.put(s.id(), s.output()));
    variables.put("input", input);
    variables.put("prev", previous);
```

父步骤必须成功。普通边直接通过，条件边要求端口与父步骤输出一致。存在入边但没有有效父步骤就返回 skipped，后续节点也会继续排除该支路。只要汇合点还有一条有效入边，它就能运行。

手工追踪“无法支付”。priority 在演练模式输出“紧急”，route 用 `previous.contains(resolved)` 判断是否包含配置词，输出 yes。urgent 通过 yes 端口拿到的 `{{prev}}` 是 yes。如果要展示工单原文，必须改用 `{{input}}`。这也是模板里的结束节点显式引用原始输入的原因。

多个有效父步骤的输出按入边在数组中的顺序用换行连接。为了避免重新连线改变报告格式，摘要模板直接写 `{{policy}}` 和 `{{lines}}`，并在两者之间插入小标题。

## 4. 一次展开变量，逐行处理列表

```java
private static String eachLine(String template, String source, Map<String, String> variables) {
    List<String> lines = source.lines().filter(line -> !line.isBlank()).toList();
    if (lines.size() > 20) throw new IllegalArgumentException("逐行循环最多处理 20 行");
    var outputs = new ArrayList<String>();
    for (String line : lines) {
        variables.put("item", line);
        outputs.add(render(template, variables));
    }
    return String.join("\n", outputs);
}

private static String render(String template, Map<String, String> variables) {
    var matcher = SLOT.matcher(template);
    StringBuilder text = new StringBuilder();
    while (matcher.find()) {
        String value = variables.get(matcher.group(1));
        if (value == null) throw new IllegalArgumentException("变量所在的分支未执行：" + matcher.group(1));
        matcher.appendReplacement(text, Matcher.quoteReplacement(value));
        if (text.length() > 4000) throw new IllegalArgumentException("变量展开超过 4000 字");
    }
    matcher.appendTail(text);
    if (text.length() > 4000) throw new IllegalArgumentException("变量展开超过 4000 字");
    return text.toString();
}
```

模板匹配器只遍历原模板。变量值中的美元符号和反斜线经 `Matcher.quoteReplacement` 处理，用户输入里的 `{{input}}` 也不会再次被解释。不可用变量会让步骤失败，便于定位被跳过的上游。原始输入最多 2000 字符，合并文本、展开结果和节点输出分别受 4000 字符限制。

map 对每个非空行设置 item，再逐行渲染同一份模板。一个输入包含两行文字和一行空白时，只应得到两项。这里的批处理面向文本转换，循环体不会调用其他节点。

## 5. 做一次可控失败

选择「并行生成服务摘要」。先输入两行文字，在运行面板核对 policy、lines 和 summary 的输出。然后把以下命令生成的 21 行粘贴进去。

```bash
node -e "console.log(Array.from({length:21},(_,i)=>'请求'+i).join('\n'))"
```

此时查询参数仍短于 500 字符，HTTP 可以成功，lines 会因为超过 20 行失败。流程停在第二层，summary 和 result 没有执行。对比工单分流中的 skipped，可以看到两种有区别的情况。前者是失败后尚未调度，后者是条件判断明确排除了那条路径。保留这条失败记录，后面用它验证续跑。

---

[后端 02 · 把画布编译成可执行的 DAG](/blog/posts/ai-workflow-be-02-dag/) · [后端 04 · 接入大模型和 HTTP 服务](/blog/posts/ai-workflow-be-04-connectors/)
