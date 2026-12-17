package com.example.backend.security;

import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.security.Keys;

import java.nio.charset.StandardCharsets;
import java.util.Date;

/** 테스트 전용: 거래처 로그인 폐기(2026-12-17) 전에 발급되던 거래처(CLIENT) 토큰을 흉내 낸다.
 *  운영 코드는 더 이상 이런 토큰을 만들지 않고, JwtFilter 는 받아도 인증하지 않는다. */
public final class LegacyTokens {
    private LegacyTokens() {}

    public static String client(String secret) {
        return Jwts.builder()
                .subject("test-client")
                .claim("role", "CLIENT")
                .issuedAt(new Date())
                .expiration(new Date(System.currentTimeMillis() + 3_600_000))
                .signWith(Keys.hmacShaKeyFor(secret.getBytes(StandardCharsets.UTF_8)))
                .compact();
    }
}
