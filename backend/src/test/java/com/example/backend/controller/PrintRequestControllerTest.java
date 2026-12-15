package com.example.backend.controller;

import com.example.backend.entity.ClientUser;
import com.example.backend.entity.Order;
import com.example.backend.repository.ClientUserRepository;
import com.example.backend.repository.OrderRepository;
import com.example.backend.security.JwtUtil;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.ActiveProfiles;

import static org.assertj.core.api.Assertions.assertThat;

/** 지시서 인쇄 요청: 요청 → 워처 목록(완료 조회에 얹기) → 먼저 누른 PC 만 인쇄 → 요청자 상태 PRINTED. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("autoquote-it")
class PrintRequestControllerTest {

    @Autowired private TestRestTemplate rest;
    @Autowired private JwtUtil jwtUtil;
    @Autowired private OrderRepository orderRepository;
    @Autowired private ClientUserRepository clientUserRepository;
    private final ObjectMapper json = new ObjectMapper();

    private HttpHeaders json() {
        HttpHeaders h = new HttpHeaders();
        h.setContentType(MediaType.APPLICATION_JSON);
        return h;
    }

    private HttpHeaders admin() {
        HttpHeaders h = json();
        h.setBearerAuth(jwtUtil.generateAdminToken("print-tester"));
        return h;
    }

    private JsonNode call(String url, HttpMethod m, String body, HttpHeaders h, HttpStatus expect) throws Exception {
        ResponseEntity<String> r = rest.exchange(url, m, new HttpEntity<>(body, h), String.class);
        assertThat(r.getStatusCode()).isEqualTo(expect);
        return json.readTree(r.getBody());
    }

    private String order(boolean withPdf) {
        ClientUser c = clientUserRepository.save(ClientUser.builder().companyName("인쇄상사-" + System.nanoTime()).build());
        Order o = Order.builder().orderNumber("P-" + System.nanoTime()).client(c).title("인쇄 테스트").build();
        if (withPdf) o.setWorksheetPdfUrl("https://example.com/w.pdf");
        return orderRepository.save(o).getOrderNumber();
    }

    @Test
    void fullFlow_firstClaimWins_requesterSeesPrinted() throws Exception {
        String no = order(true);
        JsonNode req = call("/api/public/worksheets/" + no + "/print-request", HttpMethod.POST,
                "{\"requester\":\"김현우\",\"source\":\"FIELD\"}", json(), HttpStatus.OK);
        long id = req.get("id").asLong();
        assertThat(req.get("status").asText()).isEqualTo("PENDING");
        assertThat(req.get("alreadyPending").asBoolean()).isFalse();

        // 같은 지시서 다시 누르면 새로 안 만듦
        JsonNode again = call("/api/public/worksheets/" + no + "/print-request", HttpMethod.POST,
                "{}", json(), HttpStatus.OK);
        assertThat(again.get("id").asLong()).isEqualTo(id);
        assertThat(again.get("alreadyPending").asBoolean()).isTrue();

        // 워처: 완료 조회에 얹어 받기
        JsonNode poll = call("/api/admin/orders/worker-completion-events/recent?print=1", HttpMethod.GET,
                null, admin(), HttpStatus.OK);
        boolean found = false;
        for (JsonNode p : poll.get("print").get("pending")) {
            if (p.get("id").asLong() == id) {
                found = true;
                assertThat(p.get("requester").asText()).isEqualTo("김현우");
                assertThat(p.get("source").asText()).isEqualTo("FIELD");
            }
        }
        assertThat(found).isTrue();
        long lastId = poll.get("print").get("lastId").asLong();
        assertThat(lastId).isGreaterThanOrEqualTo(id);

        // 옛 워처(print 안 보냄)는 응답에 print 없음
        JsonNode old = call("/api/admin/orders/worker-completion-events/recent", HttpMethod.GET,
                null, admin(), HttpStatus.OK);
        assertThat(old.has("print")).isFalse();

        // PC1 먼저 → 성공, PC2 → 실패(PC1 이름 받음)
        JsonNode c1 = call("/api/admin/print-requests/" + id + "/claim", HttpMethod.POST,
                "{\"pc\":\"PC1\"}", admin(), HttpStatus.OK);
        assertThat(c1.get("claimed").asBoolean()).isTrue();
        assertThat(c1.get("pdfUrl").asText()).isEqualTo("https://example.com/w.pdf");
        JsonNode c2 = call("/api/admin/print-requests/" + id + "/claim", HttpMethod.POST,
                "{\"pc\":\"PC2\"}", admin(), HttpStatus.OK);
        assertThat(c2.get("claimed").asBoolean()).isFalse();
        assertThat(c2.get("printedBy").asText()).isEqualTo("PC1");

        // 요청한 화면: PRINTED + 누가
        JsonNode st = call("/api/public/print-requests/" + id, HttpMethod.GET, null, json(), HttpStatus.OK);
        assertThat(st.get("status").asText()).isEqualTo("PRINTED");
        assertThat(st.get("printedBy").asText()).isEqualTo("PC1");

        // 워처 다음 조회: 대기에서 빠지고, 처리 목록(기준점 이전 요청이라도 방금 인쇄)에 들어옴
        JsonNode poll2 = call("/api/admin/print-requests?handledAfter=" + lastId, HttpMethod.GET,
                null, admin(), HttpStatus.OK);
        for (JsonNode p : poll2.get("pending")) assertThat(p.get("id").asLong()).isNotEqualTo(id);
        boolean handled = false;
        for (JsonNode p : poll2.get("handled")) if (p.get("id").asLong() == id) handled = true;
        assertThat(handled).isTrue();

        // 인쇄 뒤 취소는 안 됨, 다시 요청하면 새 요청(= 한 장 더)
        JsonNode cancel = call("/api/public/print-requests/" + id + "/cancel", HttpMethod.POST, null, json(), HttpStatus.OK);
        assertThat(cancel.get("canceled").asBoolean()).isFalse();
        JsonNode next = call("/api/public/worksheets/" + no + "/print-request", HttpMethod.POST,
                "{}", json(), HttpStatus.OK);
        assertThat(next.get("id").asLong()).isNotEqualTo(id);
        assertThat(next.get("alreadyPending").asBoolean()).isFalse();
    }

    @Test
    void copies_defaultClampAndUpdateWhilePending() throws Exception {
        String no = order(true);
        JsonNode r = call("/api/public/worksheets/" + no + "/print-request", HttpMethod.POST, "{\"copies\":3}", json(), HttpStatus.OK);
        assertThat(r.get("copies").asInt()).isEqualTo(3);
        long id = r.get("id").asLong();
        JsonNode again = call("/api/public/worksheets/" + no + "/print-request", HttpMethod.POST, "{\"copies\":99}", json(), HttpStatus.OK);
        assertThat(again.get("id").asLong()).isEqualTo(id);
        assertThat(again.get("copies").asInt()).isEqualTo(10);
        JsonNode list = call("/api/admin/print-requests", HttpMethod.GET, null, admin(), HttpStatus.OK);
        boolean seen = false;
        for (JsonNode p : list.get("pending")) if (p.get("id").asLong() == id) { seen = true; assertThat(p.get("copies").asInt()).isEqualTo(10); }
        assertThat(seen).isTrue();
        JsonNode c = call("/api/admin/print-requests/" + id + "/claim", HttpMethod.POST, "{\"pc\":\"PC1\"}", admin(), HttpStatus.OK);
        assertThat(c.get("copies").asInt()).isEqualTo(10);
        String no2 = order(true);
        assertThat(call("/api/public/worksheets/" + no2 + "/print-request", HttpMethod.POST, "{}", json(), HttpStatus.OK)
                .get("copies").asInt()).isEqualTo(1);
    }

    @Test
    void dismiss_printedElsewhere() throws Exception {
        String no = order(true);
        long id = call("/api/public/worksheets/" + no + "/print-request", HttpMethod.POST, "{}", json(), HttpStatus.OK).get("id").asLong();
        JsonNode d = call("/api/admin/print-requests/" + id + "/dismiss", HttpMethod.POST, "{\"pc\":\"PC9\"}", admin(), HttpStatus.OK);
        assertThat(d.get("dismissed").asBoolean()).isTrue();
        JsonNode st = call("/api/public/print-requests/" + id, HttpMethod.GET, null, json(), HttpStatus.OK);
        assertThat(st.get("status").asText()).isEqualTo("DISMISSED");
        assertThat(st.get("printedBy").asText()).isEqualTo("PC9");
        JsonNode claim = call("/api/admin/print-requests/" + id + "/claim", HttpMethod.POST, "{\"pc\":\"PC1\"}", admin(), HttpStatus.OK);
        assertThat(claim.get("claimed").asBoolean()).isFalse();
        JsonNode list = call("/api/admin/print-requests", HttpMethod.GET, null, admin(), HttpStatus.OK);
        for (JsonNode p : list.get("pending")) assertThat(p.get("id").asLong()).isNotEqualTo(id);
    }

    @Test
    void cancelAndRelease() throws Exception {
        String no = order(true);
        long id = call("/api/public/worksheets/" + no + "/print-request", HttpMethod.POST, "{}", json(), HttpStatus.OK)
                .get("id").asLong();
        JsonNode c = call("/api/public/print-requests/" + id + "/cancel", HttpMethod.POST, null, json(), HttpStatus.OK);
        assertThat(c.get("canceled").asBoolean()).isTrue();
        JsonNode claim = call("/api/admin/print-requests/" + id + "/claim", HttpMethod.POST, "{\"pc\":\"PC1\"}", admin(), HttpStatus.OK);
        assertThat(claim.get("claimed").asBoolean()).isFalse();
        assertThat(claim.get("status").asText()).isEqualTo("CANCELED");

        long id2 = call("/api/public/worksheets/" + no + "/print-request", HttpMethod.POST, "{}", json(), HttpStatus.OK)
                .get("id").asLong();
        call("/api/admin/print-requests/" + id2 + "/claim", HttpMethod.POST, "{\"pc\":\"PC1\"}", admin(), HttpStatus.OK);
        JsonNode rel = call("/api/admin/print-requests/" + id2 + "/release", HttpMethod.POST, null, admin(), HttpStatus.OK);
        assertThat(rel.get("released").asBoolean()).isTrue();
        JsonNode st = call("/api/public/print-requests/" + id2, HttpMethod.GET, null, json(), HttpStatus.OK);
        assertThat(st.get("status").asText()).isEqualTo("PENDING");
    }

    @Autowired private com.example.backend.repository.PushSubscriptionRepository pushRepo;

    @Test
    void printPushMode_registersButNeverDowngradesAllMine() throws Exception {
        String ep = "https://fcm.googleapis.com/fcm/send/print-" + System.nanoTime();
        String sub = "{\"endpoint\":\"" + ep + "\",\"keys\":{\"p256dh\":\"k\",\"auth\":\"a\"},";
        call("/api/public/push-subscriptions", HttpMethod.POST, sub + "\"mode\":\"PRINT\"}", json(), HttpStatus.OK);
        assertThat(pushRepo.findByEndpoint(ep).orElseThrow().getMode().name()).isEqualTo("PRINT");
        // 변경 알림 켜면 ALL 로, 그 뒤 인쇄 요청의 PRINT 등록이 와도 ALL 유지
        call("/api/public/push-subscriptions", HttpMethod.POST, sub + "\"mode\":\"ALL\"}", json(), HttpStatus.OK);
        call("/api/public/push-subscriptions", HttpMethod.POST, sub + "\"mode\":\"PRINT\"}", json(), HttpStatus.OK);
        assertThat(pushRepo.findByEndpoint(ep).orElseThrow().getMode().name()).isEqualTo("ALL");
        // 요청에 pushEndpoint 실어 보내고 인쇄 처리까지 문제없이(푸시 키 없으면 발송은 건너뜀)
        String no = order(true);
        long id = call("/api/public/worksheets/" + no + "/print-request", HttpMethod.POST,
                "{\"pushEndpoint\":\"" + ep + "\"}", json(), HttpStatus.OK).get("id").asLong();
        JsonNode c = call("/api/admin/print-requests/" + id + "/claim", HttpMethod.POST, "{\"pc\":\"PC1\"}", admin(), HttpStatus.OK);
        assertThat(c.get("claimed").asBoolean()).isTrue();
    }

    @Test
    void rejectsWithoutPdf_andAdminNeedsAuth() throws Exception {
        String no = order(false);
        call("/api/public/worksheets/" + no + "/print-request", HttpMethod.POST, "{}", json(), HttpStatus.BAD_REQUEST);
        call("/api/public/worksheets/없는번호/print-request", HttpMethod.POST, "{}", json(), HttpStatus.NOT_FOUND);
        ResponseEntity<String> r = rest.exchange("/api/admin/print-requests", HttpMethod.GET,
                new HttpEntity<>(json()), String.class);
        assertThat(r.getStatusCode().value()).isIn(401, 403);
    }
}
