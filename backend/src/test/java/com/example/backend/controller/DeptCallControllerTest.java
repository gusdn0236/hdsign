package com.example.backend.controller;

import com.example.backend.entity.ClientUser;
import com.example.backend.entity.CompletionWatch;
import com.example.backend.entity.Order;
import com.example.backend.repository.ClientUserRepository;
import com.example.backend.repository.CompletionWatchRepository;
import com.example.backend.repository.OrderRepository;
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

/** 부서 호출: 사무실 호출 → 태블릿 inbox → 답(15분 뒤) → 물어본 쪽 ANSWERED + 사무실 완료 알림 자동 신청. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("autoquote-it")
class DeptCallControllerTest {

    @Autowired private TestRestTemplate rest;
    @Autowired private DeptCallController controller;
    @Autowired private OrderRepository orderRepository;
    @Autowired private ClientUserRepository clientUserRepository;
    @Autowired private CompletionWatchRepository watchRepository;
    private final ObjectMapper json = new ObjectMapper();

    private JsonNode call(String url, HttpMethod m, String body, HttpStatus expect) throws Exception {
        HttpHeaders h = new HttpHeaders();
        h.setContentType(MediaType.APPLICATION_JSON);
        ResponseEntity<String> r = rest.exchange(url, m, new HttpEntity<>(body, h), String.class);
        assertThat(r.getStatusCode()).isEqualTo(expect);
        return json.readTree(r.getBody());
    }

    private Order order() {
        ClientUser c = clientUserRepository.save(ClientUser.builder().companyName("호출상사-" + System.nanoTime()).build());
        return orderRepository.save(Order.builder().orderNumber("C-" + System.nanoTime()).client(c).title("호출 테스트").build());
    }

    @Test
    void officeCall_tabletAnswers_autoWatch() throws Exception {
        Order o = order();
        String no = o.getOrderNumber();
        String tablet = "태블릿 도장실";
        String inboxUrl = "/api/public/dept-calls/inbox?tablet=" + tablet;

        String body = "{\"deptKey\":\"paint\",\"deptLabel\":\"도장실\",\"tablets\":[\"" + tablet + "\"],"
                + "\"matchNames\":[\"왕종길\",\"QR 도장실\",\"" + tablet + "\"],\"pushEndpoint\":\"OFFICE\"}";
        JsonNode created = call("/api/public/worksheets/" + no + "/dept-calls", HttpMethod.POST, body, HttpStatus.OK);
        long id = created.get("id").asLong();
        assertThat(created.get("status").asText()).isEqualTo("PENDING");
        assertThat(created.get("requester").asText()).isEqualTo("사무실");
        assertThat(created.get("online").asBoolean()).isFalse();

        // 같은 지시서·부서 다시 누르면 같은 호출을 다시 울림
        JsonNode again = call("/api/public/worksheets/" + no + "/dept-calls", HttpMethod.POST, body, HttpStatus.OK);
        assertThat(again.get("id").asLong()).isEqualTo(id);
        assertThat(again.get("again").asBoolean()).isTrue();

        // 태블릿: 받은 호출 / 다른 부서 태블릿은 안 받음 / 켜짐 표시
        JsonNode inbox = call(inboxUrl, HttpMethod.GET, null, HttpStatus.OK);
        assertThat(inbox.findValuesAsText("id")).contains(String.valueOf(id));
        JsonNode other = call("/api/public/dept-calls/inbox?tablet=" + "태블릿 에폭시",
                HttpMethod.GET, null, HttpStatus.OK);
        assertThat(other.findValuesAsText("id")).doesNotContain(String.valueOf(id));
        JsonNode online = call("/api/public/dept-calls/online", HttpMethod.GET, null, HttpStatus.OK);
        assertThat(online.toString()).contains(tablet);

        // 답: 15분 뒤
        call("/api/public/dept-calls/" + id + "/answer", HttpMethod.POST,
                "{\"answer\":\"MIN15\",\"by\":\"" + tablet + "\"}", HttpStatus.OK);
        JsonNode st = call("/api/public/dept-calls/" + id, HttpMethod.GET, null, HttpStatus.OK);
        assertThat(st.get("status").asText()).isEqualTo("ANSWERED");
        assertThat(st.get("answer").asText()).isEqualTo("MIN15");

        // 답한 호출은 태블릿에서 사라짐
        JsonNode after = call(inboxUrl, HttpMethod.GET, null, HttpStatus.OK);
        assertThat(after.findValuesAsText("id")).doesNotContain(String.valueOf(id));

        // 사무실 완료 알림 자동 신청됨
        assertThat(watchRepository.findFirstByOrderIdAndDeptKeyAndEndpoint(o.getId(), "paint", CompletionWatch.OFFICE)).isPresent();

        // 두 번째 답은 무시(먼저 답한 것 유지)
        JsonNode second = call("/api/public/dept-calls/" + id + "/answer", HttpMethod.POST,
                "{\"answer\":\"DONE\",\"by\":\"x\"}", HttpStatus.OK);
        assertThat(second.get("answer").asText()).isEqualTo("MIN15");
    }

    @Test
    void cancel_and_badAnswer() throws Exception {
        String no = order().getOrderNumber();
        JsonNode created = call("/api/public/worksheets/" + no + "/dept-calls", HttpMethod.POST,
                "{\"deptKey\":\"epoxy\",\"deptLabel\":\"에폭시\",\"tablets\":[\"태블릿 에폭시\"],\"requester\":\"김현우\"}", HttpStatus.OK);
        long id = created.get("id").asLong();
        call("/api/public/dept-calls/" + id + "/answer", HttpMethod.POST, "{\"answer\":\"LATER\"}", HttpStatus.BAD_REQUEST);
        JsonNode c = call("/api/public/dept-calls/" + id + "/cancel", HttpMethod.POST, "{}", HttpStatus.OK);
        assertThat(c.get("status").asText()).isEqualTo("CANCELED");
        call("/api/public/worksheets/" + no + "/dept-calls", HttpMethod.POST, "{\"deptKey\":\"epoxy\"}", HttpStatus.BAD_REQUEST);
    }

    private long ask(String no, String key, String tablet) throws Exception {
        return call("/api/public/worksheets/" + no + "/dept-calls", HttpMethod.POST,
                "{\"deptKey\":\"" + key + "\",\"deptLabel\":\"" + key + "\",\"tablets\":[\"" + tablet + "\"]}", HttpStatus.OK).get("id").asLong();
    }

    private JsonNode one(long id) throws Exception {
        return call("/api/public/dept-calls?ids=" + id, HttpMethod.GET, null, HttpStatus.OK).get(0);
    }

    @Test
    void close_withoutAnswer() throws Exception {
        long id = ask(order().getOrderNumber(), "t-close", "태블릿 닫기");
        JsonNode c = call("/api/public/dept-calls/" + id + "/close", HttpMethod.POST, "{\"by\":\"태블릿 닫기\"}", HttpStatus.OK);
        assertThat(c.get("status").asText()).isEqualTo("CLOSED");
        assertThat(call("/api/public/dept-calls/inbox?tablet=태블릿 닫기", HttpMethod.GET, null, HttpStatus.OK)).isEmpty();
        // 닫힌 뒤 늦게 온 답은 무시
        call("/api/public/dept-calls/" + id + "/answer", HttpMethod.POST, "{\"answer\":\"DONE\"}", HttpStatus.OK);
        assertThat(one(id).get("status").asText()).isEqualTo("CLOSED");
    }

    @Test
    void tabletGone_noticeOnce_thenStillAnswerable() throws Exception {
        String no = order().getOrderNumber();
        String tablet = "태블릿 꺼짐";
        String inbox = "/api/public/dept-calls/inbox?tablet=" + tablet;
        long id = ask(no, "t-lost", tablet);
        java.time.LocalDateTime later = java.time.LocalDateTime.now().plusMinutes(5);
        // 한 번도 안 떴으면 '닫혔어요' 아님
        controller.noticeLostWindows(later);
        assertThat(one(id).get("lostAt").isNull()).isTrue();
        // 떴다가 꺼짐 → 표시되지만 호출은 살아 있음
        call(inbox, HttpMethod.GET, null, HttpStatus.OK);
        controller.noticeLostWindows(later);
        assertThat(one(id).get("lostAt").isNull()).isFalse();
        assertThat(one(id).get("status").asText()).isEqualTo("PENDING");
        // 다시 켜면 또 뜨고 답할 수 있음
        assertThat(call(inbox, HttpMethod.GET, null, HttpStatus.OK).findValuesAsText("id")).contains(String.valueOf(id));
        // 다시 물어보면 표시가 지워짐
        assertThat(ask(no, "t-lost", tablet)).isEqualTo(id);
        assertThat(one(id).get("lostAt").isNull()).isTrue();
        call("/api/public/dept-calls/" + id + "/answer", HttpMethod.POST, "{\"answer\":\"MIN5\"}", HttpStatus.OK);
        assertThat(one(id).get("status").asText()).isEqualTo("ANSWERED");
    }
}
