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
import java.util.HashMap;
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
 * 매출 = 줄 금액의 합(VAT 제외, 단가×수량). 줄 금액이 없으면 저장된 합계. 취소·차감(마이너스)은 그대로 뺀다.
 */
@Slf4j
@Service
public class SalesAnalyticsService {

    /** 자동으로 다시 모으는 주기(분). */
    public static final int REFRESH_MINUTES = 30;
    /** 주문이 뜸해짐 = 마지막 지시서가 이 날수 이상 지났고, 평소 간격의 2.5배도 넘음. */
    static final int QUIET_MIN_DAYS = 14;
    /** 이보다 오래 끊긴 곳은 이미 떠난 곳으로 보고 '연락해 볼 거래처'에 안 띄운다. */
    static final int QUIET_MAX_DAYS = 90;

    private static final Pattern NUM = Pattern.compile("-?\\d[\\d,]*(?:\\.\\d+)?");
    /** 시험용 거래처(테스트회사1·테스트A회사…) — 매출·주문 간격에서 뺀다. 화면 workers.js isTestClient 와 같은 규칙. */
    private static final Pattern TEST_CLIENT = Pattern.compile("테스트[A-Z]?회사\\d*");
    private static final Pattern P_YMD = Pattern.compile("(\\d{4})\\D+(\\d{1,2})\\D+(\\d{1,2})");

    private final JdbcTemplate jdbc;
    private final ObjectMapper json = new ObjectMapper();
    private final AtomicReference<Snapshot> cache = new AtomicReference<>();

