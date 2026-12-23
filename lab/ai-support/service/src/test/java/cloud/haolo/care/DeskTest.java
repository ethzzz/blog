package cloud.haolo.care;

import static org.junit.jupiter.api.Assertions.*;
import java.util.*;
import org.junit.jupiter.api.Test;

class DeskTest {
    Desk.Ticket fixture(){
        var t=new Desk.Ticket();
        t.mode="bot";t.refund="none";t.messages=new ArrayList<>();t.days=3;t.cents=82923;
        return t;
    }
    @Test void approvedJobSettlesOnce(){
        var t=fixture();
        t.apply("物流异常",7);
        assertEquals("waiting",t.mode);
        assertThrows(IllegalArgumentException.class,()->t.apply("再申请",7));
        t.review(true,null);
        assertFalse(t.settle("other"));
        assertTrue(t.settle(t.job));
        assertFalse(t.settle(t.job));
        assertEquals("paid",t.refund);
        assertTrue(t.messages.getLast().text().contains("829.23"));
    }
    @Test void rejectIsNotARefund(){
        var t=fixture();
        assertThrows(IllegalArgumentException.class,()->t.apply("超期",2));
        t.apply("退货",3);
        t.review(false,"请先提交凭证");
        assertEquals("rejected",t.refund);
        assertFalse(t.settle("stale"));
        t.apply("已提交",3);
        assertEquals("pending",t.refund);
    }
    @Test void cannotPostFromBuyer(){
        assertThrows(org.springframework.web.server.ResponseStatusException.class,
            ()->new Api.Actor("test","buyer","B01").require("agent"));
    }
}
