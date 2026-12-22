package com.example.backend.service;

import com.example.backend.security.DemoAccess;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.sql.Timestamp;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;
import java.util.function.Consumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 안경 코딩 모드(HD사인 조회)용 SELECT 만 하는 조회.
 *
 * 명세서 날짜 = 이지폼 발행일(easyformSync.efKey) → 없으면 이지폼 입력 날짜 → 없으면(임시저장) 저장 날짜.
 * 금액 = 명세서 합계(total, 부가세 제외) → 없으면 수량×단가 합. 합친 명세서의 딸린 주문(sharedWith)은 금액을 세지 않는다.
 * 매출은 이지폼 입력까지 끝난 명세서만, 작업완료(deleted_at)된 주문도 포함한다.
 */
@Service
@RequiredArgsConstructor
public class ReadOnlyQueryService {

    private static final Pattern YMD = Pattern.compile("(\\d{4})\\D+(\\d{1,2})\\D+(\\d{1,2})");
    private static final int MAX_LIMIT = 50;

    private final JdbcTemplate jdbc;
    private final ObjectMapper json;

    private record Statement(String orderNumber, String title, String client, LocalDate date, boolean finished,
                             long total, String sharedWith, List<Map<String, String>> rows) {}

    public Map<String, Object> statements(String client, String order, String text, LocalDate from, LocalDate to, int limit) {
        int max = Math.max(1, Math.min(MAX_LIMIT, limit));
        // 띄어 쓴 낱말은 순서와 상관없이 한 줄에 모두 있어야 맞음
        List<String> words = text == null ? List.of()
                : java.util.Arrays.stream(text.trim().split("\\s+")).map(ReadOnlyQueryService::norm).filter(w -> !w.isEmpty()).toList();
        List<Statement> hits = new ArrayList<>();
        scan(client, order, false, s -> {
            if (!inRange(s.date(), from, to)) return;
            if (!words.isEmpty() && s.rows().stream().noneMatch(r -> {
                String row = norm(r.get("품목코드") + r.get("품목") + r.get("규격"));
                return words.stream().allMatch(row::contains);
            })) return;
            hits.add(s);
        });
        hits.sort(Comparator.comparing(Statement::date).reversed());
        List<Map<String, Object>> items = hits.stream().limit(max).map(s -> {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("orderNumber", s.orderNumber());
            m.put("client", s.client());
            m.put("title", s.title());
            m.put("date", s.date().toString());
            m.put("finished", s.finished());
            m.put("total", s.total());
            m.put("sharedWith", s.sharedWith());
            m.put("rows", s.rows());
            return m;
        }).toList();
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("count", hits.size());
        body.put("items", items);
        return body;
    }

    public Map<String, Object> sales(LocalDate from, LocalDate to, String client) {
        long[] sum = new long[2];
        Map<String, long[]> byClient = new LinkedHashMap<>();
        Map<String, long[]> byDay = new TreeMap<>();
        scan(client, null, true, s -> {
            if (s.sharedWith() != null || s.total() <= 0 || !inRange(s.date(), from, to)) return;
            for (long[] acc : List.of(sum, byClient.computeIfAbsent(s.client(), k -> new long[2]),
                    byDay.computeIfAbsent(s.date().toString(), k -> new long[2]))) {
                acc[0] += s.total();
                acc[1]++;
            }
        });
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("from", from.toString());
        body.put("to", to.toString());
        body.put("total", sum[0]);
        body.put("count", sum[1]);
        body.put("clients", byClient.entrySet().stream()
                .sorted((a, b) -> Long.compare(b.getValue()[0], a.getValue()[0])).limit(20)
                .map(ReadOnlyQueryService::entry).toList());
        body.put("days", byDay.entrySet().stream().map(ReadOnlyQueryService::entry).toList());
        return body;
    }

    /** 거래처 연락처 — 아이디·비밀번호 칸은 아예 조회하지 않는다. */
    public Map<String, Object> clients(String q) {
        String like = "%" + like(q == null ? "" : q.trim()) + "%";
        List<Map<String, Object>> items = jdbc.query(
                "SELECT company_name, aliases, contact_name, phone, email FROM client_users"
                        + " WHERE (UPPER(company_name) LIKE ? ESCAPE '!' OR UPPER(aliases) LIKE ? ESCAPE '!')"
                        + " AND (username IS NULL OR username NOT LIKE ?)"
                        + " ORDER BY company_name LIMIT 20",
                (rs, i) -> {
                    Map<String, Object> m = new LinkedHashMap<>();
                    m.put("company", rs.getString(1));
                    m.put("aliases", rs.getString(2));
                    m.put("contact", rs.getString(3));
                    m.put("phone", rs.getString(4));
                    m.put("email", rs.getString(5));
                    return m;
                }, like, like, DemoAccess.DEMO_CLIENT_USERNAME_PREFIX + "%");
        return Map.of("items", items);
    }

