package com.demo.taskcenter.order;

import com.demo.taskcenter.common.ApiResponse;
import com.demo.taskcenter.common.BusinessException;
import com.demo.taskcenter.common.ErrorCode;
import com.demo.taskcenter.order.WorkOrderRepository.*;
import com.demo.taskcenter.order.WorkOrderService.*;
import com.demo.taskcenter.security.Account;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api")
public class WorkOrderController {
    public record NewOrder(@NotBlank @Size(max=120) String title,
                           @NotBlank @Size(max=5000) String description,
                           @NotNull @Min(1) @Max(5) Integer priority) {}
    public record Edit(@NotNull @Min(0) Integer version,
                       @Size(max=120) String title, @Size(max=5000) String description,
                       @Min(1) @Max(5) Integer priority) {}
    public record Transition(@NotNull WorkOrderStatus.Action action, Long assigneeId) {}

    private final WorkOrderService service;

    public WorkOrderController(WorkOrderService service) {
        this.service = service;
    }

    @PostMapping("/work-orders")
    @ResponseStatus(HttpStatus.CREATED)
    public ApiResponse<Order> create(@AuthenticationPrincipal Account user, @Valid @RequestBody NewOrder req) {
        return ApiResponse.ok(service.create(user, req.title().strip(), req.description(), req.priority()));
    }

    @GetMapping("/work-orders/{id}")
    public ApiResponse<Order> read(@AuthenticationPrincipal Account user, @PathVariable long id) {
        return ApiResponse.ok(service.read(user, id));
    }

    @PatchMapping("/work-orders/{id}")
    public ApiResponse<Order> edit(@AuthenticationPrincipal Account user, @PathVariable long id,
                                   @Valid @RequestBody Edit req) {
        if ((req.title() != null && req.title().isBlank()) ||
                (req.description() != null && req.description().isBlank()) ||
                (req.title() == null && req.description() == null && req.priority() == null)) {
            throw new BusinessException(ErrorCode.INVALID_PARAM);
        }
        return ApiResponse.ok(service.edit(user, id, req.version(), req.title(), req.description(), req.priority()));
    }

    @GetMapping("/work-orders")
    public ApiResponse<Page> list(@AuthenticationPrincipal Account user,
            @RequestParam(defaultValue="mine") Scope scope, @RequestParam(required=false) WorkOrderStatus status,
            @RequestParam(defaultValue="1") int page, @RequestParam(defaultValue="20") int size) {
        return ApiResponse.ok(service.list(user, scope, status, page, size));
    }

    @PostMapping("/work-orders/{id}/transitions")
    public ApiResponse<Change> change(@AuthenticationPrincipal Account user, @PathVariable long id,
                                      @Valid @RequestBody Transition req) {
        return ApiResponse.ok(service.transition(user, id, req.action(), req.assigneeId()));
    }

    @GetMapping("/work-orders/{id}/audit")
    public ApiResponse<List<Audit>> audit(@AuthenticationPrincipal Account user, @PathVariable long id) {
        return ApiResponse.ok(service.audit(user, id));
    }

    @GetMapping("/notifications")
    public ApiResponse<Notices> notifications(@AuthenticationPrincipal Account user,
            @RequestParam(defaultValue="false") boolean unread,
            @RequestParam(defaultValue="1") int page, @RequestParam(defaultValue="20") int size) {
        return ApiResponse.ok(service.notifications(user, unread, page, size));
    }

    @PostMapping("/notifications/{id}/read")
    public ApiResponse<Notice> markRead(@AuthenticationPrincipal Account user, @PathVariable long id) {
        return ApiResponse.ok(service.markRead(user, id));
    }
}
