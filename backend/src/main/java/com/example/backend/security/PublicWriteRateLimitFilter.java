package com.example.backend.security;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 로그인 없이 열린 쓰기 요청의 IP별 횟수 제한(2026-12-17 보안 점검).
 *
 * - /api/public/** 의 POST·PUT·PATCH·DELETE: 10분에 600회(사무실 PC 여러 대가 IP 하나를 같이 쓰므로
 *   정상 업무(워처 인쇄 반영·현장 완료·사진 업로드)에는 안 걸리게 넉넉히). 도배·자동화 공격만 막는다.
 *
 * 메모리 카운터(서버 1대라 충분). 서버 재시작 시 초기화.
 */
@Slf4j
@Component
public class PublicWriteRateLimitFilter extends OncePerRequestFilter {

    private record Rule(String name, int max, long windowMs) {}

    private static final Rule PUBLIC_WRITE = new Rule("public-write", 600, 10 * 60_000L);

    /** key → [창 시작 ms, 횟수] */
    private final Map<String, long[]> counters = new ConcurrentHashMap<>();

    @Override
    protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain)
            throws ServletException, IOException {
        Rule rule = ruleFor(req);
        if (rule != null) {
            String ip = LoginAttemptLimiter.clientIp(req);
            if (!allow(rule, ip)) {
                log.warn("요청 횟수 제한 [{}] ip={} {} {}", rule.name(), ip, req.getMethod(), req.getRequestURI());
                res.setStatus(429);
                res.setHeader("Retry-After", String.valueOf(rule.windowMs() / 1000));
                res.setContentType("application/json;charset=UTF-8");
                res.getWriter().write("{\"status\":429,\"message\":\"요청이 너무 많습니다. 잠시 후 다시 시도해주세요.\"}");
                return;
            }
        }
        chain.doFilter(req, res);
    }

    private static Rule ruleFor(HttpServletRequest req) {
        String uri = req.getRequestURI();
        String m = req.getMethod();
        if (uri == null || m == null) return null;
        if (uri.startsWith("/api/public/")
                && ("POST".equals(m) || "PUT".equals(m) || "PATCH".equals(m) || "DELETE".equals(m))) {
            return PUBLIC_WRITE;
        }
        return null;
    }

    private boolean allow(Rule rule, String ip) {
        long now = System.currentTimeMillis();
        if (counters.size() > 20_000) prune(now);
        long[] c = counters.compute(rule.name() + "|" + ip, (k, v) -> {
            if (v == null || now - v[0] >= rule.windowMs()) return new long[]{now, 1};
            v[1]++;
            return v;
        });
        return c[1] <= rule.max();
    }

    private void prune(long now) {
        counters.entrySet().removeIf(e -> now - e.getValue()[0] >= 15 * 60_000L);
    }
}
