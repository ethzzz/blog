---
title: '后端 02 · 把画布编译成可执行的 DAG'
published: 2026-12-22T21:22:00+08:00
description: '先校验连线和端口，再用拓扑分层计算祖先集合，阻止环路、断线和跨分支误引用。'
tags: [项目实战, AI全栈, Java, Spring Boot, MySQL]
category: AI工作流实战
draft: false
---

[AI 工作流实战目录](/blog/ai-workflow/) · [在线演练](https://haolo.cloud/ai-workflow/) · [下载完整源码](/blog/ai-workflow/source.tar.gz)

在「并行生成服务摘要」里，把“整理反馈清单”拖到“合并并行结果”下方。运行顺序会变吗？坐标只决定显示位置，决定执行顺序的是连线。本篇把浏览器提交的图转换为一组有序的层，同一层的节点可以同时执行。

## 1. 把连线端口保存在数据里

打开 `service/src/main/java/cloud/haolo/flow/Workflow.java`。

```java
record Workflow(String name, List<Block> nodes, List<Link> edges) {
    record Block(String id, String kind, String label, String text, double x, double y) {}
    record Link(String source, String target, String port) {}
    record Step(String id, String label, String state, String input, String output, long ms, int attempts) {}
    record Run(String id, long version, String input, String state, List<Step> steps, String created) {}
    record Start(long version, String input, String resume) {}
    record Version(long id, String name, String created) {}
```

Block 的 id 是变量名，label 是展示名称，text 是节点配置，kind 选择执行方法。Link 保存出口 port，否则重新打开图时无法判断哪条边表示“匹配”。普通节点出口为 out，条件节点用 yes 和 no。两个出口可以通往不同的结束节点。

保存前先建立 `byId` 索引。工作流名最多 60 字符，图包含 2 至 30 个节点、最多 60 条边。节点标识以小写字母开头，最长 24 字符，后续可含数字和下划线，排除 input、item 和 prev。提前限制规模能让后续使用简单的集合扫描。

## 2. 先排除局部错误

想象有人把紧急分支的线删了，图仍然没有环，但某些工单将得不到结果。为此需要在拓扑排序前检查端点与出入口。

```java
check(nodes.stream().filter(n -> n.kind().equals("start")).count() == 1, "需要且仅允许一个开始节点");
check(nodes.stream().anyMatch(n -> n.kind().equals("end")), "请添加结束节点");
Set<Link> seen = new HashSet<>();
for (Link edge : edges) {
    check(edge != null && byId.containsKey(edge.source()) && byId.containsKey(edge.target()), "连线端点不存在");
    check(seen.add(edge), "连线重复");
    boolean branch = byId.get(edge.source()).kind().equals("condition");
    check(branch ? "yes".equals(edge.port()) || "no".equals(edge.port()) : "out".equals(edge.port()),
            "连线出口无效");
}
for (Block node : nodes) {
    String id = node.id();
    var outgoing = edges.stream().filter(e -> e.source().equals(id)).toList();
    check(incoming(id).isEmpty() == node.kind().equals("start"), node.label() + " 的输入连接有误");
    check(outgoing.isEmpty() == node.kind().equals("end"), node.label() + " 的输出连接有误");
    if (node.kind().equals("condition")) {
        check(outgoing.stream().map(Link::port).distinct().count() == 2, node.label() + " 需要连接两条分支");
    }
}
```

这里的等式值得单独读。`incoming(id).isEmpty() == node.kind().equals("start")` 要求开始节点没有输入，其他所有节点都要有输入。类似地，只有结束节点允许没有输出。端口类型已在前面的循环检查过，因此条件节点不同端口数为 2 就说明 yes 和 no 均有去向。

## 3. 分层时顺便计算变量作用域

先把所有前驱都已处理的节点收成 ready，再统一登记这一层。用 ancestors 的键表示已处理，用值记录从开始到当前节点的所有上游标识。

```java
List<List<Block>> result = new ArrayList<>();
Map<String, Set<String>> ancestors = new HashMap<>();
while (ancestors.size() < nodes.size()) {
    List<Block> ready = nodes.stream().filter(n -> !ancestors.containsKey(n.id()))
            .filter(n -> incoming(n.id()).stream().allMatch(e -> ancestors.containsKey(e.source()))).toList();
    check(!ready.isEmpty(), "连线形成环，请断开回边。批量处理请使用逐行循环");
    for (Block node : ready) {
        Set<String> upstream = new HashSet<>();
        for (Link edge : incoming(node.id())) {
            upstream.add(edge.source());
            upstream.addAll(ancestors.get(edge.source()));
        }
        var slots = SLOT.matcher(node.text());
        while (slots.find()) {
            String key = slots.group(1);
            check(upstream.contains(key) || key.equals("input") || key.equals("prev")
                    || key.equals("item") && node.kind().equals("map"),
                    node.label() + " 引用了不可用变量 " + key);
        }
        ancestors.put(node.id(), upstream);
    }
    result.add(ready);
}
return result;
```

跟着并行模板手推一次。第一轮只有 start 没有前驱。第二轮 policy 和 lines 的前驱都是 start，它们同时进入 ready。第三轮 summary 需要两者，第四轮 result 等待 summary。

| 层 | 可执行节点 | 其中一个节点可引用的上游 |
| --- | --- | --- |
| 0 | start | 空集合 |
| 1 | policy、lines | lines 只能引用 start |
| 2 | summary | start、policy、lines |
| 3 | result | start、policy、lines、summary |

为什么先收集 ready？如果边遍历边登记，排在数组后面的子节点有机会在同一轮看见刚写入的父节点。层划分就会随数组顺序变化，下一篇并行执行时可能读不到值。

当还有节点未处理、却找不到任何 ready 时，必然存在一组相互等待的节点。逐行循环封装在 map 内部，画布仍然保持有向无环图，也就是 DAG。当前实现每轮会扫描节点和边。若以后放开节点数量限制，可以用入度计数和邻接表替换重复扫描。

## 4. 验收三个错误

在工作台选择并行模板，每次修改后点「保存版本」，验证完再还原。

1. 从 summary 底部拉一条线回 lines 顶部。两者互相等待，应提示环路。
2. 在 lines 模板写 `{{policy}}`。它们虽然有共同起点，但一个无法沿连线到达另一个，应提示不可用变量。
3. 把 summary 的模板改成 `{{item}}`。item 只存在于逐行循环内部，应被拒绝。改回 `{{lines}}` 就能保存。

最后还有一类错误必须留到运行时。汇合点可能引用了拓扑上的祖先，但那条分支恰好被跳过。保存时无法预知本次输入会走哪一边，执行器需要在展开变量时报告缺失。

---

[后端 01 · 搭建 Spring Boot 服务与版本库](/blog/posts/ai-workflow-be-01-setup/) · [后端 03 · 并行执行、条件分支和逐行循环](/blog/posts/ai-workflow-be-03-engine/)
