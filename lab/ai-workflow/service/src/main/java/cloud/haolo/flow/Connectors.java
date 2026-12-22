package cloud.haolo.flow;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.*;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;

@Component
final class Connectors {
    private static final Pattern URGENT = Pattern.compile("无法|宕机|故障|紧急|中断|崩溃|不可用|失败|报警|异常|超时|urgent|outage", Pattern.CASE_INSENSITIVE);
    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();
    private final ObjectMapper json;
    private final String model;
    private final String key;
    private final String base;
    private final String lookup;
    final String accessKey;

    Connectors(ObjectMapper json, Environment env) {
        this.json = json;
        model = env.getProperty("MODEL_NAME", "").strip();
        key = env.getProperty("MODEL_API_KEY", "").strip();
        base = env.getProperty("MODEL_BASE_URL", "").strip().replaceAll("/+$", "");
        lookup = env.getProperty("LOOKUP_URL", "").strip();
        accessKey = env.getProperty("FLOW_ACCESS_KEY", "").strip();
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
    }

    boolean live() { return !model.isEmpty(); }
    boolean customLookup() { return !lookup.isEmpty(); }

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
}
