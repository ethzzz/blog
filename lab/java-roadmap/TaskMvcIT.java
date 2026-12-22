package com.demo.taskcenter.task;

import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest
@AutoConfigureMockMvc
@Transactional
class TaskMvcIT {
    @Autowired MockMvc mvc;

    @Test
    void invalidInputDoesNotHideTheNextSuccessfulRequest() throws Exception {
        mvc.perform(post("/api/tasks").contentType("application/json").content("{}"))
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value(40000));
        String title = UUID.randomUUID().toString();
        String body = """
                {"title":"%s","dueAt":"2099-01-01T10:00:00","meta":{"estimateMinutes":15}}
                """.formatted(title);
        mvc.perform(post("/api/tasks").contentType("application/json").content(body))
                .andExpect(status().isCreated()).andExpect(jsonPath("$.data.id").isString())
                .andExpect(header().exists("X-Trace-Id"));
        mvc.perform(get("/api/tasks").param("keyword", title))
                .andExpect(jsonPath("$.data.items[0].estimateMinutes").value(15));
    }
}
