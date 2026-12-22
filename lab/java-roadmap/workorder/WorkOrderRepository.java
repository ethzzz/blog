package com.demo.taskcenter.order;

import com.demo.taskcenter.common.BusinessException;
import com.demo.taskcenter.common.ErrorCode;
import java.time.LocalDateTime;
import java.util.List;
import org.springframework.jdbc.core.DataClassRowMapper;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
public class WorkOrderRepository {
    public record Order(long id, String title, String description, int priority,
                        WorkOrderStatus status, long reporterId, Long assigneeId, int version,
                        LocalDateTime updatedAt, LocalDateTime closedAt) {}
    public record Summary(long id, String title, int priority, WorkOrderStatus status,
                          long reporterId, Long assigneeId, int version, LocalDateTime updatedAt) {}
    public record Audit(long id, long actorId, String action, String fromStatus,
                        String toStatus, String summary, LocalDateTime createdAt) {}
    public record Notice(long id, long refId, String body, LocalDateTime readAt) {}
    public record Notices(List<Notice> items, long unreadCount) {}
    public record Page(List<Summary> items, int page, int size, Long total) {}

    private final JdbcTemplate db;
    private final JdbcClient sql;

    public WorkOrderRepository(JdbcTemplate db) {
        this.db = db;
        this.sql = JdbcClient.create(db);
    }

    Order find(long id) {
        return sql.sql("SELECT * FROM work_order WHERE id = ?").param(id)
                .query(Order.class).optional()
                .orElseThrow(() -> new BusinessException(ErrorCode.WORK_ORDER_NOT_FOUND));
    }

    Order create(long uid, String title, String description, int priority) {
        db.update("INSERT INTO work_order(reporter_id,title,description,priority) VALUES(?,?,?,?)",
                uid, title, description, priority);
        // The surrounding transaction keeps both calls on the same connection.
        return find(db.queryForObject("SELECT LAST_INSERT_ID()", Long.class));
    }

    boolean isAgent(long uid) {
        return db.queryForObject("SELECT COUNT(*) FROM user_role WHERE user_id=? AND role_code='AGENT'",
                Integer.class, uid) == 1;
    }

    int transition(Order order, WorkOrderStatus next, Long assigneeId) {
        return db.update("""
                UPDATE work_order SET status=?, assignee_id=?, version=version+1,
                    closed_at=IF(? IN ('DONE','CANCELLED'),CURRENT_TIMESTAMP,NULL)
                WHERE id=? AND status=? AND version=?
                """, next.name(), assigneeId, next.name(), order.id(), order.status().name(), order.version());
    }

    int edit(long id, int version, String title, String description, int priority) {
        return db.update("""
                UPDATE work_order SET title=?, description=?, priority=?, version=version+1
                WHERE id=? AND status='PENDING' AND version=?
                """, title, description, priority, id, version);
    }

    Page list(long uid, WorkOrderService.Scope scope, WorkOrderStatus status, int page, int size) {
        String where = switch (scope) {
            case mine -> "reporter_id = :uid";
            case assigned -> "assignee_id = :uid";
            case pool -> "status = 'PENDING' AND assignee_id IS NULL";
            case all -> "1=1";
        };
        if (status != null) where += " AND status = :status";
        String order = scope == WorkOrderService.Scope.all ? "id DESC" : "updated_at DESC, id DESC";
        var params = new java.util.HashMap<String, Object>();
        params.put("uid", uid);
        if (status != null) params.put("status", status.name());
        Long total = page == 1 ? sql.sql("SELECT COUNT(*) FROM work_order WHERE " + where)
                .params(params).query(Long.class).single() : null;
        var items = sql.sql("""
                SELECT id,title,priority,status,reporter_id,assignee_id,version,updated_at
                FROM work_order WHERE
                """ + where + " ORDER BY " + order + " LIMIT :size OFFSET :offset")
                .params(params).param("size", size).param("offset", (long) (page - 1) * size)
                .query(Summary.class).list();
        return new Page(items, page, size, total);
    }

    void audit(long actor, String action, Order order, WorkOrderStatus from) {
        db.update("""
                INSERT INTO audit_log(actor_id,action,target_id,from_status,to_status,summary)
                VALUES(?,?,?,?,?,?)
                """, actor, action, order.id(), from == null ? null : from.name(),
                order.status().name(), action + " -> " + order.status());
    }

    List<Audit> auditTrail(long id) {
        return sql.sql("SELECT * FROM audit_log WHERE target_id=? ORDER BY id")
                .param(id).query(Audit.class).list();
    }

    void notifyUser(long recipient, Order order) {
        db.update("INSERT INTO notification(user_id,type,body,ref_id) VALUES(?,?,?,?)",
                recipient, "WORK_ORDER_" + order.status(), "工单 #" + order.id() + " 进入 " + order.status(), order.id());
    }

    Notices notifications(long uid, boolean unread, int page, int size) {
        String query = "SELECT * FROM notification WHERE user_id = ?"
                + (unread ? " AND read_at IS NULL" : "") + " ORDER BY id DESC LIMIT ? OFFSET ?";
        var items = db.query(query, DataClassRowMapper.newInstance(Notice.class), uid, size, (long) (page - 1) * size);
        long count = db.queryForObject("SELECT COUNT(*) FROM notification WHERE user_id=? AND read_at IS NULL",
                Long.class, uid);
        return new Notices(items, count);
    }

    Notice markRead(long uid, long id) {
        db.update("UPDATE notification SET read_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=? AND read_at IS NULL",
                id, uid);
        return sql.sql("SELECT * FROM notification WHERE id=? AND user_id=?").params(id, uid)
                .query(Notice.class).optional()
                .orElseThrow(() -> new BusinessException(ErrorCode.RESOURCE_NOT_FOUND));
    }
}
