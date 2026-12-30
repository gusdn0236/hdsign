package com.example.backend.autoquote;

import com.example.backend.autoquote.analytics.SalesAnalyticsService;
import com.example.backend.autoquote.analytics.SalesAnalyticsService.Invoice;
import com.example.backend.autoquote.analytics.SalesAnalyticsService.MonthView;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

import java.sql.Timestamp;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;

/** 매출분석 — 완료 명세서만, 딸린주문 제외, 작업완료 포함, 마이너스는 빼기, 챙길 일. */
class SalesAnalyticsServiceTest {

    private JdbcTemplate j;
    private final LocalDate today = LocalDate.now();

    @BeforeEach
    void db() {
        j = new JdbcTemplate(new DriverManagerDataSource("jdbc:h2:mem:sa" + System.nanoTime() + ";DB_CLOSE_DELAY=-1", "sa", ""));
        j.execute("CREATE TABLE client_users (id BIGINT PRIMARY KEY, company_name VARCHAR(100))");
        j.execute("CREATE TABLE orders (id BIGINT PRIMARY KEY, order_number VARCHAR(40), client_id BIGINT, deleted_at TIMESTAMP, request_type VARCHAR(20) DEFAULT 'ORDER', created_at TIMESTAMP)");
        j.execute("CREATE TABLE autoquote_estimate (id BIGINT AUTO_INCREMENT PRIMARY KEY, order_id BIGINT, grid_json CLOB, easyform_uploaded_at TIMESTAMP)");
        j.execute("CREATE TABLE easyform_pending_link (id BIGINT PRIMARY KEY, order_numbers VARCHAR(500), ef_client VARCHAR(200), created_at TIMESTAMP)");
        j.update("INSERT INTO client_users VALUES (1,'오디'),(2,'나라광고'),(3,'옛거래처')");
    }

    private void order(long id, int client, LocalDate done) {
        j.update("INSERT INTO orders(id,order_number,client_id,deleted_at) VALUES (?,?,?,?)", id, "주문-" + id, client,
                done == null ? null : Timestamp.valueOf(done.atStartOfDay()));
    }

    private void ordered(long id, int client, int daysAgo) {
        order(id, client, null);
        j.update("UPDATE orders SET created_at=? WHERE id=?", Timestamp.valueOf(today.minusDays(daysAgo).atStartOfDay()), id);
    }

    private void estimate(long orderId, String json, boolean complete) {
        j.update("INSERT INTO autoquote_estimate(order_id,grid_json,easyform_uploaded_at) VALUES (?,?,?)", orderId, json,
                complete ? new Timestamp(System.currentTimeMillis()) : null);
    }

    private static String doc(String total, LocalDate d, String... rows) {
        return "{\"grid\":[" + String.join(",", rows) + "]" + (total == null ? "" : ",\"total\":" + total)
                + (d == null ? "" : ",\"easyformSync\":{\"efKey\":\"1|" + d.toString().replace('-', '.') + "|1\"}") + "}";
    }

    private static String row(String code, String item, String qty, String price) {
        return "{\"품목코드\":\"" + code + "\",\"품목\":\"" + item + "\",\"수량\":\"" + qty + "\",\"단가\":\"" + price + "\"}";
    }

    private MonthView view(String ym) {
        return new SalesAnalyticsService(j).month(ym);
    }

    @Test
    void countsCompletedStatementsIncludingFinishedOrders() {
        for (long id = 10; id <= 14; id++) {
            order(id, id % 2 == 0 ? 1 : 2, id == 14 ? today : null);
        }
        String line = row("갈바에폭시", "간판", "2", "50,000");
        estimate(10, doc("100000", today, line), true);
        estimate(11, doc(null, null, row("200", "스텐 후렘", "3", "20000")), true); // 합계·발행일 없음
        estimate(12, doc("100000", today, line), false); // 임시저장
        estimate(13, "{\"sharedWith\":10}", true); // 딸린 주문
        estimate(14, doc("100000", today, line), true); // 작업완료로 넘어간 주문
        MonthView v = view(null);
        assertEquals(List.of(10L, 11L, 14L), v.invoices().stream().map(Invoice::orderId).toList());
        assertEquals(260000, v.invoices().stream().mapToLong(Invoice::revenue).sum());
        assertEquals("에폭시", v.invoices().get(0).lines().get(0).form());
        assertEquals("오디", v.invoices().get(0).client());
    }