    private void scan(String client, String order, boolean finishedOnly, Consumer<Statement> each) {
        StringBuilder sql = new StringBuilder(
                "SELECT o.order_number, COALESCE(o.title, o.original_pdf_filename), cu.company_name, e.grid_json, e.easyform_uploaded_at, e.saved_at"
                        + " FROM autoquote_estimate e JOIN orders o ON o.id = e.order_id"
                        + " LEFT JOIN client_users cu ON cu.id = o.client_id WHERE o.order_number NOT LIKE ?");
        List<Object> args = new ArrayList<>(List.of(DemoAccess.DEMO_ORDER_PREFIX + "%"));
        if (finishedOnly) sql.append(" AND e.easyform_uploaded_at IS NOT NULL");
        if (client != null && !client.isBlank()) {
            sql.append(" AND UPPER(cu.company_name) LIKE ? ESCAPE '!'");
            args.add("%" + like(client.trim()) + "%");
        }
        if (order != null && !order.isBlank()) {
            sql.append(" AND UPPER(o.order_number) LIKE ? ESCAPE '!'");
            args.add("%" + like(order.trim()) + "%");
        }
        jdbc.query(sql.toString(), rs -> {
            JsonNode doc;
            try {
                doc = json.readTree(rs.getString(4));
            } catch (Exception ex) {
                return;
            }
            Timestamp uploaded = rs.getTimestamp(5);
            LocalDate date = issueDate(doc);
            if (date == null) date = (uploaded != null ? uploaded : rs.getTimestamp(6)).toLocalDateTime().toLocalDate();
            JsonNode grid = doc.isArray() ? doc : doc.path("grid");
            List<Map<String, String>> rows = new ArrayList<>();
            long sum = 0;
            for (JsonNode g : grid) {
                Map<String, String> r = new LinkedHashMap<>();
                for (String k : List.of("품목코드", "품목", "규격", "수량", "단가")) r.put(k, g.path(k).asText("").trim());
                if (r.values().stream().allMatch(String::isEmpty)) continue;
                rows.add(r);
                long price = num(r.get("단가"));
                if (price != 0) sum += Math.max(1, num(r.get("수량"))) * price;
            }
            long total = num(doc.path("total").asText(""));
            String name = rs.getString(3);
            each.accept(new Statement(rs.getString(1), rs.getString(2),
                    name == null || name.isBlank() ? "(거래처 없음)" : name.trim(), date, uploaded != null,
                    total != 0 ? total : sum,
                    doc.hasNonNull("sharedWith") ? doc.path("sharedWithNumber").asText("다른 주문") : null, rows));
        }, args.toArray());
    }

    private static LocalDate issueDate(JsonNode doc) {
        String[] parts = doc.path("easyformSync").path("efKey").asText("").split("\\|");
        if (parts.length < 2) return null;
        Matcher m = YMD.matcher(parts[1]);
        if (!m.find()) return null;
        try {
            return LocalDate.of(Integer.parseInt(m.group(1)), Integer.parseInt(m.group(2)), Integer.parseInt(m.group(3)));
        } catch (Exception e) {
            return null;
        }
    }

    private static Map<String, Object> entry(Map.Entry<String, long[]> e) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("name", e.getKey());
        m.put("total", e.getValue()[0]);
        m.put("count", e.getValue()[1]);
        return m;
    }

    private static boolean inRange(LocalDate d, LocalDate from, LocalDate to) {
        return (from == null || !d.isBefore(from)) && (to == null || !d.isAfter(to));
    }

    private static long num(String s) {
        try {
            return Math.round(Double.parseDouble(s.replaceAll("[,\\s원]", "")));
        } catch (Exception e) {
            return 0;
        }
    }

    private static String norm(String s) {
        return s == null ? "" : s.replaceAll("\\s+", "").toUpperCase(Locale.ROOT);
    }

    private static String like(String s) {
        return s.toUpperCase(Locale.ROOT).replace("!", "!!").replace("%", "!%").replace("_", "!_");
    }
}
