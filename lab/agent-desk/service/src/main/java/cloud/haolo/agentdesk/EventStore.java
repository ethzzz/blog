package cloud.haolo.agentdesk;

import static cloud.haolo.agentdesk.DeskTypes.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.web.server.ResponseStatusException;

@Repository
public class EventStore {
    private static final Set<String> TERMINAL_OR_PAUSED =
            Set.of("waiting_approval", "completed", "cancelled", "failed");

    private final JdbcTemplate jdbc;
    private final ObjectMapper mapper;
    private final Map<String, AtomicLong> sequences = new ConcurrentHashMap<>();

    public EventStore(JdbcTemplate jdbc, ObjectMapper mapper) {
        this.jdbc = jdbc;
        this.mapper = mapper;
    }

    public void assertOwner(String runId, String userId) {
        List<String> owners = jdbc.queryForList(
                "SELECT user_id FROM agent_runs WHERE id = ?", String.class, runId);
        if (owners.isEmpty()) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "运行记录不存在");
        }
        if (!owners.get(0).equals(userId)) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "无权访问他人运行流");
        }
    }

    public boolean isTerminalOrPaused(String runId) {
        List<String> statuses = jdbc.queryForList(
                "SELECT status FROM agent_runs WHERE id = ?", String.class, runId);
        return statuses.isEmpty() || TERMINAL_OR_PAUSED.contains(statuses.get(0));
    }

    public AgentEvent append(String runId, String eventType, Map<String, Object> payload) {
        AtomicLong counter = sequences.computeIfAbsent(runId, id -> {
            Long maxSeq = jdbc.queryForObject(
                    "SELECT COALESCE(MAX(seq), 0) FROM agent_events WHERE run_id = ?", Long.class, id);
            return new AtomicLong(maxSeq == null ? 0L : maxSeq);
        });
        long seq = counter.incrementAndGet();
        Map<String, Object> body = new LinkedHashMap<>(payload);
        body.put("runId", runId);
        body.put("seq", seq);
        body.put("ts", System.currentTimeMillis());
        try {
            String json = mapper.writeValueAsString(body);
            Instant now = Instant.now();
            jdbc.update(
                    "INSERT INTO agent_events(run_id, seq, event_type, payload, created_at) VALUES (?, ?, ?, ?, ?)",
                    runId, seq, eventType, json, Timestamp.from(now));
            return new AgentEvent(runId, seq, eventType, json, now);
        } catch (Exception ex) {
            throw new IllegalStateException("写入事件失败", ex);
        }
    }

    public List<AgentEvent> findAfter(String runId, long afterSeq) {
        return jdbc.query(
                "SELECT run_id, seq, event_type, payload, created_at FROM agent_events "
                        + "WHERE run_id = ? AND seq > ? ORDER BY seq ASC",
                (rs, idx) -> new AgentEvent(
                        rs.getString("run_id"),
                        rs.getLong("seq"),
                        rs.getString("event_type"),
                        rs.getString("payload"),
                        rs.getTimestamp("created_at").toInstant()),
                runId, afterSeq);
    }
}
