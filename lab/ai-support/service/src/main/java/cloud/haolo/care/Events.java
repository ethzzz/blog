package cloud.haolo.care;

import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.socket.*;
import org.springframework.web.socket.config.annotation.*;
import org.springframework.web.socket.handler.TextWebSocketHandler;

@Configuration(proxyBeanMethods=false)
@EnableWebSocket
class Events extends TextWebSocketHandler implements WebSocketConfigurer {
    final Map<WebSocketSession,String> sessions=new ConcurrentHashMap<>();
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        registry.addHandler(this,"/api/events");
    }
    public void afterConnectionEstablished(WebSocketSession session) { session.setTextMessageSizeLimit(80); }
    protected void handleTextMessage(WebSocketSession session,TextMessage message) throws Exception {
        try {sessions.put(session,UUID.fromString(message.getPayload()).toString());}
        catch(IllegalArgumentException e){session.close(CloseStatus.BAD_DATA);}
    }
    public void afterConnectionClosed(WebSocketSession session,CloseStatus status){ sessions.remove(session); }
    void refresh(String space){
        sessions.forEach((session,id)->{
            if(id.equals(space)) try {
                synchronized(session){session.sendMessage(new TextMessage("refresh"));}
            } catch(Exception e){sessions.remove(session);}
        });
    }
}
