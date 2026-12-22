package com.demo.taskcenter.task;

import com.demo.taskcenter.security.JwtService;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest
@AutoConfigureMockMvc
class TaskApiIT {
    @Autowired MockMvc mvc;
    @Autowired JwtService jwt;
    @Autowired JdbcTemplate db;
    @Autowired StringRedisTemplate redis;
    @Autowired ObjectMapper json;

    String bearer(String username) {
        long id = db.queryForObject("SELECT id FROM app_user WHERE username=?", Long.class, username);
        return "Bearer " + jwt.issue(id, username);
    }

    @Test
    void cacheHitStillRequiresOwnershipAndCommitEvictsIt() throws Exception {
        String alice = bearer("alice");
        String bob = bearer("bob");
        String title = UUID.randomUUID().toString();
        String input = """
                {"title":"%s","dueAt":"2099-05-01T10:00:00","meta":{}}
                """.formatted(title);
        var response = mvc.perform(post("/api/tasks").header("Authorization", alice)
                        .contentType("application/json").content(input))
                .andExpect(status().isCreated()).andReturn().getResponse();
        String id = json.readTree(response.getContentAsByteArray()).at("/data/id").asText();
        String path = "/api/tasks/" + id;
        String key = "task:v1:detail:" + id;
        try {
            mvc.perform(get(path)).andExpect(status().isUnauthorized());
            mvc.perform(get(path).header("Authorization", alice)).andExpect(jsonPath("$.data.done").value(false));
            assertTrue(redis.hasKey(key));
            mvc.perform(get(path).header("Authorization", bob)).andExpect(status().isForbidden());
            mvc.perform(delete(path).header("Authorization", alice)).andExpect(status().isForbidden());
            mvc.perform(get("/api/tasks").param("keyword", title).header("Authorization", bob))
                    .andExpect(jsonPath("$.data.total").value(0));
            mvc.perform(post(path + "/complete").header("Authorization", alice))
                    .andExpect(jsonPath("$.data.done").value(true));
            assertFalse(redis.hasKey(key));
            mvc.perform(get(path).header("Authorization", alice)).andExpect(jsonPath("$.data.done").value(true));
        } finally {
            mvc.perform(delete(path).header("Authorization", bearer("admin"))).andExpect(status().isOk());
        }
    }
}
