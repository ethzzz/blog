package cloud.haolo.logworkbench;

import static cloud.haolo.logworkbench.LogTypes.*;

import java.io.IOException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;

@Service
final class Investigator {
    private static final Pattern DURATION = Pattern.compile("(?<!\\d)(\\d{1,8})\\s*(分钟|小时|minutes?|hours?)",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern TRACE = Pattern.compile("(?i)\\btrace(?:[_-]?id)\\s*[:：=]?\\s*([\\w.:-]+)");
    private static final Pattern REQUEST = Pattern.compile("(?i)\\brequest(?:[_-]?id)\\s*[:：=]?\\s*([\\w.:-]+)");
    private static final Pattern STATUS = Pattern.compile("(?<!\\d)[45]\\d{2}(?!\\d)");
    private static final Pattern KEYWORD = Pattern.compile("关键词\\s*[:：]\\s*(\\S+)");
    private final LogSource source;
    private final ModelClient model;

    Investigator(LogSource source, ModelClient model) {
        this.source = source;
        this.model = model;
    }

    Metadata metadata() {
        return new Metadata(source.environment, source.mode, model.configured(), source.now(), services());
    }

    private List<String> services() {
        return source.services.stream().sorted().toList();
    }

    Result investigate(Request request) throws IOException, InterruptedException {
        String question = LogSource.redact(request.question().strip());
        Plan extracted = localPlan(question);
        Plan proposed = extracted;
        String modelStatus = model.configured() ? "used" : "disabled";
        if (model.configured()) {
            try {
                proposed = model.plan(question, services());
            } catch (IOException unavailable) {
                modelStatus = "fallback";
            }
        }

        var now = source.now();
        int minutes = request.minutes() == null
                ? proposed.minutes() == null ? extracted.minutes() : proposed.minutes() : request.minutes();
        minutes = Math.max(1, Math.min(minutes, 120));
        String service = value(request.service());
        if (service.isEmpty() && source.services.contains(value(proposed.service()))) service = proposed.service();
        String level = value(proposed.level()).toUpperCase(Locale.ROOT);
        String trace = observedId(extracted.traceId(), proposed.traceId(), question);
        String requestId = observedId(extracted.requestId(), proposed.requestId(), question);
        String keyword = trace.isEmpty() && requestId.isEmpty()
                ? LogSource.redact(value(proposed.keyword()).strip()) : "";
        if (keyword.length() > 100) keyword = extracted.keyword();
        Query initial = new Query(now.minus(Duration.ofMinutes(minutes)), now, service,
                LEVELS.contains(level) ? level : "", keyword, trace, requestId);
        Batch first = source.search(initial);
        List<Step> steps = new ArrayList<>();
        steps.add(step("初查故障日志", initial, first));
        Batch related = first;
        List<Entry> evidence = first.entries();
        if (!first.entries().isEmpty()) {
            Entry anchor = first.entries().stream()
                    .filter(entry -> entry.level().equals("ERROR") || entry.level().equals("FATAL"))
                    .filter(entry -> !entry.traceId().isEmpty() || !entry.requestId().isEmpty())
                    .findFirst().orElse(first.entries().get(0));
            if (!anchor.traceId().isEmpty() || !anchor.requestId().isEmpty()) {
                Query follow = new Query(initial.from(), initial.to(), "", "", "", anchor.traceId(),
                        anchor.traceId().isEmpty() ? anchor.requestId() : "");
                if (!follow.equals(initial)) {
                    related = source.search(follow);
                    steps.add(step(anchor.traceId().isEmpty() ? "按 requestId 查找关联日志" : "按 traceId 追查关联服务",
                            follow, related));
                    evidence = related.entries().isEmpty() ? List.of(anchor) : related.entries();
                }
            } else {
                // Without correlation IDs, one sampled event is the only defensible evidence unit.
                evidence = List.of(anchor);
            }
        }
        Finding finding = localFinding(evidence, first.partial() || related.partial());
        if (model.configured() && !evidence.isEmpty()) {
            try {
                Finding assessed = model.diagnose(question, evidence);
                if (validFinding(assessed, evidence)) {
                    finding = new Finding(assessed.status(), LogSource.redact(assessed.title()),
                            LogSource.redact(assessed.summary()), assessed.evidenceIds().stream().distinct().toList(),
                            LogSource.redact(assessed.nextStep()));
                } else {
                    modelStatus = "fallback";
                }
            } catch (IOException unavailable) {
                modelStatus = "fallback";
            }
        }
        var rows = new LinkedHashMap<String, Entry>();
        first.entries().forEach(entry -> rows.put(entry.id(), entry));
        evidence.forEach(entry -> rows.put(entry.id(), entry));
        List<Entry> timeline = rows.values().stream()
                .sorted(Comparator.comparing(Entry::timestamp).thenComparing(Entry::id)).toList();
        return new Result(source.mode, source.environment, modelStatus, steps, timeline, finding);
    }

    private Plan localPlan(String question) {
        String words = question.toLowerCase(Locale.ROOT);
        String keyword = match(KEYWORD, question);
        if (keyword.length() > 100) keyword = "";
        String status = match(STATUS, question);
        if (keyword.isEmpty()) keyword = status;
        String service = services().stream().filter(name -> words.contains(name.toLowerCase(Locale.ROOT)))
                .findFirst().orElse("");
        if (service.isEmpty() && source.mode.equals("demo")) {
            if (!status.isEmpty() || words.contains("网关")) service = "gateway";
            else if (words.contains("库存")) service = "inventory";
            else if (words.contains("订单")) service = "orders";
        }
        if (keyword.isEmpty() && words.contains("超时")) keyword = "timeout";
        if (keyword.isEmpty() && words.contains("慢")) keyword = "delay";
        var duration = DURATION.matcher(question);
        int minutes = duration.find() ? (int) Math.min(120, Long.parseLong(duration.group(1))
                * (duration.group(2).equals("小时") || duration.group(2).toLowerCase(Locale.ROOT).startsWith("hour") ? 60 : 1))
                : 30;
        String level = words.contains("error 级") ? "ERROR" : "";
        return new Plan(service, level, keyword, match(TRACE, question), match(REQUEST, question), minutes);
    }

    private static String match(Pattern pattern, String text) {
        var matcher = pattern.matcher(text);
        return matcher.find() ? matcher.group(matcher.groupCount() == 0 ? 0 : 1) : "";
    }

    private static String observedId(String direct, String candidate, String question) {
        String id = LogSource.validId(direct);
        if (!id.isEmpty()) return id;
        id = LogSource.validId(candidate);
        if (id.isEmpty()) return "";
        var standalone = Pattern.compile("(?<![\\w.:-])" + Pattern.quote(id) + "(?![\\w.:-])");
        return standalone.matcher(question).find() ? id : "";
    }

    private static Step step(String title, Query query, Batch batch) {
        return new Step(title, query, batch.entries().size(), batch.partial());
    }

    private static boolean validFinding(Finding finding, List<Entry> evidence) {
        var ids = evidence.stream().limit(18).map(Entry::id).collect(Collectors.toSet());
        return Set.of("likely", "insufficient").contains(value(finding.status()))
                && present(finding.title()) && present(finding.summary()) && present(finding.nextStep())
                && finding.evidenceIds() != null && !finding.evidenceIds().isEmpty()
                && finding.evidenceIds().stream().allMatch(id -> id != null && ids.contains(id))
                && (!finding.status().equals("likely")
                    || evidence.stream().limit(18)
                        .filter(entry -> finding.evidenceIds().contains(entry.id()))
                        .anyMatch(entry -> Set.of("WARN", "ERROR", "FATAL").contains(entry.level())));
    }

    private static boolean present(String value) {
        return value != null && !value.isBlank();
    }

    private static String value(String value) {
        return value == null ? "" : value;
    }

    private static Finding localFinding(List<Entry> evidence, boolean partial) {
        if (evidence.isEmpty()) {
            return new Finding("no_match", "查询未返回匹配日志",
                    partial ? "日志源标记了截断或跳过，当前结果可能不完整。"
                            : "当前时间范围和过滤条件下没有返回匹配记录。",
                    List.of(), "核对时间范围、服务和日志采集状态，再尝试放宽一个过滤条件。");
        }
        Entry timeout = firstCode(evidence, "INVENTORY_TIMEOUT");
        Entry gateway = firstCode(evidence, "HTTP_502");
        if (timeout != null && gateway != null && !gateway.timestamp().isBefore(timeout.timestamp())) {
            return new Finding("likely", "订单服务调用库存超时，随后网关返回 502",
                    "同一请求中，订单服务在等待库存预留时超时，网关紧接着记录 502。库存服务响应慢的原因仍待核查。",
                    List.of(timeout.id(), gateway.id()), "查看库存服务该时段的队列等待、处理耗时和依赖调用。");
        }
        Entry invalid = firstCode(evidence, "ORDER_VALIDATION");
        if (invalid != null) {
            return new Finding("likely", "订单在参数校验阶段被拒绝",
                    "订单服务记录了校验失败。日志内容给出了缺失字段或校验规则。",
                    List.of(invalid.id()), "核对该请求的脱敏字段与订单接口契约。");
        }
        Entry event = evidence.stream().filter(entry -> Set.of("ERROR", "FATAL", "WARN").contains(entry.level()))
                .findFirst().orElse(evidence.get(0));
        return new Finding("insufficient", "已找到日志，直接原因待确认",
                "当前证据包含 " + event.service() + " 的 " + event.level() + " 日志。需要关联服务或请求上下文来定位原因。",
                List.of(event.id()), "用 requestId 或 traceId 核对上游和下游日志，确认时间范围及采集完整性。");
    }

    private static Entry firstCode(List<Entry> entries, String code) {
        return entries.stream().filter(entry -> entry.code().equals(code)).findFirst().orElse(null);
    }
}
