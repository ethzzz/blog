package com.demo.taskcenter.task;

import com.demo.taskcenter.common.*;
import com.demo.taskcenter.security.Account;
import com.demo.taskcenter.task.dto.*;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/tasks")
public class TaskController {
    private final TaskService service;

    public TaskController(TaskService service) {
        this.service = service;
    }

    @GetMapping
    public ApiResponse<PageResult<Task>> page(@AuthenticationPrincipal Account user,
                                              @Validated @ModelAttribute TaskQuery query) {
        return ApiResponse.ok(service.page(user.id(), query));
    }

    @GetMapping("/{id}")
    public ApiResponse<Task> get(@AuthenticationPrincipal Account user, @PathVariable long id) {
        return ApiResponse.ok(service.getForUser(id, user.id()));
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public ApiResponse<Task> create(@AuthenticationPrincipal Account user,
            @Validated(ValidateGroups.Create.class) @RequestBody TaskSaveReq input) {
        return ApiResponse.ok(service.save(null, user.id(), input));
    }

    @PutMapping("/{id}")
    public ApiResponse<Task> update(@AuthenticationPrincipal Account user, @PathVariable long id,
            @Validated(ValidateGroups.Update.class) @RequestBody TaskSaveReq input) {
        return ApiResponse.ok(service.save(id, user.id(), input));
    }

    @PostMapping("/{id}/complete")
    public ApiResponse<Task> complete(@AuthenticationPrincipal Account user, @PathVariable long id) {
        return ApiResponse.ok(service.complete(id, user.id()));
    }

    @DeleteMapping("/{id}")
    public ApiResponse<Void> delete(@AuthenticationPrincipal Account user, @PathVariable long id) {
        if (!user.has("ADMIN")) throw new BusinessException(ErrorCode.ACCESS_DENIED);
        service.deleteForAdmin(id);
        return ApiResponse.ok(null);
    }
}
