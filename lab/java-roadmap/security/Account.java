package com.demo.taskcenter.security;

import java.util.Set;

public record Account(long id, Set<String> roles) {
    public boolean has(String role) {
        return roles.contains(role);
    }
}
