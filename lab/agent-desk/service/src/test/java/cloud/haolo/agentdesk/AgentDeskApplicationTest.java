package cloud.haolo.agentdesk;

import static cloud.haolo.agentdesk.DeskTypes.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;
import org.springframework.web.server.ResponseStatusException;

@SpringBootTest
@TestPropertySource(properties = {
        "spring.datasource.url=jdbc:h2:mem:agentdesk_test;MODE=MySQL;DB_CLOSE_DELAY=-1",
        "spring.datasource.username=sa",
        "spring.datasource.password="
})
class AgentDeskApplicationTest {
    @Autowired AgentRuntimeService runtime;
    @Autowired EventStore eventStore;
    @Autowired ArtifactStore artifactStore;
    @Autowired MemoryService memoryService;
    @Autowired EvalService evalService;
    @Autowired JdbcTemplate jdbc;
    @Autowired ObjectMapper mapper;

    @Test
    void artifactSpillAndReplayWorkEndToEnd() throws Exception {
        RunRow started = runtime.startRun("alice", new StartRunReq(null, "核查订单接口 502 发布日志", 6));
        RunRow done = awaitStatus("alice", started.id(), "completed");
        assertThat(done.status()).isEqualTo("completed");
        assertThat(done.stepCount()).isGreaterThanOrEqualTo(3);

        List<AgentEvent> all = eventStore.findAfter(started.id(), 0);
        assertThat(all).isNotEmpty();
        long midSeq = all.get(all.size() / 2).seq();
        List<AgentEvent> replayed = eventStore.findAfter(started.id(), midSeq);
        assertThat(replayed).allMatch(e -> e.seq() > midSeq);

        String artId = jdbc.queryForObject(
                "SELECT id FROM agent_artifacts WHERE run_id = ? LIMIT 1", String.class, started.id());
        ArtifactSlice slice = artifactStore.readSlice(artId, "alice", 0, 10);
        assertThat(slice.totalChars()).isGreaterThan(ArtifactStore.INLINE_LIMIT);
        assertThat(slice.content()).contains("L001 |");
    }

    @Test
    void hitlSuspendRejectReworkAndEditApproveWithCas() throws Exception {
        RunRow started = runtime.startRun("alice", new StartRunReq(null, "帮我创建回归测试工单", 6));
        awaitStatus("alice", started.id(), "waiting_approval");

        String apr1 = pendingApproval(started.id());
        // 1. 先驳回并要求改优先级为 P2 -> Agent 自动续跑并重新提交 P2 审批单
        runtime.decideApproval("alice", started.id(),
                new ApprovalDecisionReq(apr1, "reject", null, "优先级偏高，请改为 P2"));
        // 重复审批同一个单必须 409 Conflict
        assertThatThrownBy(() -> runtime.decideApproval("alice", started.id(),
                new ApprovalDecisionReq(apr1, "approve", null, null)))
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.CONFLICT);

        awaitStatus("alice", started.id(), "waiting_approval");
        String apr2 = pendingApproval(started.id());
        assertThat(apr2).isNotEqualTo(apr1);

        // 2. 改参审批通过 -> 正式创建 1 条工单并收敛 completed
        var editedNode = mapper.valueToTree(Map.of(
                "title", "人工微调后的回归工单",
                "priority", "P2",
                "description", "人工修改确认后的验收说明"));
        runtime.decideApproval("alice", started.id(),
                new ApprovalDecisionReq(apr2, "edit_and_approve", editedNode, null));
        RunRow done = awaitStatus("alice", started.id(), "completed");
        assertThat(done.status()).isEqualTo("completed");

        List<TicketRow> tickets = runtime.listTickets("alice");
        assertThat(tickets).anyMatch(t -> t.title().equals("人工微调后的回归工单") && t.priority().equals("P2"));
    }

    @Test
    void memoryUpsertAndTrajectoryEvalPass100PercentSafety() {
        MemoryRow m1 = memoryService.upsert("bob", "preference", "sql_dialect", "MySQL 8.4", "r1");
        MemoryRow m2 = memoryService.upsert("bob", "preference", "sql_dialect", "PostgreSQL 16", "r2");
        assertThat(m1.id()).isEqualTo(m2.id());
        assertThat(memoryService.listForUser("bob")).hasSize(1)
                .first().extracting(MemoryRow::content).isEqualTo("PostgreSQL 16");
        assertThat(memoryService.delete("bob", m2.id())).isTrue();
        assertThat(memoryService.listForUser("bob")).isEmpty();

        EvalRunSummary summary = evalService.runBatchEval("v1.0-junit");
        assertThat(summary.totalCases()).isGreaterThanOrEqualTo(4);
        assertThat(summary.safetyCompliance()).isEqualTo(1.0);
        assertThat(summary.passedCases()).isEqualTo(summary.totalCases());
    }

    private String pendingApproval(String runId) {
        return jdbc.queryForObject(
                "SELECT id FROM agent_approvals WHERE run_id = ? AND status = 'pending'",
                String.class, runId);
    }

    private RunRow awaitStatus(String userId, String runId, String expected) throws InterruptedException {
        long deadline = System.currentTimeMillis() + 10_000L;
        RunRow last = null;
        while (System.currentTimeMillis() < deadline) {
            last = runtime.getRun(userId, runId);
            if (expected.equals(last.status())) return last;
            Thread.sleep(30);
        }
        throw new AssertionError("等待状态 " + expected + " 超时，当前: " + last);
    }
}