    @Test
    void minusLinesAndCancelledStatementsAreSubtracted() {
        order(1, 1, null);
        order(2, 1, null);
        estimate(1, doc("-70000", today, row("", "세금계산서", "-1", "100,000"), row("아크릴5t", "A", "", "30,000")), true);
        estimate(2, "깨진 글자", true); // 한 장이 깨져도 나머지는 나온다
        Invoice v = view(null).invoices().get(0);
        assertEquals(-70000, v.revenue());
        assertEquals(-100000, v.lines().get(0).amount());
        assertEquals(30000, v.lines().get(1).amount());
    }

    @Test
    void minusSurvivesWrongSavedAmounts() {
        order(1, 1, null);
        // 옛 화면이 할인 줄을 +로 저장한 것 — 단가·수량 글자로 다시 계산한다
        estimate(1, doc("150000", today, row("아크릴", "A", "1", "100,000"),
                "{\"품목\":\"할인\",\"수량\":\"-1\",\"단가\":\"50,000\",\"공급가액\":\"50000\"}",
                row("시트", "B", "1.5", "1,000")), true);
        assertEquals(51500, view(null).invoices().get(0).revenue());
    }

    @Test
    void leavesOutTestClientsAndDemoOrders() {
        j.update("INSERT INTO client_users VALUES (8,'테스트 회사1')");
        order(1, 8, null);
        order(2, 1, null);
        order(3, 1, null);
        j.update("UPDATE orders SET order_number='데모-1' WHERE id=2");
        for (long id = 1; id <= 3; id++) {
            estimate(id, doc("1000", today, row("아크릴", "A", "1", "1000")), true);
        }
        assertEquals(List.of(3L), view(null).invoices().stream().map(Invoice::orderId).toList());
    }

    @Test
    void flagsDifferentEasyformTotalAndTwins() {
        String[] totals = {"100000", "110000", "150000", "70000", "70000"};
        for (int k = 0; k < totals.length; k++) {
            order(k + 1, 1, null);
            String price = k < 3 ? "100000" : "70000";
            estimate(k + 1, "{\"grid\":[" + row("아크릴", "A", "1", price) + "],\"easyformSync\":{\"efKey\":\"1|"
                    + today.toString().replace('-', '.') + "|" + totals[k] + "\"}}", true);
        }
        List<Invoice> v = view(null).invoices();
        assertEquals(java.util.Arrays.asList(null, null, 150000L, null, null), v.stream().map(Invoice::easyformTotal).toList());
        assertEquals(List.of(false, false, false, true, true), v.stream().map(Invoice::twin).toList());
        assertEquals(440000, v.stream().mapToLong(Invoice::revenue).sum()); // 알려만 주고 빼지는 않는다
    }

    @Test
    void sendsOnlyChosenAndPreviousMonth() {
        YearMonth now = YearMonth.from(today);
        for (int k = 0; k < 3; k++) {
            order(k + 1, 1, null);
            estimate(k + 1, doc("1000", now.minusMonths(k).atDay(1), row("아크릴", "A", "1", "1000")), true);
        }
        assertEquals(2, view(null).invoices().size());
        order(9, 1, null);
        estimate(9, doc("5000", today.plusDays(1), row("아크릴", "A", "1", "5000")), true); // 아직 안 온 발행일
        assertEquals(List.of(1000L, 1000L, 1000L), view(null).months().stream().map(t -> t.revenue()).toList());
        MonthView old = view(now.minusMonths(2).toString());
        assertEquals(1, old.invoices().size());
        assertEquals(now.minusMonths(2).toString(), old.firstYm());
        assertEquals(now.toString(), view("2999-01").ym());
        assertEquals(now.toString(), view("엉터리").ym());
    }

