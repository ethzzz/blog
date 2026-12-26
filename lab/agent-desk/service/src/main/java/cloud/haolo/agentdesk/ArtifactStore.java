package cloud.haolo.agentdesk;

import static cloud.haolo.agentdesk.DeskTypes.ArtifactSlice;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

@Service
public class ArtifactStore {
    public static final int INLINE_LIMIT = 1500;

    private final JdbcTemplate jdbc;

    public ArtifactStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public record GuardedOutput(String summaryForModel, String artifactId, boolean spilled) {}

    public GuardedOutput guard(String runId, String userId, String toolName, String rawText) {
        String safe = rawText == null ? "" : rawText;
        if (safe.length() <= INLINE_LIMIT) {
            return new GuardedOutput(safe, null, false);
        }
        String id = "art_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        List<String> lines = safe.lines().toList();
        jdbc.update(
                "INSERT INTO agent_artifacts(id, run_id, user_id, tool_name, content, char_count, line_count, created_at) "
                        + "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                id, runId, userId, toolName, safe, safe.length(), lines.size(), Timestamp.from(Instant.now()));

        String head = safe.substring(0, Math.min(700, safe.length()));
        String tail = safe.substring(Math.max(0, safe.length() - 350));
        String summary = "[输出已截断并转存 Artifact: " + id + "，共 " + safe.length() + " 字符 / " + lines.size() + " 行]\n"
                + "如需核对细节，请调用 read_artifact(artifactId=\"" + id + "\", offsetLine=0, limitLines=40)。\n"
                + "--- 开头片段 ---\n" + head + "\n--- 结尾片段 ---\n" + tail;
        return new GuardedOutput(summary, id, true);
    }

    public ArtifactSlice readSlice(String artifactId, String userId, int offsetLine, int limitLines) {
        int safeOffset = Math.max(0, offsetLine);
        int safeLimit = Math.max(1, Math.min(limitLines <= 0 ? 60 : limitLines, 120));
        List<ArtifactSlice> rows = jdbc.query(
                "SELECT id, user_id, tool_name, content, char_count, line_count FROM agent_artifacts WHERE id = ?",
                (rs, idx) -> {
                    if (!rs.getString("user_id").equals(userId)) {
                        throw new ResponseStatusException(HttpStatus.FORBIDDEN, "无权访问他人产物");
                    }
                    String content = rs.getString("content");
                    List<String> allLines = content.lines().toList();
                    int from = Math.min(safeOffset, allLines.size());
                    int to = Math.min(from + safeLimit, allLines.size());
                    StringBuilder sb = new StringBuilder();
                    for (int i = from; i < to; i++) {
                        sb.append(String.format("L%03d | %s%n", i + 1, allLines.get(i)));
                    }
                    return new ArtifactSlice(
                            rs.getString("id"),
                            rs.getString("tool_name"),
                            rs.getInt("char_count"),
                            rs.getInt("line_count"),
                            from,
                            safeLimit,
                            sb.toString());
                },
                artifactId);
        if (rows.isEmpty()) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Artifact 不存在: " + artifactId);
        }
        return rows.get(0);
    }
}
