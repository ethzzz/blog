package cloud.haolo.agentdesk;

import static cloud.haolo.agentdesk.DeskTypes.AgentEvent;

import java.io.IOException;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@Component
public class SseHub {
    private static final Set<String> CLOSE_EVENTS = Set.of("run.paused", "run.finished", "run.failed");

    private final EventStore eventStore;
    private final Map<String, CopyOnWriteArrayList<ClientSub>> subs = new ConcurrentHashMap<>();

    public SseHub(EventStore eventStore) {
        this.eventStore = eventStore;
    }

    public SseEmitter subscribe(String runId, String userId, long afterSeq) {
        eventStore.assertOwner(runId, userId);
        SseEmitter emitter = new SseEmitter(0L);
        ClientSub sub = new ClientSub(emitter, afterSeq);
        subs.computeIfAbsent(runId, k -> new CopyOnWriteArrayList<>()).add(sub);

        Runnable cleanup = () -> remove(runId, sub);
        emitter.onCompletion(cleanup);
        emitter.onTimeout(cleanup);
        emitter.onError(ex -> cleanup.run());

        List<AgentEvent> history = eventStore.findAfter(runId, afterSeq);
        for (AgentEvent ev : history) {
            if (!sub.sendReplay(ev)) {
                cleanup.run();
                return emitter;
            }
        }
        sub.markLiveAndDrain();

        if (eventStore.isTerminalOrPaused(runId)) {
            sub.complete();
        }
        return emitter;
    }

    public AgentEvent emit(String runId, String eventType, Map<String, Object> payload) {
        AgentEvent saved = eventStore.append(runId, eventType, payload);
        var list = subs.get(runId);
        if (list != null) {
            for (ClientSub sub : list) {
                if (!sub.onLive(saved)) {
                    remove(runId, sub);
                }
            }
        }
        return saved;
    }

    private void remove(String runId, ClientSub sub) {
        var list = subs.get(runId);
        if (list != null) {
            list.remove(sub);
            if (list.isEmpty()) {
                subs.remove(runId, list);
            }
        }
    }

    private static final class ClientSub {
        private final SseEmitter emitter;
        private long lastSentSeq;
        private boolean live = false;
        private boolean closed = false;
        private final Deque<AgentEvent> buffer = new ArrayDeque<>();

        ClientSub(SseEmitter emitter, long afterSeq) {
            this.emitter = emitter;
            this.lastSentSeq = afterSeq;
        }

        synchronized boolean sendReplay(AgentEvent ev) {
            return writeIfNew(ev, false);
        }

        synchronized boolean onLive(AgentEvent ev) {
            if (closed) return false;
            if (!live) {
                buffer.addLast(ev);
                return true;
            }
            return writeIfNew(ev, true);
        }

        synchronized void markLiveAndDrain() {
            live = true;
            while (!buffer.isEmpty()) {
                if (!writeIfNew(buffer.pollFirst(), true)) {
                    return;
                }
            }
        }

        synchronized void complete() {
            if (!closed) {
                closed = true;
                emitter.complete();
            }
        }

        private boolean writeIfNew(AgentEvent ev, boolean closeOnTerminal) {
            if (closed) return false;
            if (ev.seq() <= lastSentSeq) return true;
            try {
                emitter.send(SseEmitter.event()
                        .id(String.valueOf(ev.seq()))
                        .name(ev.eventType())
                        .data(ev.payloadJson()));
                lastSentSeq = ev.seq();
                if (closeOnTerminal && CLOSE_EVENTS.contains(ev.eventType())) {
                    closed = true;
                    emitter.complete();
                }
                return true;
            } catch (IOException | IllegalStateException ex) {
                closed = true;
                return false;
            }
        }
    }
}
