package com.demo.taskcenter.task;

import com.demo.taskcenter.task.dto.TaskQuery;
import java.util.List;
import org.apache.ibatis.annotations.*;

@Mapper
public interface TaskMapper {
    @Select("SELECT * FROM task WHERE id = #{id}")
    Task findById(long id);

    @Select("SELECT owner_id FROM task WHERE id = #{id}")
    Long findOwnerId(long id);

    String OWNED = """
            FROM task WHERE owner_id = #{uid}
              AND (#{q.done} IS NULL OR done = #{q.done})
              AND (#{q.keyword} IS NULL OR title LIKE CONCAT('%', #{q.keyword}, '%'))
            """;

    @Select("SELECT COUNT(*) " + OWNED)
    long count(@Param("uid") long uid, @Param("q") TaskQuery query);

    @Select("SELECT * " + OWNED + """
            ORDER BY CASE WHEN #{q.sort} = 'priority' THEN priority END DESC,
                     CASE WHEN #{q.sort} = 'createdAt' THEN created_at END DESC, id DESC
            LIMIT #{q.size} OFFSET #{offset}
            """)
    List<Task> owned(@Param("uid") long uid, @Param("q") TaskQuery query, @Param("offset") long offset);

    @Select("SELECT * FROM task ORDER BY id LIMIT #{limit} OFFSET #{offset}")
    List<Task> exportPage(@Param("limit") int limit, @Param("offset") int offset);

    @Insert("""
            INSERT INTO task(owner_id, title, priority, due_at, remark, estimate_minutes)
            VALUES(#{uid}, #{t.title}, #{t.priority}, #{t.dueAt}, #{t.remark}, #{t.estimateMinutes})
            """)
    @Options(useGeneratedKeys = true, keyProperty = "t.id")
    void insert(@Param("uid") long uid, @Param("t") Task task);

    @Update("""
            UPDATE task SET title=#{t.title}, priority=#{t.priority}, due_at=#{t.dueAt},
                remark=#{t.remark}, estimate_minutes=#{t.estimateMinutes}
            WHERE id=#{t.id} AND owner_id=#{uid}
            """)
    int update(@Param("uid") long uid, @Param("t") Task task);

    @Update("UPDATE task SET done = 1 WHERE id = #{id} AND owner_id = #{uid} AND done = 0")
    int complete(@Param("uid") long uid, @Param("id") long id);

    @Delete("DELETE FROM task WHERE id = #{id}")
    int delete(long id);
}
