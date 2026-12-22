package com.demo.taskcenter.order;

import com.demo.taskcenter.common.BusinessException;
import com.demo.taskcenter.common.ErrorCode;
import com.demo.taskcenter.order.WorkOrderRepository.Order;
import com.demo.taskcenter.security.Account;
import java.util.Set;
import org.junit.jupiter.api.Test;
import static com.demo.taskcenter.order.WorkOrderStatus.*;
import static com.demo.taskcenter.order.WorkOrderStatus.Action.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class WorkOrderServiceTest {
    @Test
    void allTwentyFiveCombinationsMatchTheContract() {
        WorkOrderStatusCheck.main(new String[0]);
    }

    @Test
    void failedCompareAndSetWritesNothingElse() {
        var repo = mock(WorkOrderRepository.class);
        var service = new WorkOrderService(repo);
        var old = new Order(1, "打印机", "卡纸", 3, PENDING, 2, null, 0, null, null);
        when(repo.find(1)).thenReturn(old);
        when(repo.transition(old, IN_PROGRESS, 3L)).thenReturn(0);
        var actor = new Account(3, Set.of("AGENT"));
        var error = assertThrows(BusinessException.class, () -> service.transition(actor, 1, ACCEPT, null));
        assertEquals(ErrorCode.VERSION_CONFLICT, error.getErrorCode());
        verify(repo).find(1);
        verify(repo).transition(old, IN_PROGRESS, 3L);
        verifyNoMoreInteractions(repo);
    }
}
