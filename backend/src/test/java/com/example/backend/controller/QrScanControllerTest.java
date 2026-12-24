package com.example.backend.controller;

import com.example.backend.entity.ClientUser;
import com.example.backend.entity.Order;
import com.example.backend.repository.ClientUserRepository;
import com.example.backend.repository.OrderRepository;
import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.test.context.ActiveProfiles;

import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

/** QR 기계로 찍으면 같은 부서 태블릿 조회에 결과가 뜬다. 사람·태블릿 완료는 안 뜬다. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("autoquote-it")
class QrScanControllerTest {

    @Autowired private TestRestTemplate rest;
    @Autowired private OrderRepository orderRepository;
    @Autowired private ClientUserRepository clientUserRepository;

    private void complete(String orderNumber, String worker) {
        rest.postForEntity("/api/public/worksheets/" + orderNumber + "/worker-complete", Map.of("worker", worker), String.class);
    }

    private JsonNode scans(String machine, Long after) {
        return after == null
                ? rest.getForObject("/api/public/qr-scans?machine={m}", JsonNode.class, machine)
                : rest.getForObject("/api/public/qr-scans?machine={m}&after={a}", JsonNode.class, machine, after);
    }

    private long ask(String no, String key, String machine) {
        return rest.postForObject("/api/public/worksheets/" + no + "/dept-calls", Map.of("deptKey", key, "deptLabel", key,
                "tablets", java.util.List.of("태블릿 " + key), "matchNames", java.util.List.of("왕종길", machine)), JsonNode.class).get("id").asLong();
    }

    private String status(long id) {
        return rest.getForObject("/api/public/dept-calls/" + id, JsonNode.class).get("status").asText();
    }

    @Test
    void scan_showsOnSameDeptTablet() {
        ClientUser c = clientUserRepository.save(ClientUser.builder().companyName("큐알상사").build());
        Order o = orderRepository.save(Order.builder().orderNumber("Q-" + System.nanoTime()).client(c).title("간판").build());
        String no = o.getOrderNumber();
        String machine = "QR 도장실";

        complete(no, "QR 에폭시"); // 켜기 전·다른 부서 것은 안 뜸
        JsonNode first = scans(machine, null);
        assertThat(first.get("scans")).isEmpty();
        long cur = first.get("cursor").asLong();

        complete(no, machine);
        complete(no, machine);
        complete("Q-none", machine);
        complete(no, "왕종길");
        complete(no, "태블릿 도장실");
        JsonNode r = scans(machine, cur);
        assertThat(r.get("scans").findValuesAsText("result")).containsExactly("DONE", "AGAIN", "NOT_FOUND");
        assertThat(r.get("scans").get(0).get("client").asText()).isEqualTo("큐알상사");
        assertThat(r.get("scans").get(0).get("orderNumber").asText()).isEqualTo(no);
        assertThat(scans(machine, r.get("cursor").asLong()).get("scans")).isEmpty();

        // 이 부서로 온 호출은 찍으면 '다 됐어요', 다른 부서 호출은 그대로
        long mine = ask(no, "paint", machine);
        long other = ask(no, "epoxy", "QR 에폭시");
        complete(no, "왕종길");
        assertThat(status(mine)).isEqualTo("PENDING");
        complete(no, machine);
        assertThat(status(mine)).isEqualTo("ANSWERED");
        assertThat(status(other)).isEqualTo("PENDING");
        r = scans(machine, r.get("cursor").asLong());

        o.setStatus(Order.OrderStatus.COMPLETED);
        orderRepository.save(o);
        complete(no, machine);
        assertThat(scans(machine, r.get("cursor").asLong()).get("scans").findValuesAsText("result")).containsExactly("CLOSED");
    }
}
