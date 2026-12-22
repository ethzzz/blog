package com.demo.taskcenter.order;

import com.demo.taskcenter.common.BusinessException;
import com.demo.taskcenter.common.ErrorCode;
import com.demo.taskcenter.security.JwtService;
import com.demo.taskcenter.security.SecurityConfig;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@WebMvcTest(WorkOrderController.class)
@Import(SecurityConfig.class)
class WorkOrderControllerTest {
    @Autowired MockMvc mvc;
    @MockitoBean WorkOrderService service;
    @MockitoBean JwtService jwt;
    @MockitoBean JdbcTemplate db;

    @Test
    void authenticationAccessAndConflictAreDistinct() throws Exception {
        String url = "/api/work-orders/1";
        mvc.perform(get(url)).andExpect(status().isUnauthorized()).andExpect(jsonPath("$.code").value(40101));
        when(jwt.userId("test")).thenReturn(2L);
        when(db.queryForList(anyString(), eq(String.class), eq(2L))).thenReturn(List.of("AGENT"));
        when(service.read(any(), eq(1L))).thenThrow(new BusinessException(ErrorCode.ACCESS_DENIED));
        mvc.perform(get(url).header("Authorization", "Bearer test"))
                .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value(40301));
        when(service.transition(any(), eq(1L), eq(WorkOrderStatus.Action.ACCEPT), isNull()))
                .thenThrow(new BusinessException(ErrorCode.INVALID_TRANSITION));
        mvc.perform(post(url + "/transitions").header("Authorization", "Bearer test")
                        .contentType("application/json").content("{\"action\":\"ACCEPT\"}"))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value(40911));
    }
}
