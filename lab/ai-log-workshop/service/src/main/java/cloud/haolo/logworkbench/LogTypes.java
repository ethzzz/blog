package cloud.haolo.logworkbench;

import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

final class LogTypes {
    static final Set<String> LEVELS = Set.of("TRACE", "DEBUG", "INFO", "WARN", "ERROR", "FATAL");
    static final Pattern SERVICE = Pattern.compile("[a-zA-Z0-9._-]{1,64}");
    static final Pattern ID = Pattern.compile("[a-zA-Z0-9._:-]{1,128}");

    record Entry(String id, Instant timestamp, String service, String level, String code,
                 String traceId, String requestId, String message) {
        boolean contains(String text) {
            return (message + " " + code).toLowerCase(java.util.Locale.ROOT)
                    .contains(text.toLowerCase(java.util.Locale.ROOT));
        }
    }

    record Query(Instant from, Instant to, String service, String level, String keyword,
                 String traceId, String requestId) {
        boolean matches(Entry entry) {
            return !entry.timestamp().isBefore(from) && !entry.timestamp().isAfter(to)
                    && (service.isEmpty() || service.equals(entry.service()))
                    && (level.isEmpty() || level.equals(entry.level()))
                    && (keyword.isEmpty() || entry.contains(keyword))
                    && (traceId.isEmpty() || traceId.equals(entry.traceId()))
                    && (requestId.isEmpty() || requestId.equals(entry.requestId()));
        }
    }

    record Batch(List<Entry> entries, boolean partial) {}
    record Step(String title, Query query, int returned, boolean partial) {}
    record Request(String question, String service, Integer minutes) {}
    record Plan(String service, String level, String keyword, String traceId,
                String requestId, Integer minutes) {}
    record Finding(String status, String title, String summary, List<String> evidenceIds, String nextStep) {}
    record Result(String mode, String environment, String modelStatus, List<Step> steps,
                  List<Entry> logs, Finding finding) {}
    record Metadata(String environment, String mode, boolean modelConfigured, Instant referenceTime,
                    List<String> services) {}
}
