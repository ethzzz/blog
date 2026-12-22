package com.demo.taskcenter.security;

import com.demo.taskcenter.common.ApiResponse;
import com.demo.taskcenter.common.ErrorCode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.jsonwebtoken.JwtException;
import jakarta.servlet.*;
import jakarta.servlet.http.*;
import java.io.IOException;
import java.util.Set;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.config.annotation.method.configuration.EnableMethodSecurity;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.web.filter.OncePerRequestFilter;

@Configuration
@EnableMethodSecurity
public class SecurityConfig {
    @Bean
    PasswordEncoder encoder() {
        return new BCryptPasswordEncoder(12);
    }

    @Bean
    SecurityFilterChain api(HttpSecurity http, JwtService jwt, JdbcTemplate db, ObjectMapper json)
            throws Exception {
        var bearer = new OncePerRequestFilter() {
            @Override
            protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res,
                    FilterChain chain) throws ServletException, IOException {
                String header = req.getHeader("Authorization");
                if (header != null && header.startsWith("Bearer ")) {
                    try {
                        long id = jwt.userId(header.substring(7));
                        var roles = db.queryForList("""
                                SELECT role_code FROM user_role r JOIN app_user u ON u.id = r.user_id
                                WHERE r.user_id = ?
                                """, String.class, id);
                        if (!roles.isEmpty()) {
                            var authorities = roles.stream()
                                    .map(role -> new SimpleGrantedAuthority("ROLE_" + role)).toList();
                            var principal = new Account(id, Set.copyOf(roles));
                            SecurityContextHolder.getContext().setAuthentication(
                                    new UsernamePasswordAuthenticationToken(principal, null, authorities));
                        }
                    } catch (JwtException | IllegalArgumentException invalid) {
                        reject(res, json, ErrorCode.UNAUTHENTICATED);
                        return;
                    }
                }
                chain.doFilter(req, res);
            }
        };
        return http.csrf(csrf -> csrf.disable())
                .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .authorizeHttpRequests(routes -> routes
                        .requestMatchers("/api/auth/login", "/actuator/health", "/actuator/health/**").permitAll()
                        .requestMatchers("/api/exports", "/api/exports/**").hasRole("ADMIN")
                        .anyRequest().authenticated())
                .exceptionHandling(errors -> errors
                        .authenticationEntryPoint((req, res, ex) -> reject(res, json, ErrorCode.UNAUTHENTICATED))
                        .accessDeniedHandler((req, res, ex) -> reject(res, json, ErrorCode.ACCESS_DENIED)))
                .addFilterBefore(bearer, UsernamePasswordAuthenticationFilter.class)
                .build();
    }

    private static void reject(HttpServletResponse res, ObjectMapper json, ErrorCode code) throws IOException {
        res.setStatus(code.getStatus().value());
        res.setContentType("application/json;charset=UTF-8");
        json.writeValue(res.getOutputStream(), ApiResponse.fail(code.getCode(), code.getMessage()));
    }
}
