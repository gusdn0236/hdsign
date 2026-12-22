package com.example.backend.controller;

import com.example.backend.entity.AutoQuoteEstimate;
import com.example.backend.entity.ClientUser;
import com.example.backend.entity.Order;
import com.example.backend.repository.AutoQuoteEstimateRepository;
import com.example.backend.repository.ClientUserRepository;
import com.example.backend.repository.OrderRepository;
import com.example.backend.security.JwtUtil;
import com.example.backend.security.ReadOnlyKeyFilter;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.http.*;
import org.springframework.test.context.ActiveProfiles;

import java.time.LocalDateTime;

import static org.assertj.core.api.Assertions.assertThat;

/** 읽기 전용 열쇠: /api/readonly 조회만 되고, 관리자 주소·수정은 안 된다. 금액은 완료 명세서만. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        // sha256("test-read-key")
        properties = "readonly.key-sha256=" + ReadOnlyControllerTest.HASH)
@ActiveProfiles("test")
class ReadOnlyControllerTest {
    static final String HASH = "1fe7a77d2fca400ab2b506da2b5c7a0bc9ab21853ba6ad65c049915ff64dfabb";

    @Autowired TestRestTemplate rest;
    @Autowired JwtUtil jwtUtil;
    @Autowired OrderRepository orders;
    @Autowired ClientUserRepository clients;
    @Autowired AutoQuoteEstimateRepository estimates;
    private final ObjectMapper json = new ObjectMapper();

    private ResponseEntity<String> call(HttpMethod m, String url, String key, Object... vars) {
        HttpHeaders h = new HttpHeaders();
        if (key != null) h.set(ReadOnlyKeyFilter.HEADER, key);
        return rest.exchange(url, m, new HttpEntity<>(h), String.class, vars);
    }

    private JsonNode ok(String url, Object... vars) throws Exception {
        ResponseEntity<String> r = call(HttpMethod.GET, url, "test-read-key", vars);
        assertThat(r.getStatusCode()).isEqualTo(HttpStatus.OK);
        return json.readTree(r.getBody());
    }

    private String save(ClientUser c, String grid, boolean finished, boolean completed) {
        Order o = Order.builder().orderNumber("R-" + System.nanoTime()).client(c).title("간판").build();
        if (completed) o.setDeletedAt(LocalDateTime.now());
        o = orders.save(o);
        estimates.save(AutoQuoteEstimate.builder().orderId(o.getId()).gridJson(grid).savedAt(LocalDateTime.now())
                .easyformUploadedAt(finished ? LocalDateTime.now() : null).build());
        return o.getOrderNumber();
    }

    @Test
    void keyOpensOnlyReadonlyGet() {
        assertThat(call(HttpMethod.GET, "/api/readonly/clients?q=a", null).getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(call(HttpMethod.GET, "/api/readonly/clients?q=a", "wrong").getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(call(HttpMethod.GET, "/api/readonly/clients?q=a", "test-read-key").getStatusCode()).isEqualTo(HttpStatus.OK);
        for (String url : new String[]{"/api/admin/orders", "/api/admin/clients", "/api/admin/analytics/sales"})
            assertThat(call(HttpMethod.GET, url, "test-read-key").getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
        for (HttpMethod m : new HttpMethod[]{HttpMethod.POST, HttpMethod.PUT, HttpMethod.DELETE})
            assertThat(call(m, "/api/readonly/clients?q=a", "test-read-key").getStatusCode().is4xxClientError()).isTrue();
    }

    @Test
    void statementsAndSales() throws Exception {
        String name = "조회상사" + System.nanoTime();
        ClientUser c = clients.save(ClientUser.builder().companyName(name).phone("010-0000-0000")
                .password("secret-hash").passwordPlaintext("secret-plain").build());
        // 완료 + 작업완료 처리된 주문 → 매출에 들어감. 날짜는 이지폼 발행일
        String done = save(c, "{\"easyformSync\":{\"efKey\":\"x|2026-03-05|y\"},\"total\":\"150,000\","
                + "\"grid\":[{\"품목\":\"아크릴 간판\",\"규격\":\"500*100\",\"수량\":\"2\",\"단가\":\"75,000\"},{\"품목\":\"\"}]}", true, true);
        // 합계가 없으면 수량×단가
        save(c, "{\"easyformSync\":{\"efKey\":\"x|2026-03-06|y\"},\"grid\":[{\"품목\":\"시트\",\"수량\":\"3\",\"단가\":\"1,000\"}]}", true, false);
        // 임시저장, 합친 명세서의 딸린 주문, 기간 밖 → 매출에서 빠짐
        save(c, "{\"easyformSync\":{\"efKey\":\"x|2026-03-06|y\"},\"total\":\"999\",\"grid\":[]}", false, false);
        save(c, "{\"easyformSync\":{\"efKey\":\"x|2026-03-06|y\"},\"sharedWith\":\"주문-1\",\"total\":\"999\",\"grid\":[]}", true, false);
        save(c, "{\"easyformSync\":{\"efKey\":\"x|2026-04-01|y\"},\"total\":\"999\",\"grid\":[]}", true, false);

        JsonNode sales = ok("/api/readonly/sales?from=2026-03-01&to=2026-03-31&client={c}", name);
        assertThat(sales.get("total").asLong()).isEqualTo(153_000);
        assertThat(sales.get("count").asInt()).isEqualTo(2);

        JsonNode found = ok("/api/readonly/statements?client={c}&text={t}", name, "간판 아크릴");
        assertThat(found.get("count").asInt()).isEqualTo(1);
        assertThat(found.at("/items/0/orderNumber").asText()).isEqualTo(done);
        assertThat(found.at("/items/0/rows").size()).isEqualTo(1);

        JsonNode info = ok("/api/readonly/clients?q={c}", name);
        assertThat(info.at("/items/0/phone").asText()).isEqualTo("010-0000-0000");
        assertThat(info.toString()).doesNotContain("secret");
    }
}
