package cloud.haolo.flow;

import static cloud.haolo.flow.Workflow.*;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.sql.Statement;
import java.util.*;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.support.GeneratedKeyHolder;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

@Component
final class Repository {
    private final JdbcTemplate db;
    private final ObjectMapper json;
    private final Events events;

    Repository(JdbcTemplate db, ObjectMapper json, Events events) {
        this.db = db;
        this.json = json;
        this.events = events;
        // Single application instance. Finished layers survive a restart.
        db.update("UPDATE executions SET state='interrupted' WHERE state='running'");
    }

    @Scheduled(fixedDelay = 3600000, initialDelay = 60000)
    void expire() {
        db.update("""
            DELETE FROM revisions WHERE created < UTC_TIMESTAMP() - INTERVAL 7 DAY
              AND NOT EXISTS (SELECT 1 FROM executions WHERE revision=revisions.id
                AND (state='running' OR created >= UTC_TIMESTAMP() - INTERVAL 7 DAY))
            """);
        db.update("DELETE FROM executions WHERE state<>'running' AND created < UTC_TIMESTAMP() - INTERVAL 7 DAY");
    }

    long save(String owner, Workflow graph) {
        graph.layers();
        var keys = new GeneratedKeyHolder();
        db.update(connection -> {
            var insert = connection.prepareStatement(
                    "INSERT INTO revisions(owner,title,graph) VALUES (?,?,?)", Statement.RETURN_GENERATED_KEYS);
            insert.setString(1, owner);
            insert.setString(2, graph.name());
            insert.setString(3, encode(graph));
            return insert;
        }, keys);
        return Objects.requireNonNull(keys.getKey()).longValue();
    }

    List<Version> versions(String owner) {
        return db.query("SELECT id,title,created FROM revisions WHERE owner=? ORDER BY id DESC LIMIT 30",
                (rs, index) -> new Version(rs.getLong(1), rs.getString(2), rs.getString(3)), owner);
    }

    Workflow graph(String owner, long id) {
        return db.query("SELECT graph FROM revisions WHERE owner=? AND id=?",
                (rs, index) -> decode(rs.getString(1), Workflow.class), owner, id)
                .stream().findFirst().orElseThrow(Repository::missing);
    }

    void create(String owner, String id, long version, String input) {
        db.update("""
            INSERT INTO executions(id,owner,revision,payload,state,steps)
            VALUES (?,?,?,?,'running','[]')
            """, id, owner, version, input);
    }

    void update(String owner, String id, String state, Collection<Step> steps) {
        db.update("UPDATE executions SET state=?,steps=? WHERE id=? AND owner=?", state, encode(steps), id, owner);
        events.changed(owner, id);
    }

    Run run(String owner, String id) {
        return db.query("SELECT * FROM executions WHERE owner=? AND id=?", (rs, index) ->
                new Run(rs.getString("id"), rs.getLong("revision"), rs.getString("payload"),
                        rs.getString("state"), List.of(decode(rs.getString("steps"), Step[].class)),
                        rs.getString("created")), owner, id).stream().findFirst().orElseThrow(Repository::missing);
    }

    List<Run> history(String owner) {
        return db.query("""
            SELECT id,revision,LEFT(payload,80),state,created FROM executions
            WHERE owner=? ORDER BY created DESC LIMIT 30
            """, (rs, index) -> new Run(rs.getString(1), rs.getLong(2), rs.getString(3), rs.getString(4),
                List.of(), rs.getString(5)), owner);
    }

    private static ResponseStatusException missing() {
        return new ResponseStatusException(HttpStatus.NOT_FOUND, "记录不存在或已过期");
    }

    private String encode(Object value) {
        try {
            return json.writeValueAsString(value);
        } catch (JsonProcessingException error) {
            throw new IllegalStateException(error);
        }
    }

    private <T> T decode(String value, Class<T> type) {
        try {
            return json.readValue(value, type);
        } catch (JsonProcessingException error) {
            throw new IllegalStateException(error);
        }
    }
}
