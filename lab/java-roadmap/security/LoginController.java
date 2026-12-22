package com.demo.taskcenter.security;

import com.demo.taskcenter.common.ApiResponse;
import com.demo.taskcenter.common.BusinessException;
import com.demo.taskcenter.common.ErrorCode;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.web.bind.annotation.*;

@RestController
public class LoginController {
    public record Credentials(@NotBlank String username, @NotBlank String password) {}
    private record User(long id, String hash) {}

    private final JdbcTemplate db;
    private final PasswordEncoder encoder;
    private final JwtService jwt;

    public LoginController(JdbcTemplate db, PasswordEncoder encoder, JwtService jwt) {
        this.db = db;
        this.encoder = encoder;
        this.jwt = jwt;
    }

    @PostMapping("/api/auth/login")
    public ApiResponse<Map<String, String>> login(@Valid @RequestBody Credentials request) {
        var users = db.query("SELECT id, password_hash FROM app_user WHERE username = ?",
                (rs, row) -> new User(rs.getLong(1), rs.getString(2)), request.username());
        if (users.isEmpty() || !encoder.matches(request.password(), users.getFirst().hash())) {
            throw new BusinessException(ErrorCode.UNAUTHENTICATED);
        }
        return ApiResponse.ok(Map.of("accessToken", jwt.issue(users.getFirst().id(), request.username())));
    }
}
