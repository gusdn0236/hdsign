package com.example.backend.autoquote.analytics;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.extern.slf4j.Slf4j;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.sql.Timestamp;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.YearMonth;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 매출분석 — <b>홈페이지에서 이지폼 입력까지 끝낸 명세서만</b> 모은다(2026-11-24 사용자 결정: 옛 이지폼 추출 파일은 뺌).
 * 30분마다 자동으로 다시 모으고, 화면 [지금 업데이트]로 즉시 다시 모은다.
 *
 * <p>화면(2026-12-29 새 구성: 한눈에·거래처·품목·명세서)은 고른 달 + 지난달 명세서를 받아 직접 더한다.
 * 매출 = 명세서 합계(VAT 제외). 없으면 줄 합계. 취소·차감(마이너스)은 그대로 뺀다.
 */
@Slf4j
@Service
public class SalesAnalyticsService {

    /** 자동으로 다시 모으는 주기(분). */
    public static final int REFRESH_MINUTES = 30;
    /** '작업은 끝났는데 명세서가 없어요' — 최근 며칠 안에 작업완료된 지시서까지 볼지. */
    static final int UNBILLED_DAYS = 30;
    /** 주문이 뜸해짐 = 마지막 명세서가 이 날수 이상 지났고, 평소 간격의 2.5배도 넘음. */
    static final int QUIET_MIN_DAYS = 14;

    private static final Pattern NUM = Pattern.compile("-?\\d[\\d,]*(?:\\.\\d+)?");
    private static final Pattern P_YMD = Pattern.compile("(\\d{4})\\D+(\\d{1,2})\\D+(\\d{1,2})");

    private final JdbcTemplate jdbc;
    private final ObjectMapper json = new ObjectMapper();
    private final AtomicReference<Snapshot> cache = new AtomicReference<>();

