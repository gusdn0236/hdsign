package com.example.backend.security;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.List;

/**
 * 안경 코딩 모드(HD사인 조회)용 읽기 전용 열쇠(2026-12-22).
 *
 * - 헤더 X-HD-Read-Key 가 맞고 GET /api/readonly/** 일 때만 ROLE_READER 를 준다.
 *   ROLE_ADMIN 이 아니라서 관리자 주소는 조회도 수정도 못 한다.
 * - 서버에는 열쇠의 SHA-256 만 둔다(READONLY_KEY_SHA256). 비어 있으면 기능이 꺼진다.
 *   열쇠를 바꾸거나 끄려면 그 값만 바꾸거나 지우면 된다.
 */
@Component
public class ReadOnlyKeyFilter extends OncePerRequestFilter {

    public static final String HEADER = "X-HD-Read-Key";
    private static final String PREFIX = "/api/readonly/";

    private final byte[] expected;

    public ReadOnlyKeyFilter(@Value("${readonly.key-sha256:}") String sha256) {
        String v = sha256 == null ? "" : sha256.trim();
        this.expected = v.isEmpty() ? null : HexFormat.of().parseHex(v.toLowerCase(java.util.Locale.ROOT));
    }

    @Override
    protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain)
            throws ServletException, IOException {
        String key = req.getHeader(HEADER);
        if (expected != null && key != null && "GET".equals(req.getMethod())
                && req.getRequestURI().startsWith(PREFIX)
                && MessageDigest.isEqual(expected, sha256(key.trim()))) {
            SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(
                    "readonly", null, List.of(new SimpleGrantedAuthority("ROLE_READER"))));
        }
        chain.doFilter(req, res);
    }

    private static byte[] sha256(String s) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
