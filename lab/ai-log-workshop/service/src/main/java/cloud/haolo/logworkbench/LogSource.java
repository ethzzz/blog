package cloud.haolo.logworkbench;

import static cloud.haolo.logworkbench.LogTypes.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;

@Component
final class LogSource {
    static final Instant DEMO_TIME = Instant.parse("2026-12-01T02:30:00Z");
    private static final int LIMIT = 60;
    private static final int MAX_FILE_BYTES = 4 * 1024 * 1024;
    private static final int MAX_LINE_CHARS = 8192;
    private static final Pattern SECRET_FIELD = Pattern.compile(
            "(?i)\\b(authorization|cookie|set-cookie|password|passwd|access[_-]?token|refresh[_-]?token|token|api[_-]?key)\\s*[\"']?\\s*[:=]\\s*(?:\"[^\"\\r\\n]*\"|'[^'\\r\\n]*'|(?:Bearer\\s+)?[^\\r\\n,;}]+)");
    private static final Pattern BEARER = Pattern.compile("(?i)\\bBearer\\s+[A-Za-z0-9._~+/-]+=*");
    private static final Pattern EMAIL = Pattern.compile("[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}");
    private static final Pattern LONG_NUMBER = Pattern.compile("(?<!\\d)\\d{11,19}(?!\\d)");
    private static final Pattern LABEL = Pattern.compile("[a-zA-Z_][a-zA-Z0-9_]*");
    private static final Set<String> DEMO_SERVICES = Set.of("gateway", "inventory", "orders");

    private final ObjectMapper json;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();
    final String mode;
    final String environment;
    final Set<String> services;
    private final Path directory;
    private final String lokiUrl;
    private final String lokiToken;
    private final String lokiTenant;
    private final String environmentLabel;
    private final String serviceLabel;
    private final List<Entry> demo;

    LogSource(ObjectMapper json, Environment config) throws IOException {
        this.json = json;
        mode = config.getProperty("LOG_SOURCE", "demo");
        environment = mode.equals("demo") ? "演练环境" : config.getRequiredProperty("LOG_ENVIRONMENT");
        directory = Path.of(config.getProperty("LOG_DIRECTORY", "./logs")).toAbsolutePath().normalize();
        lokiUrl = config.getProperty("LOKI_URL", "").replaceAll("/+$", "");
        lokiToken = config.getProperty("LOKI_TOKEN", "");
        lokiTenant = config.getProperty("LOKI_TENANT", "");
        environmentLabel = config.getProperty("LOKI_ENV_LABEL", "environment");
        serviceLabel = config.getProperty("LOKI_SERVICE_LABEL", "service_name");
        services = mode.equals("demo") ? DEMO_SERVICES :
                Set.of(config.getRequiredProperty("LOG_SERVICES").strip().split("\\s*,\\s*"));
        if (services.size() > 12 || services.stream().anyMatch(service -> !SERVICE.matcher(service).matches())) {
            throw new IllegalArgumentException("LOG_SERVICES must list 1–12 valid service names");
        }
        switch (mode) {
            case "demo", "local" -> { }
            case "loki" -> {
                URI uri = URI.create(lokiUrl);
                if (!Set.of("http", "https").contains(uri.getScheme()) || uri.getHost() == null
                        || uri.getUserInfo() != null || uri.getQuery() != null || uri.getFragment() != null
                        || !LABEL.matcher(environmentLabel).matches() || !LABEL.matcher(serviceLabel).matches()
                        || environmentLabel.equals(serviceLabel)) {
                    throw new IllegalArgumentException("Invalid Loki URL or labels");
                }
            }
            default -> throw new IllegalArgumentException("LOG_SOURCE must be demo, local or loki");
        }
        if (mode.equals("demo")) {
            try (var reader = new BufferedReader(new InputStreamReader(
                    new org.springframework.core.io.ClassPathResource("demo.jsonl").getInputStream(),
                    StandardCharsets.UTF_8))) {
                demo = read(reader);
            }
        } else {
            demo = List.of();
        }
    }

    Instant now() {
        return mode.equals("demo") ? DEMO_TIME : Instant.now();
    }

    Batch search(Query query) throws IOException, InterruptedException {
        return switch (mode) {
            case "demo" -> matching(demo, query, false);
            case "local" -> local(query);
            case "loki" -> loki(query);
            default -> throw new IllegalStateException("Unexpected log source");
        };
    }

