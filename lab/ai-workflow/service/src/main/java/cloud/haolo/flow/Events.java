package cloud.haolo.flow;

import java.io.IOException;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.socket.*;
import org.springframework.web.socket.config.annotation.*;
import org.springframework.web.socket.handler.TextWebSocketHandler;

@Configuration(proxyBeanMethods = false)
@EnableWebSocket
class Events extends TextWebSocketHandler implements WebSocketConfigurer {
    private final ConcurrentHashMap<WebSocketSession, String> clients = new ConcurrentHashMap<>();

    @Override
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        registry.addHandler(this, "/api/events");
    }

    @Override
    public void afterConnectionEstablished(WebSocketSession session) {
        session.setTextMessageSizeLimit(128);
    }

    @Override
    protected void handleTextMessage(WebSocketSession session, TextMessage message) throws IOException {
        try {
            clients.put(session, UUID.fromString(message.getPayload()).toString());
        } catch (IllegalArgumentException invalid) {
            session.close(CloseStatus.BAD_DATA);
        }
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
        clients.remove(session);
    }

    // Notifications contain only a run ID. The HTTP endpoint checks ownership again.
    void changed(String owner, String id) {
        clients.forEach((session, workspace) -> {
            if (!workspace.equals(owner)) return;
            try {
                synchronized (session) {
                    session.sendMessage(new TextMessage(id));
                }
            } catch (IOException | IllegalStateException disconnected) {
                clients.remove(session);
            }
        });
    }
}