    public SalesAnalyticsService(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    private record Snapshot(LocalDateTime at, List<Invoice> invoices, List<Todo> unbilled, List<Todo> pending) {
    }

    /** 고른 달의 화면 데이터. ym 이 없거나 이상하면 이번 달. */
    public MonthView month(String ym) {
        Snapshot s = cache.get();
        return view(s != null ? s : rebuild(), parseYm(ym), LocalDate.now());
    }

    /** 지금 바로 다시 모은 뒤 고른 달을 준다. */
    public MonthView refresh(String ym) {
        return view(rebuild(), parseYm(ym), LocalDate.now());
    }

    private synchronized Snapshot rebuild() {
        Snapshot built = new Snapshot(LocalDateTime.now().withNano(0), loadInvoices(), loadUnbilled(LocalDate.now()),
                loadPending());
        cache.set(built);
        return built;
    }

    @Scheduled(initialDelay = 60_000, fixedDelay = REFRESH_MINUTES * 60_000L)
    public void scheduledRebuild() {
        try {
            rebuild();
        } catch (Exception e) {
            log.warn("매출분석 다시 모으기 실패 — 이전 값을 계속 보여줌: {}", e.toString());
        }
    }

    /**
     * 완료 명세서. 날짜 = 이지폼 발행일(easyformSync.efKey) → 없으면 이지폼 입력 날짜.
     * 합친 명세서의 '딸린 주문'(sharedWith 포인터)은 대표 주문 1장만 센다.
     * orders.deleted_at 은 삭제가 아니라 [작업완료] 표시라서 거르면 안 된다(끝난 일 매출이 통째로 빠짐).
     */
    private List<Invoice> loadInvoices() {
        List<Invoice> out = new ArrayList<>();
        jdbc.query("SELECT e.order_id, o.order_number, e.grid_json, e.easyform_uploaded_at, cu.company_name "
                        + "FROM autoquote_estimate e JOIN orders o ON o.id = e.order_id "
                        + "LEFT JOIN client_users cu ON cu.id = o.client_id "
                        + "WHERE e.easyform_uploaded_at IS NOT NULL",
                rs -> {
                    long id = rs.getLong(1);
                    try {
                        Invoice v = invoice(id, rs.getString(2), rs.getString(3), rs.getTimestamp(4), rs.getString(5));
                        if (v != null) {
                            out.add(v);
                        }
                    } catch (Exception e) {
                        // 한 장이 깨졌다고 전체 매출이 멈추면 안 된다.
                        log.warn("매출분석 — 명세서 1장 건너뜀(orderId={}): {}", id, e.toString());
                    }
                });
        out.sort(Comparator.comparing(Invoice::date).thenComparing(Invoice::orderId));
        return out;
    }

    private Invoice invoice(long id, String no, String gridJson, Timestamp uploaded, String client) throws Exception {
        JsonNode doc = json.readTree(gridJson);
        if (doc == null || !doc.isObject() || doc.hasNonNull("sharedWith")) {
            return null;
        }
        String[] parts = doc.path("easyformSync").path("efKey").asText("").split("\\|");
        LocalDate d = parts.length >= 2 ? parseDate(parts[1]) : null;
        if (d == null) {
            d = uploaded.toLocalDateTime().toLocalDate();
        }
        List<Line> lines = new ArrayList<>();
        long sum = 0;
        for (JsonNode g : doc.path("grid")) {
            long amount = amount(g);
            if (amount == 0) {
                continue;
            }
            sum += amount;
            String code = g.path("품목코드").asText("").trim();
            String item = g.path("품목").asText("").trim();
            SalesItemClassifier.Kind k = SalesItemClassifier.classify(code, item);
            lines.add(new Line(k.group(), k.material(), k.form(), code, item, amount));
        }
        Double total = number(doc.path("total"));
        long revenue = total == null || total == 0 ? sum : Math.round(total);
        if (revenue == 0) {
            return null;
        }
        return new Invoice(id, no, d.toString(), clientName(client), revenue, lines);
    }

    /** 줄 금액 = 공급가액. 없으면 단가×수량(빈 수량·0 은 1 — 명세서 화면과 같은 규칙). 마이너스 수량은 그대로 뺀다. */
    private static long amount(JsonNode g) {
        Double supply = number(g.path("공급가액"));
        if (supply != null) {
            return Math.round(supply);
        }
        Double price = number(g.path("단가"));
        Double qty = number(g.path("수량"));
        return price == null ? 0 : Math.round(price * (qty == null || qty == 0 ? 1 : qty));
    }

    /** 최근 작업완료된 지시서 중 완료 명세서도, 연결 대기도 없는 것 — 청구 빠뜨린 일 찾기. */
    private List<Todo> loadUnbilled(LocalDate today) {
        Set<String> waiting = new HashSet<>();
        jdbc.query("SELECT order_numbers FROM easyform_pending_link", rs -> {
            for (String n : rs.getString(1).split(",")) {
                waiting.add(core(n));
            }
        });
        List<Todo> out = new ArrayList<>();
        jdbc.query("SELECT o.id, o.order_number, o.deleted_at, cu.company_name FROM orders o "
                        + "LEFT JOIN client_users cu ON cu.id = o.client_id "
                        + "LEFT JOIN autoquote_estimate e ON e.order_id = o.id AND e.easyform_uploaded_at IS NOT NULL "
                        + "WHERE o.deleted_at >= ? AND e.id IS NULL AND o.request_type = 'ORDER' "
                        + "AND o.order_number NOT LIKE '데모-%' ORDER BY o.deleted_at",
                rs -> {
                    if (!waiting.contains(core(rs.getString(2)))) {
                        out.add(new Todo(rs.getLong(1), rs.getString(2), clientName(rs.getString(4)),
                                rs.getTimestamp(3).toLocalDateTime().toLocalDate().toString()));
                    }
                }, Timestamp.valueOf(today.minusDays(UNBILLED_DAYS).atStartOfDay()));
        return out;
    }

    /** [아니오, 연결만 해놓기]로 두고 아직 [연결하기]를 안 누른 이지폼 명세서. */
    private List<Todo> loadPending() {
        List<Todo> out = new ArrayList<>();
        jdbc.query("SELECT order_numbers, ef_client, created_at FROM easyform_pending_link ORDER BY created_at",
                rs -> {
                    out.add(new Todo(null, rs.getString(1).replace(",", ", "), clientName(rs.getString(2)),
                            rs.getTimestamp(3).toLocalDateTime().toLocalDate().toString()));
                });
        return out;
    }

    private static MonthView view(Snapshot s, YearMonth asked, LocalDate today) {
        YearMonth now = YearMonth.from(today);
        YearMonth first = s.invoices().isEmpty() ? now : YearMonth.parse(s.invoices().get(0).date().substring(0, 7));
        if (first.isAfter(now)) {
            first = now;
        }
        YearMonth ym = asked == null || asked.isAfter(now) ? now : asked.isBefore(first) ? first : asked;
        String cur = ym.toString();
        String prev = ym.minusMonths(1).toString();
        List<Invoice> two = s.invoices().stream()
                .filter(v -> v.date().startsWith(cur) || v.date().startsWith(prev)).toList();
        return new MonthView(s.at().toString(), REFRESH_MINUTES, cur, today.toString(), first.toString(), two,
                clients(s.invoices(), today), s.unbilled(), s.pending());
    }

    /** 거래처별 평소 간격·마지막 명세서(전체 기간, 오늘까지). */
    private static List<ClientPace> clients(List<Invoice> all, LocalDate today) {
        Map<String, TreeSet<LocalDate>> days = new TreeMap<>();
        for (Invoice v : all) {
            LocalDate d = LocalDate.parse(v.date());
            if (!d.isAfter(today)) {
                days.computeIfAbsent(v.client(), k -> new TreeSet<>()).add(d);
            }
        }
        List<ClientPace> out = new ArrayList<>();
        days.forEach((name, set) -> {
            LocalDate[] ds = set.toArray(LocalDate[]::new);
            long[] gaps = new long[ds.length - 1];
            for (int i = 1; i < ds.length; i++) {
                gaps[i - 1] = ChronoUnit.DAYS.between(ds[i - 1], ds[i]);
            }
            Arrays.sort(gaps);
            // 명세서 날짜가 4일치는 있어야 '평소 간격'이라 부를 수 있다.
            Integer gap = gaps.length >= 3 ? (int) gaps[gaps.length / 2] : null;
            long since = ChronoUnit.DAYS.between(set.last(), today);
            boolean quiet = gap != null && since >= QUIET_MIN_DAYS && since > gap * 2.5;
            out.add(new ClientPace(name, gap, set.last().toString(), (int) since, quiet));
        });
        return out;
    }

    private static String clientName(String s) {
        return s == null || s.isBlank() ? "(거래처 없음)" : s.trim();
    }

    /** '주문-261214-02' → '261214-02'. */
    private static String core(String orderNumber) {
        return orderNumber == null ? "" : orderNumber.trim().replaceFirst("^(주문|견적)-", "");
    }

    private static YearMonth parseYm(String s) {
        try {
            return s == null ? null : YearMonth.parse(s);
        } catch (Exception e) {
            return null;
        }
    }

    /** '2026.11.24' / '2026-11-24' / '2026/11/24' → 날짜. 실패면 null. */
    private static LocalDate parseDate(String s) {
        Matcher m = P_YMD.matcher(s);
        try {
            return m.find() ? LocalDate.of(Integer.parseInt(m.group(1)), Integer.parseInt(m.group(2)),
                    Integer.parseInt(m.group(3))) : null;
        } catch (Exception e) {
            return null;
        }
    }

    private static Double number(JsonNode n) {
        if (n.isNumber()) {
            return n.asDouble();
        }
        Matcher m = NUM.matcher(n.asText(""));
        return m.find() ? Double.valueOf(m.group().replace(",", "")) : null;
    }

    // ---- 응답 DTO ----
    /** invoices = 고른 달 + 지난달(발행일 순). today 기준으로 화면이 '지난달 이맘때'를 자른다. */
    public record MonthView(String updatedAt, int refreshMinutes, String ym, String today, String firstYm,
                            List<Invoice> invoices, List<ClientPace> clients, List<Todo> unbilled,
                            List<Todo> pending) {
    }

    public record Invoice(Long orderId, String orderNumber, String date, String client, long revenue,
                          List<Line> lines) {
    }

    public record Line(String group, String material, String form, String code, String item, long amount) {
    }

    /** gapDays = 평소 명세서 간격(중간값, 기록이 적으면 null). */
    public record ClientPace(String name, Integer gapDays, String lastDate, int sinceDays, boolean quiet) {
    }

    /** since = 작업완료일 또는 연결해 둔 날. */
    public record Todo(Long orderId, String orderNumber, String client, String since) {
    }
}
