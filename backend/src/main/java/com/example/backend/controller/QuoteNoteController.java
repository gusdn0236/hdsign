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
import java.io.InputStream;
import java.io.UncheckedIOException;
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
    private static final int MAX_PHOTOS = 10;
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

    /** 발주관리 카드용(20초마다 불리므로 가볍게) — items = 지금 견적요청 중, written = 최근 120일 안에 견적서가 첨부된 지시서(쓴 사람). */
    @GetMapping("/asked")
    public ResponseEntity<?> asked() {
        Map<String, Object> items = new LinkedHashMap<>();
        Map<String, Object> written = new LinkedHashMap<>();
        jdbcTemplate.query("SELECT o.order_number, q.requested, q.requested_by, q.written_at, q.written_by FROM quote_note q JOIN orders o ON o.id = q.order_id "
                + "WHERE q.requested = TRUE OR q.written_at >= ?", rs -> {
            String no = rs.getString("order_number");
            if (rs.getBoolean("requested")) items.put(no, Map.of("by", Objects.toString(rs.getString("requested_by"), "")));
            if (rs.getTimestamp("written_at") != null) {
                written.put(no, Map.of("by", Objects.toString(rs.getString("written_by"), "")));
            }
        }, Timestamp.valueOf(LocalDateTime.now().minusDays(120)));
        return ResponseEntity.ok(Map.of("items", items, "written", written));
    }

    /** 지시서 하나 — 카드 상태 + 견적서 사진. drawing=false 면 획 좌표(수백 KB)는 뺀다(PC 는 사진만 본다). */
    @GetMapping("/{orderNumber}")
    public ResponseEntity<?> one(@PathVariable String orderNumber, @RequestParam(defaultValue = "true") boolean drawing) {
        Order order = orderRepository.findByOrderNumber(orderNumber).orElse(null);
        return order == null ? notFound() : ResponseEntity.ok(view(order, drawing));
    }

    /** 견적 요청하기 / 요청 취소. */
    @PutMapping("/{orderNumber}/request")
    public ResponseEntity<?> request(@PathVariable String orderNumber, @RequestParam boolean on,
                                     @RequestParam(required = false) String by) {
        Order order = orderRepository.findByOrderNumber(orderNumber).orElse(null);
        if (order == null) return notFound();
        QuoteNote note = noteOf(order);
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
        List<ImageUploadValidator.Checked> checked = check(files);
        String json;
        try {
            JsonNode node = OM.readTree(drawing.getBytes());
            if (node == null || !node.path("pages").isObject()) throw new IllegalArgumentException("그림 정보가 올바르지 않습니다.");
            json = node.toString();
        } catch (JsonProcessingException e) {
            throw new IllegalArgumentException("그림 정보가 올바르지 않습니다.");
        }

        List<String> old;
        List<String> fresh = new ArrayList<>();
        try {
            upload(order, files, checked, fresh);
            QuoteNote note = noteOf(order); // 올리는 동안 바뀐 내용을 덮지 않게 다 올린 뒤에 읽는다
            old = urls(note.getImageUrls());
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

    /** 종이에 쓴 견적서를 찍어 올리기 — 예전 사진은 새 사진으로 바뀌고(저장된 뒤에 지움), 견적 요청은 풀린다. */
    @PostMapping("/{orderNumber}/photos")
    public ResponseEntity<?> replacePhotos(@PathVariable String orderNumber, @RequestParam(required = false) String by,
                                       @RequestParam("files") List<MultipartFile> files) throws IOException {
        Order order = orderRepository.findByOrderNumber(orderNumber).orElse(null);
        if (order == null) return notFound();
        if (files.isEmpty()) throw new IllegalArgumentException("올릴 사진이 없습니다.");
        if (files.size() > MAX_PHOTOS) throw new IllegalArgumentException("견적서 사진은 10장까지 올릴 수 있습니다.");
        List<ImageUploadValidator.Checked> checked = check(files);
        List<String> old;
        List<String> fresh = new ArrayList<>();
        try {
            upload(order, files, checked, fresh);
            QuoteNote note = noteOf(order);
            old = urls(note.getPhotoUrls());
            note.setPhotoUrls(OM.writeValueAsString(fresh));
            note.setWrittenBy(name(by));
            note.setWrittenAt(LocalDateTime.now());
            note.setRequested(false);
            repository.save(note);
        } catch (Exception e) {
            fresh.forEach(u -> deleteImage(order, u));
            log.warn("견적서 사진 올리기 실패 [{}]: {}", orderNumber, e.getMessage());
            return ResponseEntity.status(HttpStatus.BAD_GATEWAY).body(Map.of("message", "견적서 사진을 올리지 못했습니다."));
        }
        old.forEach(u -> deleteImage(order, u));
        return ResponseEntity.ok(view(order));
    }

    /** 잘못 올린 사진 지우기 — 남은 견적서가 하나도 없으면 '첨부됨' 표시도 뗀다. */
    @DeleteMapping("/{orderNumber}/photos")
    public ResponseEntity<?> deletePhoto(@PathVariable String orderNumber, @RequestParam String url) throws IOException {
        Order order = orderRepository.findByOrderNumber(orderNumber).orElse(null);
        QuoteNote note = order == null ? null : repository.findByOrderId(order.getId()).orElse(null);
        if (note == null) return notFound();
        List<String> photos = urls(note.getPhotoUrls());
        if (photos.remove(url)) {
            note.setPhotoUrls(OM.writeValueAsString(photos));
            clearWrittenIfEmpty(note);
            repository.save(note);
            deleteImage(order, url);
        }
        return ResponseEntity.ok(view(order));
    }

    /** 그린 견적서 지우기 — 다른 지시서에 잘못 썼을 때. 찍어 올린 사진은 그대로 둔다. */
    @DeleteMapping("/{orderNumber}/drawing")
    public ResponseEntity<?> deleteDrawing(@PathVariable String orderNumber) {
        Order order = orderRepository.findByOrderNumber(orderNumber).orElse(null);
        QuoteNote note = order == null ? null : repository.findByOrderId(order.getId()).orElse(null);
        if (note == null) return notFound();
        List<String> old = urls(note.getImageUrls());
        note.setImageUrls(null);
        note.setDrawingJson(null);
        clearWrittenIfEmpty(note);
        repository.save(note);
        old.forEach(u -> deleteImage(order, u));
        return ResponseEntity.ok(view(order));
    }

    private QuoteNote noteOf(Order order) {
        return repository.findByOrderId(order.getId())
                .orElseGet(() -> QuoteNote.builder().orderId(order.getId()).build());
    }

    private static void clearWrittenIfEmpty(QuoteNote note) {
        if (!urls(note.getImageUrls()).isEmpty() || !urls(note.getPhotoUrls()).isEmpty()) return;
        note.setWrittenBy(null);
        note.setWrittenAt(null);
    }

    private static List<ImageUploadValidator.Checked> check(List<MultipartFile> files) throws IOException {
        List<ImageUploadValidator.Checked> checked = new ArrayList<>();
        for (MultipartFile f : files) {
            if (f.getSize() > MAX_IMAGE_BYTES) throw new IllegalArgumentException("사진이 너무 큽니다(8MB 초과).");
            checked.add(ImageUploadValidator.check(f));
        }
        return checked;
    }

    /** 올라간 주소를 하나씩 done 에 넣는다 — 중간에 실패하면 부른 쪽이 done 을 지운다. */
    private void upload(Order order, List<MultipartFile> files, List<ImageUploadValidator.Checked> checked,
                        List<String> done) throws IOException {
        for (int i = 0; i < files.size(); i++) {
            String key = prefix(order) + UUID.randomUUID() + checked.get(i).extension();
            MultipartFile f = files.get(i);
            String type = checked.get(i).contentType();
            // 통째로 메모리에 올리지 않고 임시 파일에서 흘려보낸다. 재시도 때는 처음부터 다시 연다.
            s3Client.putObject(PutObjectRequest.builder().bucket(bucket).key(key).contentType(type).build(),
                    RequestBody.fromContentProvider(() -> open(f), f.getSize(), type));
            done.add(base() + key);
        }
    }

    private static InputStream open(MultipartFile f) {
        try {
            return f.getInputStream();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private Map<String, Object> view(Order order) {
        return view(order, true);
    }

    private Map<String, Object> view(Order order, boolean withDrawing) {
        Map<String, Object> out = jdbcTemplate.queryForObject(CARD_SQL + "WHERE o.id = ?",
                (rs, i) -> card(rs, pendingNos()), order.getId());
        QuoteNote note = repository.findByOrderId(order.getId()).orElse(null);
        List<String> photos = urls(note == null ? null : note.getPhotoUrls());
        List<String> images = urls(note == null ? null : note.getImageUrls());
        images.addAll(photos);
        out.put("images", images); // 그린 견적서 → 찍어 올린 사진 순
        out.put("photos", photos);
        JsonNode drawing = null;
        try {
            if (withDrawing && note != null && note.getDrawingJson() != null) drawing = OM.readTree(note.getDrawingJson());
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

    private static List<String> urls(String json) {
        List<String> out = new ArrayList<>();
        if (json == null) return out;
        try {
            for (JsonNode n : OM.readTree(json)) out.add(n.asText());
        } catch (JsonProcessingException e) {
            log.warn("견적서 사진 주소 읽기 실패 [{}]", json);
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
