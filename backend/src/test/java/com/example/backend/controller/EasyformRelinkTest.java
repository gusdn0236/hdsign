package com.example.backend.controller;

import com.example.backend.entity.ClientUser;
import com.example.backend.entity.EasyformPendingLink;
import com.example.backend.entity.Order;
import com.example.backend.repository.AutoQuoteEstimateRepository;
import com.example.backend.repository.ClientUserRepository;
import com.example.backend.repository.EasyformPendingLinkRepository;
import com.example.backend.repository.OrderRepository;
import com.example.backend.security.JwtUtil;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.http.*;
import org.springframework.test.context.ActiveProfiles;

import java.util.List;
import java.util.Map;
import java.util.stream.StreamSupport;

import static org.assertj.core.api.Assertions.assertThat;

/** 이지폼에서 다시 저장 = 고른 지시서 그대로 — 뺀 지시서는 홈페이지 연동도 풀리고, 다른 명세서는 안 다친다. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("autoquote-it")
class EasyformRelinkTest {
    @Autowired TestRestTemplate rest;
    @Autowired JwtUtil jwt;
    @Autowired OrderRepository orders;
    @Autowired ClientUserRepository clients;
    @Autowired AutoQuoteEstimateRepository estimates;
    @Autowired EasyformPendingLinkRepository pendings;
    private final ObjectMapper json = new ObjectMapper();
    private static int seq = 0;
    private String day;
    private String a, b, c;

    @BeforeEach
    void setUp() {
        ClientUser cl = clients.save(ClientUser.builder().companyName("해제상사" + System.nanoTime()).build());
        day = String.format("2026.%02d.01", 1 + seq);
        seq++;
        a = order(cl, 1);
        b = order(cl, 2);
        c = order(cl, 3);
    }

    private String order(ClientUser cl, int n) {
        String no = String.format("77%02d01-%02d", seq, n);
        orders.save(Order.builder().orderNumber("주문-" + no).client(cl).title("간판").build());
        return no;
    }

    private JsonNode post(String url, Object body) throws Exception {
        HttpHeaders h = new HttpHeaders();
        h.setContentType(MediaType.APPLICATION_JSON);
        h.setBearerAuth(jwt.generateAdminToken("t"));
        ResponseEntity<String> r = rest.postForEntity("/api/admin/orders/estimate/" + url,
                new HttpEntity<>(json.writeValueAsString(body), h), String.class);
        assertThat(r.getStatusCode()).as(r.getBody()).isEqualTo(HttpStatus.OK);
        return json.readTree(r.getBody());
    }

    private JsonNode sync(List<String> nos, List<String> unlink, String date, String total, String remark) throws Exception {
        return post("easyform-sync", Map.of("orderNumbers", nos, "unlink", unlink, "exact", true, "source", "auto",
                "efDate", date, "efTotal", total, "efBiz", "corp", "efClient", "해제상사", "total", 1000, "grid", grid(remark)));
    }

    private static List<Map<String, String>> grid(String remark) {
        return List.of(Map.of("품목", "간판", "규격", "H:1", "수량", "1", "단가", "1000", "비고", remark));
    }

    private JsonNode saved(String no) throws Exception {
        var e = estimates.findByOrderId(orders.findByOrderNumber("주문-" + no).orElseThrow().getId());
        return e.isEmpty() ? null : json.readTree(e.get().getGridJson());
    }

    private List<Long> linked(String no) throws Exception {
        return StreamSupport.stream(saved(no).path("linkedOrders").spliterator(), false).map(x -> x.path("id").asLong()).toList();
    }

    private Long id(String no) {
        return orders.findByOrderNumber("주문-" + no).orElseThrow().getId();
    }

    private JsonNode previous(List<String> nos, String total) throws Exception {
        return post("easyform-previous", Map.of("nos", nos, "efDate", day, "efTotal", total, "efBiz", "corp",
                "efClient", "해제상사", "grid", grid("")));
    }

    @Test
    void 다른_지시서로_바꾸면_옛_지시서는_풀린다() throws Exception {
        sync(List.of(a), List.of(), day, "1,000", a);
        JsonNode r = sync(List.of(b), List.of(a), day, "2,000", b); // 합계도 같이 바뀜
        assertThat(r.path("released").get(0).path("orderNumber").asText()).isEqualTo("주문-" + a);
        assertThat(saved(a)).isNull();
        assertThat(saved(b).path("grid").get(0).path("비고").asText()).isEqualTo(b);
    }

    @Test
    void 합친_명세서에서_대표를_빼도_나머지는_그대로() throws Exception {
        sync(List.of(a, b, c), List.of(), day, "1,000", a + " " + b + " " + c);
        sync(List.of(b, c), List.of(a), day, "1,000", b + " " + c);
        assertThat(saved(a)).isNull();
        assertThat(linked(b)).containsExactly(id(b), id(c));
        assertThat(saved(c).path("sharedWith").asLong()).isEqualTo(id(b));
        sync(List.of(b), List.of(c), day, "1,000", b);
        assertThat(saved(c)).isNull();
        assertThat(saved(b).has("linkedOrders")).isFalse();
    }

    @Test
    void 다른_명세서에_있던_지시서를_데려와도_그_명세서는_남는다() throws Exception {
        sync(List.of(a, b), List.of(), day, "1,000", a + " " + b);
        sync(List.of(a), List.of(), day, "5,000", a); // 같은 날 다른 명세서
        assertThat(saved(b).path("grid").get(0).path("비고").asText()).isEqualTo(a + " " + b);
        assertThat(saved(b).path("easyformSync").path("efKey").asText()).endsWith("|1000");
        assertThat(saved(a).path("easyformSync").path("efKey").asText()).endsWith("|5000");
        assertThat(saved(a).has("sharedWith")).isFalse();
    }

    @Test
    void 날짜가_다른_명세서와_임시저장은_안_지운다() throws Exception {
        sync(List.of(a), List.of(), "2025.05.05", "1,000", a);
        JsonNode r = sync(List.of(b), List.of(a), day, "1,000", b);
        assertThat(r.path("kept")).hasSize(1);
        assertThat(saved(a)).isNotNull();
    }

    @Test
    void 번호를_지우고_저장하면_전에_연동된_지시서를_알려준다() throws Exception {
        sync(List.of(a, b), List.of(), day, "1,000", a);
        JsonNode r = previous(List.of(), "1,000");
        assertThat(r.path("items")).hasSize(2);
        assertThat(r.path("inRemark")).hasSize(1); // b 는 비고에 적힌 적 없음 → 화면이 골라 둠
        assertThat(previous(List.of(a), "9,000").path("items")).hasSize(1); // 비고 번호의 묶음
        assertThat(previous(List.of(), "9,000").path("items")).isEmpty();
    }

    @Test
    void 바로_저장하면_그_지시서의_연결_대기는_없어진다() throws Exception {
        pendings.save(EasyformPendingLink.builder().efBiz("corp").efDate("2025.01.09").efTotal("1000").orderNumbers(a).build());
        sync(List.of(a), List.of(), day, "1,000", a);
        assertThat(pendings.findAll().stream().map(EasyformPendingLink::getOrderNumbers)).doesNotContain(a);
    }

    @Test
    void 해제만_하면_명세서와_대기건도_빠진다() throws Exception {
        sync(List.of(a, b), List.of(), day, "1,000", a);
        pendings.save(EasyformPendingLink.builder().efBiz("corp").efDate(day).efTotal("1000").orderNumbers(a + "," + c).build());
        post("easyform-unlink", Map.of("unlink", List.of(a, b), "efDate", day));
        assertThat(saved(a)).isNull();
        assertThat(saved(b)).isNull();
        assertThat(pendings.findAll().stream().filter(p -> day.equals(p.getEfDate())).map(EasyformPendingLink::getOrderNumbers)).containsExactly(c);
    }
}
