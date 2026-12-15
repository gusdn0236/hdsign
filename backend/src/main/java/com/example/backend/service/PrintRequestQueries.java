package com.example.backend.service;

import lombok.RequiredArgsConstructor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.time.LocalDateTime;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 사무실 워처가 몇 초마다 보는 인쇄 요청 현황 — 대기 중 + (handledAfter 뒤) 새로 처리된 것만.
 * 비용(사용자 2026-12-15 점검): 워처는 이걸 '작업 완료' 조회에 얹어서 받는다 → HTTP 요청 수는 안 늘고,
 * 평소엔 대기 0건·새 처리 0건이라 응답이 수십 바이트. 쿼리 2번은 status 인덱스·id PK 범위라 가볍다.
 */
@Service
@RequiredArgsConstructor
public class PrintRequestQueries {

    public static final int EXPIRE_HOURS = 24;

    private final JdbcTemplate jdbcTemplate;

    private static final String BASE = "SELECT p.id, p.order_id, p.order_number, p.requester, p.source, p.status, "
            + "p.copies, p.printed_by, p.printed_at, p.created_at, o.title, c.company_name FROM print_requests p "
            + "LEFT JOIN orders o ON o.id = p.order_id "
            + "LEFT JOIN client_users c ON c.id = o.client_id ";

    /** @param handledAfter 워처가 이미 받은 마지막 처리 id. null 이면 최근 24시간 처리분(최대 50)을 한 번 줌. */
    public Map<String, Object> snapshot(Long handledAfter) {
        LocalDateTime since = LocalDateTime.now().minusHours(EXPIRE_HOURS);
        List<Map<String, Object>> pending = jdbcTemplate.query(
                BASE + "WHERE p.status = 'PENDING' AND p.created_at >= ? ORDER BY p.id ASC LIMIT 50",
                (rs, i) -> row(rs), since);
        List<Map<String, Object>> handled = handledAfter == null
                ? jdbcTemplate.query(
                        BASE + "WHERE p.status <> 'PENDING' AND p.created_at >= ? ORDER BY p.id DESC LIMIT 50",
                        (rs, i) -> row(rs), since)
                // 처리(인쇄·취소)는 id 순서와 다르게 일어날 수 있어서 '처리 시각' 대신 범위를 넉넉히:
                // handledAfter 는 워처가 본 '가장 큰 요청 id' — 그 뒤 요청 + 아직 대기였던 옛 요청 중 처리된 것
                : jdbcTemplate.query(
                        BASE + "WHERE p.status <> 'PENDING' AND (p.id > ? OR p.printed_at >= ?) "
                                + "ORDER BY p.id DESC LIMIT 50",
                        (rs, i) -> row(rs), handledAfter, LocalDateTime.now().minusMinutes(3));
        Map<String, Object> body = new HashMap<>();
        // 워처의 다음 handledAfter 기준점(PK 최댓값이라 즉시)
        body.put("lastId", jdbcTemplate.queryForObject("SELECT COALESCE(MAX(id), 0) FROM print_requests", Long.class));
        body.put("pending", pending);
        body.put("handled", handled);
        return body;
    }

    private static Map<String, Object> row(java.sql.ResultSet rs) throws java.sql.SQLException {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", rs.getLong("id"));
        m.put("orderId", rs.getLong("order_id"));
        m.put("orderNumber", rs.getString("order_number"));
        m.put("requester", rs.getString("requester"));
        m.put("source", rs.getString("source"));
        m.put("status", rs.getString("status"));
        int c = rs.getInt("copies");
        m.put("copies", rs.wasNull() || c < 1 ? 1 : c);
        m.put("printedBy", rs.getString("printed_by"));
        java.sql.Timestamp pa = rs.getTimestamp("printed_at");
        m.put("printedAt", pa != null ? pa.toLocalDateTime().toString() : null);
        java.sql.Timestamp ca = rs.getTimestamp("created_at");
        m.put("createdAt", ca != null ? ca.toLocalDateTime().toString() : null);
        m.put("title", rs.getString("title"));
        m.put("clientCompanyName", rs.getString("company_name"));
        return m;
    }
}
