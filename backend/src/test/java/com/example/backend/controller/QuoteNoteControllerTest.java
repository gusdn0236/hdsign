package com.example.backend.controller;

import com.example.backend.entity.AutoQuoteEstimate;
import com.example.backend.entity.ClientUser;
import com.example.backend.entity.EasyformPendingLink;
import com.example.backend.entity.Order;
import com.example.backend.entity.QuoteNote;
import com.example.backend.repository.*;
import com.example.backend.security.JwtUtil;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.http.*;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.util.MultiValueMap;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.DeleteObjectRequest;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;

import java.time.LocalDateTime;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

/** 휴대폰 관리자모드 — 카드 상태, 견적 요청, 손글씨 견적서 저장. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("autoquote-it")
class QuoteNoteControllerTest {

    private static final byte[] JPG = {(byte) 0xFF, (byte) 0xD8, (byte) 0xFF, (byte) 0xE0, 0, 0, 0, 0, 0, 0, 0, 0};
    private static int seq = 1000;

    @Autowired TestRestTemplate rest;
    @Autowired JwtUtil jwt;
    @Autowired OrderRepository orders;
    @Autowired ClientUserRepository clients;
    @Autowired AutoQuoteEstimateRepository estimates;
    @Autowired EasyformPendingLinkRepository pendings;
    @Autowired QuoteNoteRepository notes;
    @MockitoBean S3Client s3;

    private final ObjectMapper json = new ObjectMapper();
    private Order order;

    @BeforeEach
    void setUp() {
        ClientUser c = clients.save(ClientUser.builder().companyName("견적상사-" + System.nanoTime()).build());
        order = orders.save(Order.builder().orderNumber("QN-270101-" + seq++).client(c).title("t").build());
    }

    private HttpHeaders admin() {
        HttpHeaders h = new HttpHeaders();
        h.setBearerAuth(jwt.generateAdminToken("t"));
        return h;
    }

    private JsonNode call(HttpMethod m, String path) throws Exception {
        ResponseEntity<String> r = rest.exchange("/api/admin/quote-notes" + path, m, new HttpEntity<>(admin()), String.class);
        assertThat(r.getStatusCode()).as(r.getBody()).isEqualTo(HttpStatus.OK);
        return json.readTree(r.getBody());
    }

    private JsonNode listed() throws Exception {
        return call(HttpMethod.GET, "").path("items").path(order.getOrderNumber());
    }

    private ResponseEntity<String> draw(byte[] image, String drawing) {
        MultiValueMap<String, Object> form = new LinkedMultiValueMap<>();
        form.add("files", file(image, "p1.jpg"));
        form.add("drawing", file(drawing.getBytes(), "drawing.json"));
        HttpHeaders h = admin();
        h.setContentType(MediaType.MULTIPART_FORM_DATA);
        return rest.postForEntity("/api/admin/quote-notes/" + order.getOrderNumber() + "/drawing?by={by}",
                new HttpEntity<>(form, h), String.class, "김길수");
    }

    private static ByteArrayResource file(byte[] b, String name) {
        return new ByteArrayResource(b) {
            @Override public String getFilename() { return name; }
        };
    }

    @Test
    void 로그인_없이는_못_본다() {
        assertThat(rest.getForEntity("/api/admin/quote-notes", String.class).getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
    }

    @Test
    void 카드_상태는_PC_명세서_카드와_같다() throws Exception {
        assertThat(listed().isMissingNode()).isTrue(); // 명세서 전 = 표시 없음
        pendings.save(EasyformPendingLink.builder().efBiz("corp").efDate("2027.01.01").efTotal("1")
                .orderNumbers(order.getOrderNumber().substring(3)).build());
        assertThat(listed().path("state").asText()).isEqualTo("pending");
        pendings.deleteAll();
        AutoQuoteEstimate e = estimates.save(AutoQuoteEstimate.builder().orderId(order.getId()).gridJson("{}")
                .savedAt(LocalDateTime.now()).build());
        assertThat(listed().path("state").asText()).isEqualTo("draft");
        e.setEasyformUploadedAt(LocalDateTime.now());
        estimates.save(e);
        assertThat(listed().path("state").asText()).isEqualTo("done");
    }

    @Test
    void 요청하고_취소() throws Exception {
        String url = "/" + order.getOrderNumber() + "/request?by=tester&on=";
        assertThat(call(HttpMethod.PUT, url + "true").path("quoteRequested").asBoolean()).isTrue();
        assertThat(listed().path("quoteRequestedBy").asText()).isEqualTo("tester");
        assertThat(call(HttpMethod.GET, "/asked").path("items").path(order.getOrderNumber()).path("by").asText()).isEqualTo("tester");
        call(HttpMethod.PUT, url + "false");
        assertThat(call(HttpMethod.GET, "/asked").path("items").has(order.getOrderNumber())).isFalse();
        assertThat(listed().isMissingNode()).isTrue();
    }

    @Test
    void 견적서를_저장하면_요청이_풀리고_다시_저장하면_옛_사진을_지운다() throws Exception {
        call(HttpMethod.PUT, "/" + order.getOrderNumber() + "/request?on=true");
        ResponseEntity<String> r = draw(JPG, "{\"v\":1,\"pages\":{\"1\":[]}}");
        assertThat(r.getStatusCode()).as(r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(listed().path("quoteRequested").asBoolean()).isFalse();
        JsonNode asked = call(HttpMethod.GET, "/asked");
        assertThat(asked.path("items").has(order.getOrderNumber())).isFalse();
        assertThat(asked.path("written").has(order.getOrderNumber())).isTrue();
        assertThat(listed().path("quoteWrittenBy").asText()).isEqualTo("김길수");
        JsonNode one = call(HttpMethod.GET, "/" + order.getOrderNumber());
        assertThat(one.path("images")).hasSize(1);
        assertThat(one.path("drawing").path("v").asInt()).isEqualTo(1);
        verify(s3, never()).deleteObject(any(DeleteObjectRequest.class));

        assertThat(draw(JPG, "{\"v\":1,\"pages\":{}}").getStatusCode()).isEqualTo(HttpStatus.OK);
        verify(s3, times(1)).deleteObject(any(DeleteObjectRequest.class));
    }

    @Test
    void 찍은_견적서를_올리면_요청이_풀리고_그린_견적서와_따로_남는다() throws Exception {
        String no = "/" + order.getOrderNumber();
        call(HttpMethod.PUT, no + "/request?on=true");
        MultiValueMap<String, Object> form = new LinkedMultiValueMap<>();
        form.add("files", file(JPG, "a.jpg"));
        form.add("files", file(JPG, "b.jpg"));
        HttpHeaders h = admin();
        h.setContentType(MediaType.MULTIPART_FORM_DATA);
        ResponseEntity<String> r = rest.postForEntity("/api/admin/quote-notes" + no + "/photos?by={by}",
                new HttpEntity<>(form, h), String.class, "김길수");
        assertThat(r.getStatusCode()).as(r.getBody()).isEqualTo(HttpStatus.OK);
        assertThat(listed().path("quoteRequested").asBoolean()).isFalse();
        assertThat(listed().path("quoteWrittenBy").asText()).isEqualTo("김길수");
        assertThat(draw(JPG, "{\"v\":1,\"pages\":{}}").getStatusCode()).isEqualTo(HttpStatus.OK);
        JsonNode one = call(HttpMethod.GET, no);
        assertThat(one.path("photos")).hasSize(2);
        assertThat(one.path("images")).hasSize(3);

        assertThat(call(HttpMethod.GET, no + "?drawing=false").path("drawing").isNull()).isTrue();

        // 다시 올리면 옛 사진 2장은 지워지고 새 사진만
        form.remove("files");
        form.add("files", file(JPG, "c.jpg"));
        rest.postForEntity("/api/admin/quote-notes" + no + "/photos?by=a", new HttpEntity<>(form, h), String.class);
        verify(s3, times(2)).deleteObject(any(DeleteObjectRequest.class));
        one = call(HttpMethod.GET, no);
        assertThat(one.path("photos")).hasSize(1);
        assertThat(one.path("images")).hasSize(2);

        String url = one.path("photos").get(0).asText();
        r = rest.exchange("/api/admin/quote-notes" + no + "/photos?url={u}", HttpMethod.DELETE, new HttpEntity<>(admin()), String.class, url);
        assertThat(json.readTree(r.getBody()).path("photos")).isEmpty();
        verify(s3, times(3)).deleteObject(any(DeleteObjectRequest.class));
    }

    @Test
    void 그린_견적서를_지우면_첨부됨_표시도_떼진다() throws Exception {
        assertThat(draw(JPG, "{\"v\":1,\"pages\":{}}").getStatusCode()).isEqualTo(HttpStatus.OK);
        JsonNode r = call(HttpMethod.DELETE, "/" + order.getOrderNumber() + "/drawing");
        assertThat(r.path("images")).isEmpty();
        assertThat(r.path("drawing").isNull()).isTrue();
        assertThat(r.path("quoteWrittenAt").isNull()).isTrue();
        verify(s3, times(1)).deleteObject(any(DeleteObjectRequest.class));
    }

    @Test
    void 로그인하지_않으면_견적_기능은_전부_막힌다() {
        String no = "/api/admin/quote-notes/" + order.getOrderNumber();
        for (String p : new String[]{"/api/admin/quote-notes", "/api/admin/quote-notes/asked", no})
            assertThat(rest.getForEntity(p, String.class).getStatusCode().is4xxClientError()).as(p).isTrue();
        for (String p : new String[]{no + "/drawing", no + "/photos?url=x"})
            assertThat(rest.exchange(p, HttpMethod.DELETE, null, String.class).getStatusCode().is4xxClientError()).as(p).isTrue();
        assertThat(rest.exchange(no + "/request?on=true", HttpMethod.PUT, null, String.class).getStatusCode().is4xxClientError()).isTrue();
    }

    @Test
    void 견적요청_알림은_로그인_없이_번호만_준다() throws Exception {
        call(HttpMethod.PUT, "/" + order.getOrderNumber() + "/request?on=true&by=a");
        assertThat(rest.getForObject("/api/public/worksheets/quote-asks", String.class)).contains(order.getOrderNumber());
        call(HttpMethod.PUT, "/" + order.getOrderNumber() + "/request?on=false");
        assertThat(rest.getForObject("/api/public/worksheets/quote-asks", String.class)).doesNotContain(order.getOrderNumber());
    }

    @Test
    void 하나뿐인_사진을_지우면_첨부됨_표시도_떼진다() throws Exception {
        notes.save(QuoteNote.builder().orderId(order.getId()).photoUrls("[\"x\"]").writtenBy("a").writtenAt(LocalDateTime.now()).build());
        assertThat(call(HttpMethod.DELETE, "/" + order.getOrderNumber() + "/photos?url=x").path("quoteWrittenAt").isNull()).isTrue();
    }

    @Test
    void 저장에_실패하면_요청과_옛_견적서가_남는다() throws Exception {
        call(HttpMethod.PUT, "/" + order.getOrderNumber() + "/request?on=true");
        assertThat(draw("<html>".getBytes(), "{\"pages\":{}}").getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(draw(JPG, "깨짐").getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        when(s3.putObject(any(PutObjectRequest.class), any(RequestBody.class))).thenThrow(new RuntimeException("R2"));
        assertThat(draw(JPG, "{\"pages\":{}}").getStatusCode()).isEqualTo(HttpStatus.BAD_GATEWAY);
        assertThat(listed().path("quoteRequested").asBoolean()).isTrue();
    }

    @Test
    void 지시서를_완전히_지우면_견적서도_지운다() throws Exception {
        call(HttpMethod.PUT, "/" + order.getOrderNumber() + "/request?on=true");
        order.setDeletedAt(LocalDateTime.now());
        orders.save(order);
        ResponseEntity<String> r = rest.exchange("/api/admin/orders/" + order.getId() + "/permanent",
                HttpMethod.DELETE, new HttpEntity<>(admin()), String.class);
        assertThat(r.getStatusCode().is2xxSuccessful()).as(r.getBody()).isTrue();
        assertThat(notes.findByOrderId(order.getId())).isEmpty();
    }
}
