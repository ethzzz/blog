package com.demo.taskcenter.security;

import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.ApplicationArguments;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

@Component
@Profile("dev")
public class DemoDataInitializer implements ApplicationRunner {
    private final JdbcTemplate db;
    private final PasswordEncoder encoder;
    private final Map<String, String> users;

    public DemoDataInitializer(JdbcTemplate db, PasswordEncoder encoder,
                               @Value("${spring.application.name}") String application) {
        this.db = db;
        this.encoder = encoder;
        this.users = switch (application) {
            case "task-api" -> Map.of("alice", "USER", "bob", "USER", "admin", "ADMIN");
            case "workorder" -> Map.of("alice", "REPORTER", "bob", "AGENT", "carol", "AGENT", "admin", "ADMIN");
            default -> throw new IllegalArgumentException("未知实验工程 " + application);
        };
    }

    @Override
    @Transactional
    public void run(ApplicationArguments args) {
        for (var user : users.entrySet()) {
            db.update("INSERT IGNORE INTO role(code) VALUES (?)", user.getValue());
            if (db.queryForObject("SELECT COUNT(*) FROM app_user WHERE username = ?",
                    Integer.class, user.getKey()) > 0) continue;
            db.update("INSERT INTO app_user(username, password_hash) VALUES (?, ?)",
                    user.getKey(), encoder.encode("s3cret-pass"));
            db.update("INSERT INTO user_role SELECT id, ? FROM app_user WHERE username = ?",
                    user.getValue(), user.getKey());
        }
    }
}