    private Batch local(Query query) throws IOException {
        List<Entry> rows = new ArrayList<>();
        boolean partial = false;
        try (var files = Files.list(directory)) {
            var paths = files.filter(path -> path.getFileName().toString().endsWith(".jsonl"))
                    .sorted().limit(17).toList();
            partial = paths.size() > 16;
            for (Path path : paths.stream().limit(16).toList()) {
                if (!Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS) || Files.size(path) > MAX_FILE_BYTES) {
                    partial = true;
                    continue;
                }
                try (var input = Files.newInputStream(path, LinkOption.NOFOLLOW_LINKS)) {
                    // A log can grow after the initial size check. Cap bytes read as well.
                    var snapshot = input.readNBytes(MAX_FILE_BYTES + 1);
                    partial |= snapshot.length > MAX_FILE_BYTES;
                    try (var bounded = new BufferedReader(new InputStreamReader(
                            new java.io.ByteArrayInputStream(snapshot, 0, Math.min(MAX_FILE_BYTES, snapshot.length)),
                            StandardCharsets.UTF_8))) {
                        Batch matches = matching(read(bounded), query, false);
                        rows.addAll(matches.entries());
                        partial |= matches.partial();
                    }
                }
            }
        }
        return matching(rows, query, partial);
    }

    private List<Entry> read(BufferedReader reader) throws IOException {
        List<Entry> rows = new ArrayList<>();
        String line;
        while ((line = reader.readLine()) != null) {
            Entry entry = parse(line, "", null);
            if (entry != null && services.contains(entry.service())) rows.add(entry);
        }
        return rows;
    }

    private Entry parse(String line, String service, Instant timestamp) {
        if (line.length() > MAX_LINE_CHARS || line.isBlank()) return null;
        try {
            JsonNode row = json.readTree(line);
            Instant at = timestamp == null ? Instant.parse(row.path("timestamp").asText()) : timestamp;
            String name = service.isEmpty() ? row.path("service").asText() : service;
            String level = row.path("level").asText().toUpperCase(Locale.ROOT);
            String trace = validId(row.path("traceId").asText());
            String request = validId(row.path("requestId").asText());
            String code = validId(row.path("code").asText());
            if (!services.contains(name) || !LEVELS.contains(level)) return null;
            String message = redact(row.path("message").asText());
            if (message.isBlank() && code.isBlank()) return null;
            var digest = java.security.MessageDigest.getInstance("SHA-256");
            digest.update((name + "\n" + at + "\n" + level + "\n" + code + "\n" + trace + "\n" + request
                    + "\n" + message).getBytes(StandardCharsets.UTF_8));
            String id = java.util.HexFormat.of().formatHex(digest.digest(), 0, 12);
            return new Entry(id, at, name, level, code, trace, request, message);
        } catch (com.fasterxml.jackson.core.JsonProcessingException | java.time.DateTimeException | ArithmeticException ignored) {
            return null;
        } catch (java.security.NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private Batch loki(Query query) throws IOException, InterruptedException {
        String selector = query.service().isEmpty() ? "=~"
                + json.writeValueAsString(String.join("|", services.stream().sorted()
                        .map(name -> name.replace(".", "\\.")).toList()))
                : "=" + json.writeValueAsString(query.service());
        String logql = "{" + environmentLabel + "=" + json.writeValueAsString(environment)
                + "," + serviceLabel + selector + "} | json | __error__=\"\"";
        if (!query.traceId().isEmpty()) logql += " | traceId=" + json.writeValueAsString(query.traceId());
        if (!query.requestId().isEmpty()) logql += " | requestId=" + json.writeValueAsString(query.requestId());
        // The Java predicate also applies to Loki results, so both adapters share filter semantics.
        String url = lokiUrl + "/loki/api/v1/query_range?query="
                + URLEncoder.encode(logql, StandardCharsets.UTF_8) + "&start=" + nanos(query.from())
                + "&end=" + (nanos(query.to()) + 1) + "&limit=300&direction=backward";
        var request = HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofSeconds(6)).GET();
        if (!lokiToken.isBlank()) request.header("Authorization", "Bearer " + lokiToken);
        if (!lokiTenant.isBlank()) request.header("X-Scope-OrgID", lokiTenant);
        try {
            var response = http.send(request.build(), HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            if (response.statusCode() != 200 || response.body().length() > MAX_FILE_BYTES) {
                throw new IOException("Loki result unavailable");
            }
            var payload = json.readTree(response.body());
            if (!payload.path("status").asText().equals("success")
                    || !payload.path("data").path("result").isArray()) {
                throw new IOException("Loki response invalid");
            }
            int sourceRows = 0;
            boolean skipped = false;
            List<Entry> rows = new ArrayList<>();
            for (JsonNode stream : payload.path("data").path("result")) {
                String service = stream.path("stream").path(serviceLabel).asText();
                for (JsonNode pair : stream.path("values")) {
                    sourceRows++;
                    long timestamp = Long.parseLong(pair.path(0).asText());
                    Entry entry = parse(pair.path(1).asText(), service,
                            Instant.ofEpochSecond(timestamp / 1_000_000_000, timestamp % 1_000_000_000));
                    if (entry == null) skipped = true;
                    else rows.add(entry);
                }
            }
            return matching(rows, query, skipped || sourceRows >= 300);
        } catch (IllegalArgumentException error) {
            throw new IOException("Loki response invalid", error);
        }
    }

    private static Batch matching(List<Entry> rows, Query query, boolean partial) {
        List<Entry> matches = rows.stream().filter(query::matches).distinct()
                .sorted(Comparator.comparing(Entry::timestamp).reversed().thenComparing(Entry::id))
                .limit(LIMIT + 1L).toList();
        return new Batch(matches.stream().limit(LIMIT).toList(), partial || matches.size() > LIMIT);
    }

    static String redact(String text) {
        String stripped = SECRET_FIELD.matcher(text).replaceAll("$1=[已脱敏]");
        stripped = BEARER.matcher(stripped).replaceAll("Bearer [已脱敏]");
        stripped = EMAIL.matcher(stripped).replaceAll("[邮箱]");
        stripped = LONG_NUMBER.matcher(stripped).replaceAll("[号码]");
        return stripped.length() > 900 ? stripped.substring(0, 900) : stripped;
    }

    static String validId(String id) {
        return id != null && ID.matcher(id).matches() ? id : "";
    }

    private static long nanos(Instant value) {
        return value.getEpochSecond() * 1_000_000_000L + value.getNano();
    }
}
