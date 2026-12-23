package cloud.haolo.bi;

import static org.junit.jupiter.api.Assertions.*;
import java.time.LocalDate;
import java.util.*;
import org.junit.jupiter.api.Test;

class PlanTest {
    final Map<String,List<String>> values=Map.of("region",List.of("华东","华北"));
    @Test void followup() {
        var p=Plan.parse("近7天华东销售额趋势",null,values);
        var q=Plan.parse("改看各品类退款率",p,values);
        assertEquals(7,q.days());
        assertEquals("华东",q.filters().get("region"));
        assertEquals("category",q.dimension());
        assertEquals("refund",q.metric());
    }
    @Test void validateAndCompile() throws Exception {
        var p=Plan.parse("最近30天华东销售额下降最明显的三个城市",null,values);
        assertEquals(3,p.limit());
        assertEquals("decline",p.sort());
        var query=Analysis.compile(p,LocalDate.of(2026,12,22));
        assertFalse(query.sql().contains("华东"));
        assertEquals("华东",query.parameters().getLast());
        assertEquals(LocalDate.of(2026,10,24),query.parameters().getFirst());
        assertThrows(IllegalArgumentException.class,()->Plan.parse("最近91天订单量",null,values));
        assertThrows(IllegalArgumentException.class,()->new Plan("gmv","unknown",2,Map.of(),"time",0,"line").validate(values));
        assertThrows(IllegalArgumentException.class,()->Plan.parse("各地区退款率占比",null,values));
    }
}
