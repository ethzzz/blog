package cloud.haolo.flow;

import java.util.*;
import java.util.regex.Pattern;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

record Workflow(String name, List<Block> nodes, List<Link> edges) {
    record Block(String id, String kind, String label, String text, double x, double y) {}
    record Link(String source, String target, String port) {}
    record Step(String id, String label, String state, String input, String output, long ms, int attempts) {}
    record Run(String id, long version, String input, String state, List<Step> steps, String created) {}
    record Start(long version, String input, String resume) {}
    record Version(long id, String name, String created) {}

    static final Pattern SLOT = Pattern.compile("\\{\\{([\\w-]+)}}");
    private static final Set<String> KINDS = Set.of("start", "ai", "http", "condition", "map", "text", "end");

    static void check(boolean valid, String message) {
        if (!valid) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, message);
    }

    List<Link> incoming(String id) {
        return edges.stream().filter(edge -> edge.target().equals(id)).toList();
    }

    List<List<Block>> layers() {
        check(name != null && !name.isBlank() && name.length() <= 60, "流程名称须为 1 到 60 个字符");
        check(nodes != null && nodes.size() >= 2 && nodes.size() <= 30, "流程需要 2 到 30 个节点");
        check(edges != null && edges.size() <= 60, "连线最多 60 条");
        Map<String, Block> byId = new LinkedHashMap<>();
        for (Block node : nodes) {
            check(node != null && node.id() != null && node.id().matches("[a-z][a-z0-9_]{0,23}")
                    && !Set.of("input", "item", "prev").contains(node.id()), "节点标识无效");
            check(byId.put(node.id(), node) == null, "节点标识重复");
            check(node.kind() != null && KINDS.contains(node.kind()), "未知节点类型");
            check(node.label() != null && !node.label().isBlank() && node.label().length() <= 40
                    && node.text() != null && node.text().length() <= 1500, "节点名称或配置过长、缺失");
            check(Math.abs(node.x()) <= 50000 && Math.abs(node.y()) <= 50000, "节点坐标超出范围");
            if (!node.kind().equals("start")) check(!node.text().isBlank(), node.label() + " 需要配置内容");
        }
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
    }
}
