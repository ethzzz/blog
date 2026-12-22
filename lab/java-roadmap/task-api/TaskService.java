package com.demo.taskcenter.task;

import com.demo.taskcenter.cache.TaskCacheService;
import com.demo.taskcenter.common.*;
import com.demo.taskcenter.task.dto.TaskQuery;
import com.demo.taskcenter.task.dto.TaskSaveReq;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class TaskService {
    private final TaskMapper mapper;
    private final TaskCacheService cache;

    public TaskService(TaskMapper mapper, TaskCacheService cache) {
        this.mapper = mapper;
        this.cache = cache;
    }

    private void requireOwned(long id, long uid) {
        Long owner = mapper.findOwnerId(id);
        if (owner == null) throw new BusinessException(ErrorCode.TASK_NOT_FOUND);
        if (owner != uid) throw new BusinessException(ErrorCode.ACCESS_DENIED);
    }

    public Task getForUser(long id, long uid) {
        requireOwned(id, uid);
        Task task = cache.findById(id);
        if (task == null) throw new BusinessException(ErrorCode.TASK_NOT_FOUND);
        return task;
    }

    public PageResult<Task> page(long uid, TaskQuery query) {
        long offset = (long) (query.page() - 1) * query.size();
        return new PageResult<>(mapper.owned(uid, query, offset), query.page(),
                query.size(), mapper.count(uid, query));
    }

    @Transactional
    public Task save(Long id, long uid, TaskSaveReq input) {
        Task task = new Task();
        if (id != null) {
            requireOwned(id, uid);
            task = mapper.findById(id);
            if (task == null) throw new BusinessException(ErrorCode.TASK_NOT_FOUND);
        }
        task.setTitle(input.title().strip());
        if (input.priority() != null) task.setPriority(input.priority());
        if (task.getPriority() == null) task.setPriority(3);
        task.setDueAt(input.dueAt());
        task.setRemark(input.meta().remark());
        task.setEstimateMinutes(input.meta().estimateMinutes());
        try {
            if (id == null) mapper.insert(uid, task);
            else if (mapper.update(uid, task) != 1) throw new BusinessException(ErrorCode.TASK_NOT_FOUND);
        } catch (DuplicateKeyException duplicate) {
            throw new BusinessException(ErrorCode.TASK_TITLE_DUPLICATED);
        }
        cache.evictAfterCommit(task.getId());
        return mapper.findById(task.getId());
    }

    @Transactional
    public Task complete(long id, long uid) {
        requireOwned(id, uid);
        mapper.complete(uid, id);
        cache.evictAfterCommit(id);
        return mapper.findById(id);
    }

    @Transactional
    public void deleteForAdmin(long id) {
        if (mapper.delete(id) != 1) throw new BusinessException(ErrorCode.TASK_NOT_FOUND);
        cache.evictAfterCommit(id);
    }
}
