package com.example.backend.security;

import com.example.backend.entity.ClientUser;
import com.example.backend.entity.Order;
import com.example.backend.repository.ClientUserRepository;
import com.example.backend.repository.OrderRepository;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.http.*;
import org.springframework.test.context.ActiveProfiles;

import static org.assertj.core.api.Assertions.assertThat;

/** 데모(둘러보기) 계정은 예시 데이터만 보고, 실제 데이터 조회는 막힌다(2026-12-17). */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
class DemoAccessTest {

    @Autowired TestRestTemplate rest;
    @Autowired JwtUtil jwtUtil;
    @Autowired OrderRepository orderRepository;
    @Autowired ClientUserRepository clientUserRepository;
    private final ObjectMapper json = new ObjectMapper();

    private HttpEntity<Void> auth(String token) {
        HttpHeaders h = new HttpHeaders();
        h.setBearerAuth(token);
        return new HttpEntity<>(h);
    }

    private Order realOrder() {
        ClientUser c = clientUserRepository.save(ClientUser.builder()
                .companyName("실거래처테스트").networkFolderName("실거래처테스트")
                .password("").status("ACTIVE").isActive(true).build());
        return orderRepository.save(Order.builder()
                .orderNumber("주문-991231-" + System.nanoTime() % 100000)
                .requestType(Order.RequestType.ORDER)
                .status(Order.OrderStatus.IN_PROGRESS)
                .client(c).title("실제 지시서").build());
    }

    @Test
    void demoSeesOnlySampleOrders_adminSeesReal() throws Exception {
        Order real = realOrder();

        ResponseEntity<String> demo = rest.exchange("/api/admin/orders", HttpMethod.GET,
                auth(jwtUtil.generateDemoAdminToken("demo")), String.class);
        assertThat(demo.getStatusCode()).isEqualTo(HttpStatus.OK);
        JsonNode list = json.readTree(demo.getBody());
        assertThat(list.size()).isGreaterThanOrEqualTo(8);
        for (JsonNode o : list) assertThat(o.get("orderNumber").asText()).startsWith("데모-");

        ResponseEntity<String> admin = rest.exchange("/api/admin/orders", HttpMethod.GET,
                auth(jwtUtil.generateAdminToken("admin")), String.class);
        assertThat(admin.getBody()).contains(real.getOrderNumber());

        // 실제 지시서 상세는 데모에서 404
        ResponseEntity<String> detail = rest.exchange("/api/admin/orders/" + real.getId(), HttpMethod.GET,
                auth(jwtUtil.generateDemoAdminToken("demo")), String.class);
        assertThat(detail.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    @Test
    void demoClientsAreSamplesOnly() throws Exception {
        realOrder();
        ResponseEntity<String> res = rest.exchange("/api/admin/clients", HttpMethod.GET,
                auth(jwtUtil.generateDemoAdminToken("demo")), String.class);
        JsonNode list = json.readTree(res.getBody());
        assertThat(list.size()).isGreaterThanOrEqualTo(4);
        for (JsonNode c : list) assertThat(c.get("companyName").asText()).endsWith("(예시)");
    }

    @Test
    void demoBlockedFromRealDataScreens_andStubsBackgroundCalls() {
        String demo = jwtUtil.generateDemoAdminToken("demo");
        ResponseEntity<String> rates = rest.exchange("/api/admin/rate-items", HttpMethod.GET, auth(demo), String.class);
        assertThat(rates.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        ResponseEntity<String> sales = rest.exchange("/api/admin/analytics/sales", HttpMethod.GET, auth(demo), String.class);
        assertThat(sales.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);

        ResponseEntity<String> trash = rest.exchange("/api/admin/orders/trash", HttpMethod.GET, auth(demo), String.class);
        assertThat(trash.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(trash.getBody()).isEqualTo("[]");
    }
}
