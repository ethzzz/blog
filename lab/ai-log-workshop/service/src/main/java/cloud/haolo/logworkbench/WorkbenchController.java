package cloud.haolo.logworkbench;

import static cloud.haolo.logworkbench.LogTypes.*;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Map;
import java.util.concurrent.Semaphore;
import org.springframework.core.env.Environment;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api")
final class WorkbenchController {
    private final Investigator investigator;
    private final byte[] authorization;
    private final Semaphore slots = new Semaphore(4);

    WorkbenchController(Investigator investigator, Environment env) {
        this.investigator = investigator;
        String token = env.getProperty("WORKBENCH_TOKEN", "");
        if ((!investigator.metadata().mode().equals("demo") || investigator.metadata().modelConfigured())
                && token.isBlank()) {
            throw new IllegalArgumentException("WORKBENCH_TOKEN is required for private log sources and model access");
        }
        if (!token.isBlank() && (token.length() < 24 || token.chars().anyMatch(Character::isWhitespace))) {
            throw new IllegalArgumentException("WORKBENCH_TOKEN must be at least 24 characters with no whitespace");
        }
        authorization = token.isBlank() ? new byte[0] : ("Bearer " + token).getBytes(StandardCharsets.UTF_8);
    }

    @GetMapping("/health")
    Map<String, String> health() {
        return Map.of("status", "ok");
    }

    @GetMapping("/metadata")
    Metadata metadata(@RequestHeader(value = "Authorization", defaultValue = "") String token) {
        authorize(token);
        return investigator.metadata();
    }

    @PostMapping("/investigations")
    Result analyze(@RequestHeader(value = "Authorization", defaultValue = "") String token,
                   @RequestBody Request request) {
        authorize(token);
        if (request.question() == null || request.question().isBlank() || request.question().length() > 500) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "请输入 1 至 500 字的排障描述。");
        }
        if (request.service() != null && !request.service().isEmpty()
                && !investigator.metadata().services().contains(request.service())) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "所选服务不在当前数据源的许可范围内。");
        }
        if (request.minutes() != null && (request.minutes() < 1 || request.minutes() > 120)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "查询范围须在 1 至 120 分钟之间。");
        }
        if (!slots.tryAcquire()) {
            throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "当前查询较多，请稍后重试。");
        }
        try {
            return investigator.investigate(request);
        } catch (IOException unavailable) {
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY, "日志源暂不可用，请检查日志目录或查询接口。");
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "查询已中断。");
        } finally {
            slots.release();
        }
    }

    private void authorize(String token) {
        if (authorization.length != 0 && !MessageDigest.isEqual(authorization, token.getBytes(StandardCharsets.UTF_8))) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "请输入工作台访问密钥。");
        }
    }
}
