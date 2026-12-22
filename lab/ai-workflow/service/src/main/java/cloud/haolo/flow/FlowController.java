package cloud.haolo.flow;

import static cloud.haolo.flow.Workflow.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api")
class FlowController {
    private static final DefaultRedisScript<Long> LIMIT = new DefaultRedisScript<>("""
        local hits = redis.call('INCR', KEYS[1])
        if hits == 1 then redis.call('EXPIRE', KEYS[1], 60) end
        return hits
        """, Long.class);
    private final Repository db;
    private final Engine engine;
    private final StringRedisTemplate redis;
    private final Connectors connectors;

    FlowController(Repository db, Engine engine, StringRedisTemplate redis, Connectors connectors) {
        this.db = db;
        this.engine = engine;
        this.redis = redis;
        this.connectors = connectors;
    }

    @GetMapping("/health")
    Map<String, Object> health() {
        return Map.of("status", "ok", "live", connectors.live(), "private", !connectors.accessKey.isBlank(),
                "customLookup", connectors.customLookup());
    }

    @GetMapping(value="/sla", produces="text/plain;charset=UTF-8")
    String sla(@RequestParam String q) {
        return q.contains("紧急") ? "P1 · 15 分钟内响应，转交值班工程师" : "P3 · 1 个工作日内响应";
    }

    @ModelAttribute("workspace")
    String owner(@RequestHeader(value="X-Workspace", required=false) UUID workspace,
                 @RequestHeader(value="X-Access-Key", defaultValue="") String access,
                 jakarta.servlet.http.HttpServletRequest request) {
        String path = request.getServletPath();
        if (path.equals("/api/health") || path.equals("/api/sla")) return "";
        if (workspace == null || !connectors.accessKey.isBlank() &&
                !MessageDigest.isEqual(access.getBytes(StandardCharsets.UTF_8),
                        connectors.accessKey.getBytes(StandardCharsets.UTF_8))) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "工作区或访问密钥无效");
        }
        if (request.getMethod().equals("POST")) {
            Long hits = redis.execute(LIMIT, List.of("writes:" + workspace));
            if (hits == null || hits > 60) throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "写入过于频繁，请稍后再试");
        }
        return workspace.toString();
    }

    @GetMapping("/versions")
    List<Version> versions(@ModelAttribute("workspace") String owner) {
        return db.versions(owner);
    }

    @PostMapping("/versions")
    Map<String, Long> save(@ModelAttribute("workspace") String owner, @RequestBody Workflow graph) {
        return Map.of("id", db.save(owner, graph));
    }

    @GetMapping("/versions/{id}")
    Workflow graph(@ModelAttribute("workspace") String owner, @PathVariable long id) {
        return db.graph(owner, id);
    }

    @GetMapping("/runs")
    List<Run> history(@ModelAttribute("workspace") String owner) {
        return db.history(owner);
    }

    @PostMapping("/runs")
    Map<String, String> run(@ModelAttribute("workspace") String owner, @RequestBody Start request) {
        return Map.of("id", engine.start(owner, request));
    }

    @GetMapping("/runs/{id}")
    Run detail(@ModelAttribute("workspace") String owner, @PathVariable UUID id) {
        return db.run(owner, id.toString());
    }
}
