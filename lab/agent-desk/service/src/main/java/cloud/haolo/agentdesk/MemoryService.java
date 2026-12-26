package cloud.haolo.agentdesk;

import static cloud.haolo.agentdesk.DeskTypes.MemoryRow;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class MemoryService {
    private static final Pattern REMEMBER_PATTERN =
            Pattern.compile("(?:记住|偏好|规范|约定)[:：]?\\s*(.{2,180})");

    private final JdbcTemplate jdbc;

    public MemoryService(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public List<MemoryRow> listForUser(String userId) {
        return jdbc.query(
                "SELECT id, user_id, category, memory_key, content, source_run, updated_at "
                        + "FROM user_memories WHERE user_id = ? ORDER BY updated_at DESC",
                (rs, idx) -> new MemoryRow(
                        rs.getString("id"),
                        rs.getString("user_id"),
                        rs.getString("category"),
                        rs.getString("memory_key"),
                        rs.getString("content"),
                        rs.getString("source_run"),
                        rs.getTimestamp("updated_at").toInstant()),
                userId);
    }

    @Transactional
    public MemoryRow upsert(String userId, String category, String memoryKey, String content, String sourceRun) {
        Instant now = Instant.now();
        int updated = jdbc.update(
                "UPDATE user_memories SET content = ?, source_run = ?, updated_at = ? "
                        + "WHERE user_id = ? AND category = ? AND memory_key = ?",
                content, sourceRun, Timestamp.from(now), userId, category, memoryKey);
        if (updated == 0) {
            String id = "mem_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
            jdbc.update(
                    "INSERT INTO user_memories(id, user_id, category, memory_key, content, source_run, updated_at) "
                            + "VALUES (?, ?, ?, ?, ?, ?, ?)",
                    id, userId, category, memoryKey, content, sourceRun, Timestamp.from(now));
            return new MemoryRow(id, userId, category, memoryKey, content, sourceRun, now);
        }
        return listForUser(userId).stream()
                .filter(m -> m.category().equals(category) && m.memoryKey().equals(memoryKey))
                .findFirst().orElseThrow();
    }

    public boolean delete(String userId, String memoryId) {
        return jdbc.update("DELETE FROM user_memories WHERE id = ? AND user_id = ?", memoryId, userId) > 0;
    }

    public MemoryRow extractIfExplicit(String userId, String runId, String prompt) {
        if (prompt == null) return null;
        Matcher m = REMEMBER_PATTERN.matcher(prompt.trim());
        if (!m.find()) return null;
        String body = m.group(1).trim();
        String key = body.contains("优先级") ? "default_ticket_priority"
                : body.toLowerCase().contains("sql") || body.contains("数据库") ? "sql_dialect"
                : "general_preference";
        return upsert(userId, "preference", key, body, runId);
    }
}
