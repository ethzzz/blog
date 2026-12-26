package cloud.haolo.agentdesk;

import static cloud.haolo.agentdesk.DeskTypes.*;

import jakarta.servlet.http.HttpServletResponse;
import java.util.List;
import java.util.Map;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@RestController
@RequestMapping("/api")
public class DeskController {
    private final AgentRuntimeService runtime;
    private final SseHub sseHub;
    private final ArtifactStore artifactStore;
    private final MemoryService memoryService;
    private final ToolRegistry toolRegistry;
    private final ModelGatewayClient gateway;
    private final EvalService evalService;

    public DeskController(
            AgentRuntimeService runtime,
            SseHub sseHub,
            ArtifactStore artifactStore,
            MemoryService memoryService,
            ToolRegistry toolRegistry,
            ModelGatewayClient gateway,
            EvalService evalService) {
        this.runtime = runtime;
        this.sseHub = sseHub;
        this.artifactStore = artifactStore;
        this.memoryService = memoryService;
        this.toolRegistry = toolRegistry;
        this.gateway = gateway;
        this.evalService = evalService;
    }

    private static String userOf(String header) {
        if (header == null || header.isBlank()) return "alice";
        String clean = header.trim().replaceAll("[^a-zA-Z0-9._-]", "");
        return clean.isEmpty() ? "alice" : clean.substring(0, Math.min(32, clean.length()));
    }

    @GetMapping("/health")
    public Map<String, Object> health() {
        return Map.of(
                "status", "ok",
                "mode", gateway.isLiveConfigured() ? "live-gateway" : "deterministic-demo",
                "tools", toolRegistry.allTools().stream().map(ToolRegistry.ToolSpec::name).toList()
        );
    }

    @GetMapping("/sessions")
    public List<SessionRow> listSessions(@RequestHeader(value = "X-User", required = false) String user) {
        return runtime.listSessions(userOf(user));
    }

    @PostMapping("/sessions")
    public SessionRow createSession(
            @RequestHeader(value = "X-User", required = false) String user,
            @RequestBody(required = false) CreateSessionReq req) {
        return runtime.createSession(userOf(user), req == null ? null : req.title());
    }

    @GetMapping("/sessions/{sessionId}/runs")
    public List<RunRow> sessionRuns(
            @RequestHeader(value = "X-User", required = false) String user,
            @PathVariable String sessionId) {
        return runtime.listRunsForSession(userOf(user), sessionId);
    }

    @PostMapping("/runs")
    public RunRow startRun(
            @RequestHeader(value = "X-User", required = false) String user,
            @RequestBody StartRunReq req) {
        return runtime.startRun(userOf(user), req);
    }

    @GetMapping("/runs/{runId}")
    public RunRow getRun(
            @RequestHeader(value = "X-User", required = false) String user,
            @PathVariable String runId) {
        return runtime.getRun(userOf(user), runId);
    }

    @GetMapping(value = "/runs/{runId}/events", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public SseEmitter streamEvents(
            @RequestHeader(value = "X-User", required = false) String user,
            @RequestHeader(value = "Last-Event-ID", required = false) String lastEventId,
            @RequestParam(value = "afterSeq", required = false) Long afterSeqParam,
            @PathVariable String runId,
            HttpServletResponse response) {
        response.setHeader("X-Accel-Buffering", "no");
        response.setHeader("Cache-Control", "no-cache");
        long afterSeq = 0L;
        if (afterSeqParam != null && afterSeqParam > 0) {
            afterSeq = afterSeqParam;
        } else if (lastEventId != null && !lastEventId.isBlank()) {
            try { afterSeq = Long.parseLong(lastEventId.trim()); } catch (NumberFormatException ignored) {}
        }
        return sseHub.subscribe(runId, userOf(user), afterSeq);
    }

    @PostMapping("/runs/{runId}/cancel")
    public Map<String, Object> cancelRun(
            @RequestHeader(value = "X-User", required = false) String user,
            @PathVariable String runId) {
        return runtime.cancelRun(userOf(user), runId);
    }

    @PostMapping("/runs/{runId}/approve")
    public Map<String, Object> approve(
            @RequestHeader(value = "X-User", required = false) String user,
            @PathVariable String runId,
            @RequestBody ApprovalDecisionReq req) {
        return runtime.decideApproval(userOf(user), runId, req);
    }

    @PostMapping("/runs/{runId}/steer")
    public Map<String, Object> steer(
            @RequestHeader(value = "X-User", required = false) String user,
            @PathVariable String runId,
            @RequestBody SteerReq req) {
        return runtime.enqueueSteer(userOf(user), runId, req == null ? null : req.instruction());
    }

    @GetMapping("/artifacts/{artifactId}")
    public ArtifactSlice readArtifact(
            @RequestHeader(value = "X-User", required = false) String user,
            @PathVariable String artifactId,
            @RequestParam(defaultValue = "0") int offsetLine,
            @RequestParam(defaultValue = "60") int limitLines) {
        return artifactStore.readSlice(artifactId, userOf(user), offsetLine, limitLines);
    }

    @GetMapping("/memories")
    public List<MemoryRow> listMemories(@RequestHeader(value = "X-User", required = false) String user) {
        return memoryService.listForUser(userOf(user));
    }

    @DeleteMapping("/memories/{memoryId}")
    public Map<String, Object> deleteMemory(
            @RequestHeader(value = "X-User", required = false) String user,
            @PathVariable String memoryId) {
        return Map.of("deleted", memoryService.delete(userOf(user), memoryId));
    }

    @GetMapping("/tickets")
    public List<TicketRow> listTickets(@RequestHeader(value = "X-User", required = false) String user) {
        return runtime.listTickets(userOf(user));
    }

    @GetMapping("/traces/{runId}")
    public List<TraceSpan> getTrace(
            @RequestHeader(value = "X-User", required = false) String user,
            @PathVariable String runId) {
        return runtime.listTraceSpans(userOf(user), runId);
    }

    @GetMapping("/evals/cases")
    public List<EvalCaseRow> listEvalCases() {
        return evalService.listCases();
    }

    @PostMapping("/evals/cases/from-run/{runId}")
    public EvalCaseRow exportBadcase(
            @RequestHeader(value = "X-User", required = false) String user,
            @PathVariable String runId) {
        return evalService.exportBadcaseFromRun(userOf(user), runId);
    }

    @GetMapping("/evals/runs")
    public List<EvalRunSummary> listEvalRuns() {
        return evalService.listEvalRuns();
    }

    @PostMapping("/evals/runs")
    public EvalRunSummary runEval(@RequestBody(required = false) RunEvalReq req) {
        return evalService.runBatchEval(req == null ? "v1.0-local" : req.versionLabel());
    }
}
