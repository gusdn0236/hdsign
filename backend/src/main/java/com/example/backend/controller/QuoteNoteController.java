package com.example.backend.controller;

import com.example.backend.entity.EasyformPendingLink;
import com.example.backend.entity.Order;
import com.example.backend.entity.QuoteNote;
import com.example.backend.repository.EasyformPendingLinkRepository;
import com.example.backend.repository.OrderRepository;
import com.example.backend.repository.QuoteNoteRepository;
import com.example.backend.security.ImageUploadValidator;
import com.example.backend.service.CompletedOrderWindow;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.DeleteObjectRequest;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;

import java.io.IOException;
import java.sql.Timestamp;
import java.time.LocalDateTime;
import java.util.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 휴대폰·태블릿 관리자모드(사용자 2026-12-29) — 지시서 카드의 명세서 상태 색, 견적 요청, 손글씨 견적서.
 * 견적서엔 금액이 적히므로 전부 관리자 로그인 전용(/api/admin/**).
 */
@Slf4j
@RestController
@RequestMapping("/api/admin/quote-notes")
@RequiredArgsConstructor
public class QuoteNoteController {

    private static final Pattern ORDER_NO = Pattern.compile("(?<!\\d)(\\d{6}-\\d{1,4})(?!\\d)");
    private static final long MAX_IMAGE_BYTES = 8L * 1024 * 1024;
    private static final long MAX_DRAWING_BYTES = 8L * 1024 * 1024;
    private static final int MAX_PAGES = 8;
    private static final ObjectMapper OM = new ObjectMapper();

    private static final String CARD_SQL =
            "SELECT o.id, o.order_number, e.id AS est_id, e.easyform_uploaded_at, "
                    + "q.requested, q.requested_by, q.written_by, q.written_at "
                    + "FROM orders o LEFT JOIN autoquote_estimate e ON e.order_id = o.id "
                    + "LEFT JOIN quote_note q ON q.order_id = o.id ";

    private final OrderRepository orderRepository;
    private final QuoteNoteRepository repository;
    private final EasyformPendingLinkRepository pendingRepository;
    private final JdbcTemplate jdbcTemplate;
    private final S3Client s3Client;

    @Value("${r2.bucket}")
    private String bucket;

    @Value("${r2.public-url}")
    private String publicUrl;

    /** 카드 색 — 작업중 전부 + 완료작업건 최근 donePages×30일. 아무 표시도 없는 지시서는 뺀다. 명세서 본문은 안 읽는다. */
    @GetMapping
    public ResponseEntity<?> cards(@RequestParam(required = false) Integer donePages) {
        int last = CompletedOrderWindow.clampPage(donePages == null ? 0 : donePages - 1);
        LocalDateTime from = CompletedOrderWindow.range(last)[0];
        Set<String> pending = pendingNos();
        Map<String, Object> items = new LinkedHashMap<>();
        jdbcTemplate.query(CARD_SQL + "WHERE o.deleted_at IS NULL OR o.deleted_at >= ?", rs -> {
            Map<String, Object> c = card(rs, pending);
            if (!"none".equals(c.get("state")) || Boolean.TRUE.equals(c.get("quoteRequested")) || c.get("quoteWrittenAt") != null) {
                items.put(rs.getString("order_number"), c);
            }
        }, Timestamp.valueOf(from));
        return ResponseEntity.ok(Map.of("items", items));
    }

    /** 지금 견적요청 중인 지시서만 — 발주관리 카드의 빨간 느낌표(20초마다 불리므로 가볍게). */
    @GetMapping("/asked")
    public ResponseEntity<?> asked() {
        Map<String, Object> items = new LinkedHashMap<>();
        jdbcTemplate.query("SELECT o.order_number, q.requested_by FROM quote_note q JOIN orders o ON o.id = q.order_id "
                + "WHERE q.requested = TRUE", rs -> {
            String by = rs.getString("requested_by");
            items.put(rs.getString("order_number"), Map.of("by", by == null ? "" : by));
        });
        return ResponseEntity.ok(Map.of("items", items));
    }

    /** 지시서 하나 — 카드 상태 + 저장된 견적서 그림. */
    @GetMapping("/{orderNumber}")
    public ResponseEntity<?> one(@PathVariable String orderNumber) {
        Order order = orderRepository.findByOrderNumber(orderNumber).orElse(null);
        return order == null ? notFound() : ResponseEntity.ok(view(order));
    }

    /** 견적 요청하기 / 요청 취소. */
    @PutMapping("/{orderNumber}/request")
    public ResponseEntity<?> request(@PathVariable String orderNumber, @RequestParam boolean on,
                                     @RequestParam(required = false) String by) {
        Order order = orderRepository.findByOrderNumber(orderNumber).orElse(null);
        if (order == null) return notFound();
        QuoteNote note = repository.findByOrderId(order.getId())
                .orElseGet(() -> QuoteNote.builder().orderId(order.getId()).build());
        note.setRequested(on);
        note.setRequestedBy(on ? name(by) : null);
        note.setRequestedAt(on ? LocalDateTime.now() : null);
        repository.save(note);
        return ResponseEntity.ok(view(order));
    }

    /**
     * 손글씨 견적서 저장 — files = 글씨를 쓴 쪽마다 지시서+글씨 합친 사진, drawing = 획 좌표 JSON 파일.
     * 저장하면 견적 요청은 풀린다. 예전 사진은 새 사진이 저장된 뒤에만 지운다.
     */
    @PostMapping("/{orderNumber}/drawing")
    public ResponseEntity<?> save(@PathVariable String orderNumber,
                                  @RequestParam(required = false) String by,
                                  @RequestParam("files") List<MultipartFile> files,
                                  @RequestParam("drawing") MultipartFile drawing) throws IOException {
        Order order = orderRepository.findByOrderNumber(orderNumber).orElse(null);
        if (order == null) return notFound();
        if (files.isEmpty() || files.size() > MAX_PAGES) throw new IllegalArgumentException("견적서 사진 수가 올바르지 않습니다.");
        if (drawing.getSize() > MAX_DRAWING_BYTES) throw new IllegalArgumentException("그림이 너무 큽니다.");
        List<ImageUploadValidator.Checked> checked = new ArrayList<>();
        for (MultipartFile f : files) {
            if (f.getSize() > MAX_IMAGE_BYTES) throw new IllegalArgumentException("사진이 너무 큽니다(8MB 초과).");
            checked.add(ImageUploadValidator.check(f));
        }
        String json;
        try {
            JsonNode node = OM.readTree(drawing.getBytes());
            if (node == null || !node.path("pages").isObject()) throw new IllegalArgumentException("그림 정보가 올바르지 않습니다.");
            json = node.toString();
        } catch (JsonProcessingException e) {
            throw new IllegalArgumentException("그림 정보가 올바르지 않습니다.");
        }

        QuoteNote note = repository.findByOrderId(order.getId())
                .orElseGet(() -> QuoteNote.builder().orderId(order.getId()).build());
        List<String> old = urls(note);
        List<String> fresh = new ArrayList<>();
        try {
            for (int i = 0; i < files.size(); i++) {
                String key = prefix(order) + UUID.randomUUID() + checked.get(i).extension();
                s3Client.putObject(
                        PutObjectRequest.builder().bucket(bucket).key(key).contentType(checked.get(i).contentType()).build(),
                        RequestBody.fromBytes(files.get(i).getBytes()));
                fresh.add(base() + key);
            }
            note.setImageUrls(OM.writeValueAsString(fresh));
            note.setDrawingJson(json);
            note.setWrittenBy(name(by));
            note.setWrittenAt(LocalDateTime.now());
            note.setRequested(false);
            repository.save(note);
        } catch (Exception e) {
            fresh.forEach(u -> deleteImage(order, u));
            log.warn("견적서 저장 실패 [{}]: {}", orderNumber, e.getMessage());
            return ResponseEntity.status(HttpStatus.BAD_GATEWAY).body(Map.of("message", "견적서를 저장하지 못했습니다."));
        }
        old.forEach(u -> deleteImage(order, u));
        return ResponseEntity.ok(view(order));
    }

    private Map<String, Object> view(Order order) {
        Map<String, Object> out = jdbcTemplate.queryForObject(CARD_SQL + "WHERE o.id = ?",
                (rs, i) -> card(rs, pendingNos()), order.getId());
        QuoteNote note = repository.findByOrderId(order.getId()).orElse(null);
        out.put("images", urls(note));
        JsonNode drawing = null;
        try {
            if (note != null && note.getDrawingJson() != null) drawing = OM.readTree(note.getDrawingJson());
        } catch (JsonProcessingException e) {
            log.warn("견적서 그림 읽기 실패 [{}]", order.getOrderNumber());
        }
        out.put("drawing", drawing);
        return out;
    }

    /** state 는 화면의 stmtStateOf(orderCardUtils.js)와 같은 순서. */
    private static Map<String, Object> card(java.sql.ResultSet rs, Set<String> pending) throws java.sql.SQLException {
        boolean hasEstimate = rs.getObject("est_id") != null;
        String state;
        if (rs.getTimestamp("easyform_uploaded_at") != null) state = "done";
        else if (pending.contains(shortNo(rs.getString("order_number")))) state = "pending";
        else state = hasEstimate ? "draft" : "none";
        Map<String, Object> c = new LinkedHashMap<>();
        c.put("orderId", rs.getLong("id"));
        c.put("state", state);
        c.put("quoteRequested", rs.getBoolean("requested"));
        c.put("quoteRequestedBy", rs.getString("requested_by"));
        c.put("quoteWrittenBy", rs.getString("written_by"));
        Timestamp at = rs.getTimestamp("written_at");
        c.put("quoteWrittenAt", at == null ? null : at.toLocalDateTime().toString());
        return c;
    }

    private Set<String> pendingNos() {
        Set<String> nos = new HashSet<>();
        for (EasyformPendingLink p : pendingRepository.findAll()) nos.addAll(Arrays.asList(p.getOrderNumbers().split(",")));
        return nos;
    }

    /** '주문-261214-02' → '261214-02' */
    private static String shortNo(String orderNumber) {
        Matcher m = ORDER_NO.matcher(orderNumber == null ? "" : orderNumber);
        return m.find() ? m.group(1) : "";
    }

    private static String name(String raw) {
        String t = raw == null ? "" : raw.trim();
        return t.isEmpty() ? null : t.length() > 30 ? t.substring(0, 30) : t;
    }

    private static List<String> urls(QuoteNote note) {
        List<String> out = new ArrayList<>();
        if (note == null || note.getImageUrls() == null) return out;
        try {
            for (JsonNode n : OM.readTree(note.getImageUrls())) out.add(n.asText());
        } catch (JsonProcessingException e) {
            log.warn("견적서 사진 주소 읽기 실패 [{}]", note.getOrderId());
        }
        return out;
    }

    private String base() {
        return publicUrl == null || publicUrl.isBlank() ? "" : publicUrl.endsWith("/") ? publicUrl : publicUrl + "/";
    }

    private static String prefix(Order order) {
        return "orders/" + order.getOrderNumber() + "/quote-note/";
    }

    /** 이 주문의 견적서 폴더 안 사진만 지운다. */
    private void deleteImage(Order order, String url) {
        if (!url.startsWith(base() + prefix(order))) return;
        try {
            s3Client.deleteObject(DeleteObjectRequest.builder().bucket(bucket).key(url.substring(base().length())).build());
        } catch (Exception e) {
            log.warn("견적서 사진 삭제 실패 [{}]: {}", url, e.getMessage());
        }
    }

    private static ResponseEntity<?> notFound() {
        return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("message", "해당 작업지시서를 찾을 수 없습니다."));
    }
}