    public SalesAnalyticsService(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    private record Snapshot(LocalDateTime at, List<Invoice> invoices, Map<String, TreeSet<LocalDate>> orderDays,
                            List<Todo> pending) {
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

    /** 고른 해의 화면 데이터(그 해 + 지난해 명세서). year 가 없거나 기록 밖이면 가까운 해로. */
    public YearView year(Integer year) {
        Snapshot s = cache.get();
        return yearView(s != null ? s : rebuild(), year, LocalDate.now());
    }

    /** 지금 바로 다시 모은 뒤 고른 해를 준다. */
    public YearView refreshYear(Integer year) {
        return yearView(rebuild(), year, LocalDate.now());
    }

    private synchronized Snapshot rebuild() {
        Snapshot built = new Snapshot(LocalDateTime.now().withNano(0), loadInvoices(), loadOrderDays(),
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
        Map<String, List<Long>> same = new HashMap<>(); // 이지폼 지문+줄 내용 → 주문들
        jdbc.query("SELECT e.order_id, o.order_number, e.grid_json, e.easyform_uploaded_at, cu.company_name "
                        + "FROM autoquote_estimate e JOIN orders o ON o.id = e.order_id "
                        + "LEFT JOIN client_users cu ON cu.id = o.client_id "
                        + "WHERE e.easyform_uploaded_at IS NOT NULL AND o.order_number NOT LIKE '데모-%'",
                rs -> {
                    long id = rs.getLong(1);
                    if (isTest(rs.getString(5))) {
                        return;
                    }
                    try {
                        Invoice v = invoice(id, rs.getString(2), rs.getString(3), rs.getTimestamp(4), rs.getString(5), same);
                        if (v != null) {
                            out.add(v);
                        }
                    } catch (Exception e) {
                        // 한 장이 깨졌다고 전체 매출이 멈추면 안 된다.
                        log.warn("매출분석 — 명세서 1장 건너뜀(orderId={}): {}", id, e.toString());
                    }
                });
        Set<Long> twins = new HashSet<>();
        same.values().stream().filter(ids -> ids.size() > 1).forEach(twins::addAll);
        out.replaceAll(v -> twins.contains(v.orderId()) ? v.asTwin() : v);
        out.sort(Comparator.comparing(Invoice::date).thenComparing(Invoice::orderId));
        return out;
    }

    private Invoice invoice(long id, String no, String gridJson, Timestamp uploaded, String client,
                            Map<String, List<Long>> same)
            throws Exception {
        JsonNode doc = json.readTree(gridJson);
        if (doc == null || !doc.isObject() || doc.hasNonNull("sharedWith")) {
            return null;
        }
        String efKey = doc.path("easyformSync").path("efKey").asText("");
        String[] parts = efKey.split("\\|");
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
        // 저장된 total 은 옛 화면이 마이너스 줄을 더해 놓은 것이 있어(2026-12-29) 줄 합계를 먼저 쓴다.
        Double total = number(doc.path("total"));
        long revenue = lines.isEmpty() && total != null ? Math.round(total) : sum;
        if (revenue == 0) {
            return null;
        }
        if (parts.length == 3 && !lines.isEmpty()) {
            same.computeIfAbsent(efKey + lines, k -> new ArrayList<>()).add(id);
        }
        return new Invoice(id, no, d.toString(), clientName(client), revenue, site(doc.path("grid")),
                parts.length == 3 ? otherTotal(revenue, parts[2]) : null, false, lines);
    }

    /** 이지폼 합계가 홈페이지 금액과 다르면 그 합계, 맞으면 null. 이지폼 합계는 부가세를 넣은 것도 뺀 것도 있다. */
    private static Long otherTotal(long revenue, String efTotal) {
        try {
            long ef = Long.parseLong(efTotal);
            long slack = 10; // 줄마다 원 단위로 버리고 올린 차이
            boolean ok = Math.abs(ef - revenue) <= slack || Math.abs(ef - Math.round(revenue * 1.1)) <= slack;
            return ok ? null : ef;
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static boolean isTest(String client) {
        return client != null && TEST_CLIENT.matcher(client.replaceAll("\\s+", "")).matches();
    }

    /**
     * 줄 금액 = 단가×수량(빈 수량·0 은 1 — 명세서 화면과 같은 규칙), 단가가 없으면 공급가액. 마이너스는 그대로 뺀다.
     * 저장된 공급가액은 옛 화면이 마이너스·소수점을 버리고 적은 것이 있어 뒤로 미룬다.
     */
    private static long amount(JsonNode g) {
        Double price = number(g.path("단가"));
        if (price == null) {
            Double supply = number(g.path("공급가액"));
            return supply == null ? 0 : Math.round(supply);
        }
        Double qty = number(g.path("수량"));
        return Math.round(price * (qty == null || qty == 0 ? 1 : qty));
    }

    /** 현장명 — 명세서 맨 첫 줄에 적는 관례(사용자 2026-12-29). 빈 줄은 건너뛴다. */
    private static String site(JsonNode grid) {
        for (JsonNode g : grid) {
            for (String k : List.of("품목", "품목코드", "규격")) {
                String t = g.path(k).asText("").trim();
                if (!t.isEmpty()) {
                    return t;
                }
            }
        }
        return "";
    }

    /** [아니오, 연결만 해놓기]로 두고 아직 [연결하기]를 안 누른 이지폼 명세서. */
    private List<Todo> loadPending() {
        List<Todo> out = new ArrayList<>();
        jdbc.query("SELECT order_numbers, ef_client, created_at FROM easyform_pending_link ORDER BY created_at",
                rs -> {
                    out.add(new Todo(rs.getString(1).replace(",", ", "), clientName(rs.getString(2)),
                            rs.getTimestamp(3).toLocalDateTime().toLocalDate().toString()));
                });
        return out;
    }

    private static MonthView view(Snapshot s, YearMonth asked, LocalDate today) {
        YearMonth now = YearMonth.from(today);
        YearMonth first = firstMonth(s, now);
        YearMonth ym = asked == null || asked.isAfter(now) ? now : asked.isBefore(first) ? first : asked;
        String cur = ym.toString();
        String prev = ym.minusMonths(1).toString();
        List<Invoice> two = s.invoices().stream()
                .filter(v -> v.date().startsWith(cur) || v.date().startsWith(prev)).toList();
        return new MonthView(s.at().toString(), REFRESH_MINUTES, cur, today.toString(), first.toString(),
                months(s.invoices(), first, today), years(s.invoices(), today), two,
                clients(s.orderDays(), today), s.pending());
    }

    private static YearView yearView(Snapshot s, Integer asked, LocalDate today) {
        YearMonth first = firstMonth(s, YearMonth.from(today));
        int year = asked == null ? today.getYear() : Math.max(first.getYear(), Math.min(today.getYear(), asked));
        String cur = year + "-";
        String prev = (year - 1) + "-";
        List<Invoice> two = s.invoices().stream()
                .filter(v -> v.date().startsWith(cur) || v.date().startsWith(prev)).toList();
        return new YearView(s.at().toString(), REFRESH_MINUTES, year, today.toString(), first.toString(), two,
                clients(s.orderDays(), today));
    }

    /** 기록이 시작된 달. 명세서가 없거나 전부 앞날짜면 이번 달. */
    private static YearMonth firstMonth(Snapshot s, YearMonth now) {
        YearMonth first = s.invoices().isEmpty() ? now : YearMonth.parse(s.invoices().get(0).date().substring(0, 7));
        return first.isAfter(now) ? now : first;
    }

    /** 최근 12달 월별 매출(오래된 달부터, 없는 달은 0). 발행일이 오늘 뒤인 것은 아직 안 센다. */
    private static List<MonthTotal> months(List<Invoice> all, YearMonth first, LocalDate today) {
        YearMonth now = YearMonth.from(today);
        YearMonth from = first.isBefore(now.minusMonths(11)) ? now.minusMonths(11) : first;
        Map<String, long[]> sums = new TreeMap<>();
        for (YearMonth m = from; !m.isAfter(now); m = m.plusMonths(1)) {
            sums.put(m.toString(), new long[2]);
        }
        for (Invoice v : all) {
            long[] t = sums.get(v.date().substring(0, 7));
            if (t != null && v.date().compareTo(today.toString()) <= 0) {
                t[0] += v.revenue();
                t[1]++;
            }
        }
        return sums.entrySet().stream().map(e -> new MonthTotal(e.getKey(), e.getValue()[0], (int) e.getValue()[1]))
                .toList();
    }

    /** 년도별 총 매출(최근 해부터). 발행일이 오늘 뒤인 것은 아직 안 센다. */
    private static List<YearTotal> years(List<Invoice> all, LocalDate today) {
        Map<Integer, Long> sums = new TreeMap<>(Comparator.reverseOrder());
        for (Invoice v : all) {
            if (v.date().compareTo(today.toString()) <= 0) {
                sums.merge(Integer.valueOf(v.date().substring(0, 4)), v.revenue(), Long::sum);
            }
        }
        return sums.entrySet().stream().map(e -> new YearTotal(e.getKey(), e.getValue())).toList();
    }

    /** 거래처별 지시서가 들어온 날들. 명세서는 늦게 끊는 일이 있어 '주문이 뜸한지'는 지시서로 본다. */
    private Map<String, TreeSet<LocalDate>> loadOrderDays() {
        Map<String, TreeSet<LocalDate>> days = new TreeMap<>();
        jdbc.query("SELECT cu.company_name, o.created_at FROM orders o JOIN client_users cu ON cu.id = o.client_id "
                        + "WHERE o.request_type = 'ORDER' AND o.created_at IS NOT NULL AND o.order_number NOT LIKE '데모-%'",
                rs -> {
                    if (isTest(rs.getString(1))) {
                        return;
                    }
                    days.computeIfAbsent(clientName(rs.getString(1)), k -> new TreeSet<>())
                            .add(rs.getTimestamp(2).toLocalDateTime().toLocalDate());
                });
        return days;
    }

    /** 거래처별 평소 주문 간격·마지막 주문(전체 기간). */
    private static List<ClientPace> clients(Map<String, TreeSet<LocalDate>> days, LocalDate today) {
        List<ClientPace> out = new ArrayList<>();
        days.forEach((name, set) -> {
            LocalDate[] ds = set.toArray(LocalDate[]::new);
            long[] gaps = new long[ds.length - 1];
            for (int i = 1; i < ds.length; i++) {
                gaps[i - 1] = ChronoUnit.DAYS.between(ds[i - 1], ds[i]);
            }
            Arrays.sort(gaps);
            // 주문한 날이 4일은 있어야 '평소 간격'이라 부를 수 있다.
            Integer gap = gaps.length >= 3 ? (int) gaps[gaps.length / 2] : null;
            long since = ChronoUnit.DAYS.between(set.last(), today);
            boolean quiet = gap != null && since >= QUIET_MIN_DAYS && since <= QUIET_MAX_DAYS && since > gap * 2.5;
            out.add(new ClientPace(name, gap, set.last().toString(), (int) since, quiet));
        });
        return out;
    }

    private static String clientName(String s) {
        return s == null || s.isBlank() ? "(거래처 없음)" : s.trim();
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
                            List<MonthTotal> months, List<YearTotal> years, List<Invoice> invoices, List<ClientPace> clients, List<Todo> pending) {
    }

    /** invoices = 고른 해 + 지난해(발행일 순). */
    public record YearView(String updatedAt, int refreshMinutes, int year, String today, String firstYm,
                           List<Invoice> invoices, List<ClientPace> clients) {
    }

    public record MonthTotal(String ym, long revenue, int count) {
    }

    public record YearTotal(int year, long revenue) {
    }

    /** easyformTotal = 이지폼 합계가 다를 때만. twin = 다른 지시서에도 똑같은 이지폼 명세서가 있음(두 번 셀 수 있음). */
    public record Invoice(Long orderId, String orderNumber, String date, String client, long revenue, String site,
                          Long easyformTotal, boolean twin, List<Line> lines) {
        Invoice asTwin() {
            return new Invoice(orderId, orderNumber, date, client, revenue, site, easyformTotal, true, lines);
        }
    }

    public record Line(String group, String material, String form, String code, String item, long amount) {
    }

    /** gapDays = 평소 주문 간격(중간값, 기록이 적으면 null). */
    public record ClientPace(String name, Integer gapDays, String lastDate, int sinceDays, boolean quiet) {
    }

    /** since = 연결해 둔 날. */
    public record Todo(String orderNumber, String client, String since) {
    }
}
