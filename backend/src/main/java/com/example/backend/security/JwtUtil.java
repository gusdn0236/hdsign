package com.example.backend.security;

import io.jsonwebtoken.Claims;
import io.jsonwebtoken.JwtException;
import io.jsonwebtoken.Jws;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.security.Keys;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import javax.crypto.SecretKey;
import java.nio.charset.StandardCharsets;
import java.util.Date;

@Component
public class JwtUtil {

    private final SecretKey key;
    private final long expirationMs;

    public JwtUtil(
            @Value("${jwt.secret}") String secret,
            @Value("${jwt.expiration-ms:86400000}") long expirationMs
    ) {
        // 보안(2026-12-17): application.properties 의 기본값(코드에 공개된 값)으로 운영 중이면
        // 누구나 관리자 토큰을 만들 수 있다. 운영 다운을 피하려고 멈추진 않고 크게 경고만 남긴다.
        if (secret == null || secret.contains("change-this-jwt-secret") || secret.length() < 32) {
            org.slf4j.LoggerFactory.getLogger(JwtUtil.class).error(
                "[보안 경고] JWT_SECRET 이 설정되지 않았거나 기본값/너무 짧음 — 환경변수 JWT_SECRET 에 64자 이상 무작위 값을 넣으세요.");
        }
        this.key = Keys.hmacShaKeyFor(secret.getBytes(StandardCharsets.UTF_8));
        this.expirationMs = expirationMs;
    }

    public String generateAdminToken(String username) {
        return Jwts.builder()
                .subject(username)
                .claim("role", "ADMIN")
                .issuedAt(new Date())
                .expiration(new Date(System.currentTimeMillis() + expirationMs))
                .signWith(key)
                .compact();
    }

    public String generateToken(String username) {
        return generateAdminToken(username);
    }

    /** 데모(둘러보기) 관리자 토큰 — role 은 ADMIN 이지만 demo=true 가 박혀
     *  JwtFilter 가 GET 외 모든 요청을 403 으로 막는다. */
    public String generateDemoAdminToken(String username) {
        return generateDemoToken(username, "ADMIN", expirationMs);
    }

    private String generateDemoToken(String username, String role, long ttlMs) {
        return Jwts.builder()
                .subject(username)
                .claim("role", role)
                .claim("demo", true)
                .issuedAt(new Date())
                .expiration(new Date(System.currentTimeMillis() + ttlMs))
                .signWith(key)
                .compact();
    }

    public String extractUsername(String token) {
        return parseClaims(token).getPayload().getSubject();
    }

    public String extractRole(String token) {
        return (String) parseClaims(token).getPayload().get("role");
    }

    /** 데모 계정 토큰이면 true. demo 클레임이 없는 일반 토큰은 false. */
    public boolean extractDemo(String token) {
        return Boolean.TRUE.equals(parseClaims(token).getPayload().get("demo"));
    }

    public boolean validateToken(String token) {
        try {
            parseClaims(token);
            return true;
        } catch (JwtException | IllegalArgumentException e) {
            return false;
        }
    }

    private Jws<Claims> parseClaims(String token) {
        return Jwts.parser().verifyWith(key).build().parseSignedClaims(token);
    }
}
