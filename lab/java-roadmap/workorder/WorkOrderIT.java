package com.demo.taskcenter.order;

import com.demo.taskcenter.security.Account;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import static com.demo.taskcenter.order.WorkOrderStatus.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

@SpringBootTest
class WorkOrderIT {
    @Autowired WorkOrderService service;
    @Autowired JdbcTemplate db;
    @MockitoSpyBean WorkOrderRepository repo;

    Account account(String username, String role) {
        long id = db.queryForObject("SELECT id FROM app_user WHERE username=?", Long.class, username);
        return new Account(id, Set.of(role));
    }

    @Test
    void notificationFailureRollsBackOrderAndAudit() {
        var alice = account("alice", "REPORTER");
        var bob = account("bob", "AGENT");
        var order = service.create(alice, "回滚检查", "模拟通知写入失败", 3);
        try {
            doThrow(new IllegalStateException("通知失败")).when(repo).notifyUser(eq(alice.id()), any());
            assertThrows(IllegalStateException.class,
                    () -> service.transition(bob, order.id(), Action.ACCEPT, null));
            var restored = service.read(alice, order.id());
            assertEquals(PENDING, restored.status());
            assertEquals(0, restored.version());
            assertEquals(1, service.audit(alice, order.id()).size());
        } finally {
            db.update("DELETE FROM notification WHERE ref_id=?", order.id());
            db.update("DELETE FROM audit_log WHERE target_id=?", order.id());
            db.update("DELETE FROM work_order WHERE id=?", order.id());
        }
    }
}
