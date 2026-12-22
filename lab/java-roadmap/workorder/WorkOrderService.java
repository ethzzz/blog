package com.demo.taskcenter.order;

import com.demo.taskcenter.common.BusinessException;
import com.demo.taskcenter.common.ErrorCode;
import com.demo.taskcenter.order.WorkOrderRepository.*;
import com.demo.taskcenter.order.WorkOrderStatus.Action;
import com.demo.taskcenter.security.Account;
import java.util.List;
import java.util.Objects;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import static com.demo.taskcenter.order.WorkOrderStatus.*;

@Service
public class WorkOrderService {
    public enum Scope { mine, assigned, pool, all }
    public record Change(Order workOrder, WorkOrderStatus from, WorkOrderStatus to) {}
    private final WorkOrderRepository repo;

    public WorkOrderService(WorkOrderRepository repo) {
        this.repo = repo;
    }

    private static void require(boolean allowed, ErrorCode error) {
        if (!allowed) throw new BusinessException(error);
    }

    @Transactional
    public Order create(Account user, String title, String description, int priority) {
        require(user.has("REPORTER") || user.has("ADMIN"), ErrorCode.ROLE_REQUIRED);
        Order order = repo.create(user.id(), title, description, priority);
        repo.audit(user.id(), "CREATE", order, null);
        return order;
    }

    public Order read(Account user, long id) {
        Order order = repo.find(id);
        require(user.has("ADMIN") || user.id() == order.reporterId()
                || Objects.equals(user.id(), order.assigneeId()), ErrorCode.ACCESS_DENIED);
        return order;
    }

    public List<Audit> audit(Account user, long id) {
        read(user, id);
        return repo.auditTrail(id);
    }

    @Transactional
    public Order edit(Account user, long id, int version, String title, String description, Integer priority) {
        Order old = read(user, id);
        require(user.id() == old.reporterId(), ErrorCode.ACCESS_DENIED);
        require(old.status() == PENDING, ErrorCode.INVALID_TRANSITION);
        require(old.version() == version, ErrorCode.VERSION_CONFLICT);
        int changed = repo.edit(id, version, title == null ? old.title() : title.strip(),
                description == null ? old.description() : description,
                priority == null ? old.priority() : priority);
        require(changed == 1, ErrorCode.VERSION_CONFLICT);
        Order updated = repo.find(id);
        repo.audit(user.id(), "EDIT", updated, old.status());
        return updated;
    }

    private void authorize(Account user, Order order, Action action) {
        if (user.has("ADMIN")) return;
        boolean reporter = order.reporterId() == user.id();
        boolean assignee = Objects.equals(order.assigneeId(), user.id());
        switch (action) {
            case ACCEPT -> {
                require(user.has("AGENT"), ErrorCode.ROLE_REQUIRED);
                require(order.assigneeId() == null || assignee, ErrorCode.NOT_ASSIGNEE);
            }
            case SUBMIT -> require(assignee, ErrorCode.NOT_ASSIGNEE);
            case CONFIRM, REJECT -> require(reporter, ErrorCode.ACCESS_DENIED);
            case CANCEL -> {
                require(reporter, ErrorCode.ACCESS_DENIED);
                require(order.status() != IN_PROGRESS, ErrorCode.ROLE_REQUIRED);
            }
        }
    }

    @Transactional
    public Change transition(Account user, long id, Action action, Long target) {
        Order old = action == Action.ACCEPT ? repo.find(id) : read(user, id);
        authorize(user, old, action);
        WorkOrderStatus next;
        try {
            next = WorkOrderStatus.next(old.status(), action);
        } catch (InvalidTransition invalid) {
            throw new BusinessException(ErrorCode.INVALID_TRANSITION);
        }
        Long assignee = old.assigneeId();
        if (action == Action.ACCEPT) {
            if (user.has("ADMIN")) {
                require(target != null && repo.isAgent(target), ErrorCode.INVALID_PARAM);
                assignee = target;
            } else {
                require(target == null || target == user.id(), ErrorCode.ROLE_REQUIRED);
                assignee = user.id();
            }
        } else {
            require(target == null, ErrorCode.INVALID_PARAM);
        }
        require(repo.transition(old, next, assignee) == 1, ErrorCode.VERSION_CONFLICT);
        Order updated = repo.find(id);
        repo.audit(user.id(), action.name(), updated, old.status());
        Long recipient = switch (action) {
            case ACCEPT, SUBMIT -> Long.valueOf(updated.reporterId());
            case CONFIRM, REJECT -> updated.assigneeId();
            case CANCEL -> user.id() == updated.reporterId()
                    ? updated.assigneeId() : Long.valueOf(updated.reporterId());
        };
        if (recipient != null && recipient != user.id()) repo.notifyUser(recipient, updated);
        return new Change(updated, old.status(), next);
    }

    static void validatePage(int page, int size) {
        require(page > 0 && size > 0 && size <= 50, ErrorCode.INVALID_PARAM);
    }

    public Page list(Account user, Scope scope, WorkOrderStatus status, int page, int size) {
        validatePage(page, size);
        if (scope == Scope.all) require(user.has("ADMIN"), ErrorCode.ROLE_REQUIRED);
        if (scope == Scope.pool || scope == Scope.assigned) {
            require(user.has("ADMIN") || user.has("AGENT"), ErrorCode.ROLE_REQUIRED);
        }
        return repo.list(user.id(), scope, status, page, size);
    }

    public Notices notifications(Account user, boolean unread, int page, int size) {
        validatePage(page, size);
        return repo.notifications(user.id(), unread, page, size);
    }

    @Transactional
    public Notice markRead(Account user, long id) {
        return repo.markRead(user.id(), id);
    }
}
