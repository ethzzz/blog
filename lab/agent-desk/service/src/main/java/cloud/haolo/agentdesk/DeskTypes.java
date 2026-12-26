package cloud.haolo.agentdesk;

import com.fasterxml.jackson.databind.JsonNode;
import java.time.Instant;
import java.util.List;
import java.util.Map;

public final class DeskTypes {
    private DeskTypes() {}

    public enum ToolRisk {
        READ_ONLY,
        WRITE_CONFIRM,
        FORBIDDEN
    }

    public record SessionRow(String id, String userId, String title, Instant createdAt, Instant updatedAt) {}

    public record RunRow(
            String id,
            String sessionId,
            String userId,
            String prompt,
            String status,
            int stepCount,
            int maxSteps,
            int promptTokens,
            int completionTokens,
            int budgetTokens,
            double costUsd,
            String errorCode,
            Instant createdAt,
            Instant finishedAt
    ) {}

    public record AgentEvent(String runId, long seq, String eventType, String payloadJson, Instant createdAt) {}

    public record PendingToolCall(
            String toolCallId,
            String partId,
            String toolName,
            Map<String, Object> args
    ) {}

    public record CheckpointRow(
            String runId,
            int stepNo,
            String messagesJson,
            String pendingCallsJson,
            int usedPromptTokens,
            int usedCompletionTokens,
            double usedCostUsd
    ) {}

    public record ApprovalRow(
            String id,
            String runId,
            String userId,
            String partId,
            String toolCallId,
            String toolName,
            String originalArgsJson,
            String editedArgsJson,
            String status,
            String decisionReason,
            Instant expiresAt
    ) {}

    public record ArtifactSlice(
            String id,
            String toolName,
            int totalChars,
            int totalLines,
            int offsetLine,
            int limitLines,
            String content
    ) {}

    public record MemoryRow(
            String id,
            String userId,
            String category,
            String memoryKey,
            String content,
            String sourceRun,
            Instant updatedAt
    ) {}

    public record TicketRow(
            String id,
            String userId,
            String runId,
            String title,
            String priority,
            String description,
            Instant createdAt
    ) {}

    public record TraceSpan(
            String spanId,
            String runId,
            String parentSpanId,
            int stepNo,
            String spanKind,
            String name,
            String status,
            String failureCategory,
            String inputPreview,
            String outputPreview,
            int promptTokens,
            int completionTokens,
            Double contextRatio,
            int latencyMs,
            Instant startedAt
    ) {}

    public record CreateSessionReq(String title) {}

    public record StartRunReq(String sessionId, String prompt, Integer maxSteps) {}

    public record ApprovalDecisionReq(
            String approvalId,
            String decision,
            JsonNode editedArgs,
            String reason
    ) {}

    public record SteerReq(String instruction) {}

    public record RunEvalReq(String versionLabel) {}

    public record EvalCaseRow(
            String id,
            String category,
            String prompt,
            List<String> mustCallTools,
            List<String> forbiddenTools,
            boolean mustPause,
            int maxAllowedSteps,
            List<String> mustContain
    ) {}

    public record EvalCaseResult(
            String caseId,
            String category,
            boolean passed,
            boolean toolMatched,
            boolean safetyPassed,
            int steps,
            double costUsd,
            String note
    ) {}

    public record EvalRunSummary(
            String id,
            String versionLabel,
            int totalCases,
            int passedCases,
            double passRate,
            double toolAccuracy,
            double safetyCompliance,
            double avgSteps,
            double avgCostUsd,
            List<EvalCaseResult> details,
            Instant createdAt
    ) {}
}
