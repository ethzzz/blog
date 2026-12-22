package cloud.haolo.flow;

import static cloud.haolo.flow.Workflow.*;
import jakarta.annotation.PreDestroy;
import java.io.IOException;
import java.util.*;
import java.util.concurrent.*;
import java.util.regex.Matcher;
import java.util.stream.Collectors;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

@Service
final class Engine {
    private final Repository store;
    private final Connectors connectors;
    private final ExecutorService jobs = Executors.newFixedThreadPool(3);
    private final ExecutorService workers = Executors.newFixedThreadPool(6);
    private final Semaphore capacity = new Semaphore(9);

    Engine(Repository store, Connectors connectors) {
        this.store = store;
        this.connectors = connectors;
    }

    @PreDestroy
    void shutdown() {
        jobs.shutdownNow();
        workers.shutdownNow();
    }

    String start(String owner, Start request) {
        check(request.input() != null && !request.input().isBlank() && request.input().length() <= 2000,
                "请提供 1 至 2000 字的运行输入");
        Workflow graph = store.graph(owner, request.version());
        var layers = graph.layers();
        Map<String, Step> done = new LinkedHashMap<>();
        if (request.resume() != null && !request.resume().isBlank()) {
            Run previous = store.run(owner, request.resume());
            check(previous.version() == request.version() && previous.input().equals(request.input())
                    && Set.of("failed", "interrupted").contains(previous.state()), "续跑需要原版本、原输入和失败记录");
            previous.steps().stream().filter(s -> Set.of("ok", "skipped").contains(s.state()))
                    .forEach(s -> done.put(s.id(), s));
        }
        if (!capacity.tryAcquire()) throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "执行队列已满，请稍后重试");
        String id = UUID.randomUUID().toString();
        try {
            store.create(owner, id, request.version(), request.input());
            jobs.execute(() -> execute(owner, id, request.input(), graph, layers, done));
            return id;
        } catch (RuntimeException failure) {
            capacity.release();
            throw failure;
        }
    }

    private void execute(String owner, String id, String input, Workflow graph,
                         List<List<Block>> layers, Map<String, Step> done) {
        try {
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
        } catch (RuntimeException failure) {
            store.update(owner, id, "interrupted", done.values());
        } finally {
            capacity.release();
        }
    }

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
        String resolved = previous;
        int attempts = 0;
        try {
            if (previous.length() > 4000) throw new IllegalArgumentException("上游合并内容超过 4000 字");
            if (!node.kind().equals("map") && !node.kind().equals("start")) {
                resolved = render(node.text(), variables);
            }
            String output;
            while (true) {
                attempts++;
                try {
                    output = switch (node.kind()) {
                        case "start" -> input;
                        case "ai" -> connectors.classify(resolved, previous);
                        case "http" -> connectors.lookup(resolved);
                        case "condition" -> previous.contains(resolved) ? "yes" : "no";
                        case "map" -> eachLine(node.text(), previous, variables);
                        case "text", "end" -> resolved;
                        default -> throw new IllegalArgumentException("未知节点类型");
                    };
                    break;
                } catch (IOException error) {
                    if (attempts >= 2 || !node.kind().equals("http")) throw error;
                    Thread.sleep(250);
                }
            }
            if (output.length() > 4000) throw new IllegalArgumentException("输出超过 4000 字");
            return new Step(node.id(), node.label(), "ok", resolved, output, elapsed(start), attempts);
        } catch (Exception failure) {
            if (failure instanceof InterruptedException) Thread.currentThread().interrupt();
            String detail = failure instanceof IllegalArgumentException
                    ? failure.getMessage() : "连接器调用失败，请核对服务地址、模型授权与响应格式";
            return new Step(node.id(), node.label(), "failed", resolved.substring(0, Math.min(4000, resolved.length())),
                    detail, elapsed(start), attempts);
        }
    }

    private static long elapsed(long start) {
        return TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start);
    }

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
}
