package cloud.haolo.care;

import java.time.Instant;
import java.util.*;

public class Desk {
    public List<Member> members;
    public List<Product> products;
    public List<Ticket> tickets;
    public String policy;
    public int days,revision;
    public boolean enabled;

    record Member(String id,String name,String level) {}
    record Product(String id,String name,String spec,String description) {}
    record Message(String who,String text,String at) {}
    static void check(boolean valid,String message) {
        if(!valid) throw new IllegalArgumentException(message);
    }
    static String clean(String text,int limit) {
        check(text!=null&&!text.isBlank()&&text.length()<=limit,"请填写 1 至 "+limit+" 个字符");
        return text.strip();
    }
    public static class Ticket {
        public String id,buyer,sku,city,date,channel,stage,mode,refund,reason;
        public String job="",decision="",note="",last="";
        public int cents,days,rating;
        public List<String> track;
        public List<Message> messages;
        public void say(String who,String text) {
            last="";
            if(messages.size()>=80) messages.removeFirst();
            messages.add(new Message(who,text,Instant.now().toString()));
        }
        boolean activeRefund() { return "pending".equals(refund)||"processing".equals(refund); }
        void handoff() {
            if(!mode.equals("human")&&!mode.equals("waiting")){
                mode="waiting";
                say("system","已转入人工队列，客服接入后会在这里回复。");
            }
        }
        void apply(String why,int window) {
            check(refund.equals("none")||refund.equals("rejected"),"该订单已申请或已退款");
            check(days<=window,"已超出当前售后期限，请联系人工客服");
            reason=clean(why,160); decision=""; rating=0; refund="pending";
            handoff();
            say("system","已确认申请全额退款，等待审核。申请原因："+reason);
        }
        void review(boolean approve,String text) {
            check(refund.equals("pending"),"申请已处理或不存在");
            if(approve){
                refund="processing"; job=UUID.randomUUID().toString(); decision="审核通过";
                say("system","退款已获批准，正在模拟原路退回。");
            } else {
                decision=clean(text,160); refund="rejected";
                say("system","暂未通过退款审核。原因："+decision);
            }
        }
        boolean settle(String expected) {
            if(!"processing".equals(refund)||!job.equals(expected)) return false;
            refund="paid"; mode="closed";
            say("system","模拟退款已到账，金额 ¥"+money(cents)+"。本次服务已结束，欢迎评价。");
            return true;
        }
    }
    static String money(int cents){return java.math.BigDecimal.valueOf(cents,2).toPlainString();}
    Ticket ticket(String id){
        return tickets.stream().filter(t->t.id.equals(id)).findFirst()
            .orElseThrow(()->new IllegalArgumentException("未找到该订单"));
    }
    Product product(String sku){
        return products.stream().filter(p->p.id().equals(sku)).findFirst()
            .orElseThrow(()->new IllegalArgumentException("未找到该商品"));
    }
    Desk visible(String role,String buyer) {
        if("buyer".equals(role)){
            tickets=tickets.stream().filter(t->t.buyer.equals(buyer)).toList();
            tickets.forEach(t->{ t.note=""; t.job=""; });
            members=members.stream().filter(m->m.id().equals(buyer)).toList();
        }
        return this;
    }
}