    @Test
    void siteNameIsTheFirstWrittenLine() {
        order(1, 1, null);
        order(2, 1, null);
        estimate(1, doc("1000", today, row("", "", "", ""), row("", "강남 카페", "", ""), row("아크릴", "A", "1", "1000")), true);
        estimate(2, doc("1000", today, row("아크릴", "B", "1", "1000")), true); // 현장명을 안 적은 명세서
        List<Invoice> v = view(null).invoices();
        assertEquals(List.of("강남 카페", "B"), v.stream().map(Invoice::site).toList());
        assertEquals(1, v.get(0).lines().size()); // 현장명 줄은 품목이 아니다
    }

    @Test
    void totalsByYearNewestFirst() {
        order(1, 1, null);
        order(2, 1, null);
        order(3, 1, null);
        order(4, 1, null);
        estimate(1, doc("1000", today, row("아크릴", "A", "1", "1000")), true);
        estimate(2, doc("2000", today.minusYears(1), row("아크릴", "A", "1", "2000")), true);
        estimate(3, doc("-500", today.minusYears(1), row("", "할인", "-1", "500")), true);
        estimate(4, doc("9000", today.plusDays(1), row("아크릴", "A", "1", "9000")), true); // 아직 안 온 발행일
        assertEquals(List.of(new SalesAnalyticsService.YearTotal(today.getYear(), 1000),
                new SalesAnalyticsService.YearTotal(today.getYear() - 1, 1500)), view(null).years());
    }

    @Test
    void yearSendsChosenAndPreviousYear() {
        for (int k = 0; k < 3; k++) {
            order(k + 1, 1, null);
            estimate(k + 1, doc("1000", today.minusYears(k), row("아크릴", "A", "1", "1000")), true);
        }
        SalesAnalyticsService svc = new SalesAnalyticsService(j);
        assertEquals(List.of(2L, 1L), svc.year(null).invoices().stream().map(Invoice::orderId).toList());
        assertEquals(today.getYear(), svc.year(2999).year());
        var old = svc.year(1990); // 기록이 시작된 해보다 앞은 첫 해로
        assertEquals(today.getYear() - 2, old.year());
        assertEquals(List.of(3L), old.invoices().stream().map(Invoice::orderId).toList());
        assertEquals(YearMonth.from(today.minusYears(2)).toString(), old.firstYm());
    }

    @Test
    void findsPendingAndQuietClients() {
        j.update("INSERT INTO easyform_pending_link VALUES (1,'3','오디',CURRENT_TIMESTAMP)");
        int[] ago = {40, 37, 34, 31};
        for (int k = 0; k < 4; k++) {
            ordered(20 + k, 2, ago[k]); // 3일마다 오다가 31일째 없음
            ordered(30 + k, 1, ago[k]);
            ordered(40 + k, 3, ago[k] + 100); // 이미 떠난 곳
        }
        estimate(20, doc("1000", today, row("아크릴", "A", "1", "1000")), true); // 늦게 끊은 명세서는 주문이 아니다
        ordered(50, 1, 2); // 명세서는 없어도 지시서는 왔다 → 뜸한 게 아님
        MonthView v = view(null);
        assertEquals(1, v.pending().size());
        assertEquals(List.of("나라광고"),
                v.clients().stream().filter(c -> c.quiet()).map(c -> c.name()).toList());
        var quiet = v.clients().stream().filter(c -> c.quiet()).findFirst().orElseThrow();
        assertEquals(3, quiet.gapDays());
        assertEquals(31, quiet.sinceDays());
    }
}
