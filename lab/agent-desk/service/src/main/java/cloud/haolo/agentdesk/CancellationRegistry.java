package cloud.haolo.agentdesk;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicBoolean;
import org.springframework.stereotype.Component;

@Component
public class CancellationRegistry {
    private final Map<String, RunCancelToken> tokens = new ConcurrentHashMap<>();

    public RunCancelToken register(String runId) {
        RunCancelToken token = new RunCancelToken();
        tokens.put(runId, token);
        return token;
    }

    public void cancel(String runId) {
        RunCancelToken token = tokens.get(runId);
        if (token != null) {
            token.cancel();
        }
    }

    public void unregister(String runId) {
        tokens.remove(runId);
    }

    public static final class RunCancelToken {
        private final AtomicBoolean cancelled = new AtomicBoolean(false);
        private final CopyOnWriteArrayList<Runnable> hooks = new CopyOnWriteArrayList<>();

        public boolean isCancelled() {
            return cancelled.get();
        }

        public void onCancel(Runnable hook) {
            if (cancelled.get()) {
                hook.run();
            } else {
                hooks.add(hook);
            }
        }

        void cancel() {
            if (cancelled.compareAndSet(false, true)) {
                hooks.forEach(Runnable::run);
            }
        }
    }
}
