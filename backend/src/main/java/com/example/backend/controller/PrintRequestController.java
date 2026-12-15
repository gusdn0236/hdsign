package com.example.backend.controller;

import com.example.backend.entity.Order;
import com.example.backend.entity.PrintRequest;
import com.example.backend.repository.OrderRepository;
import com.example.backend.repository.PrintRequestRepository;
import com.example.backend.service.PrintRequestQueries;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.LocalDateTime;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * 지시서 인쇄 요청(사용자 2026-12-15).
 * <ol>
 *   <li>현장 프로그램·모바일 지시서 [인쇄 요청] → POST /api/public/worksheets/{no}/print-request</li>
 *   <li>사무실 워처가 몇 초마다 GET /api/admin/print-requests → 대기 중인 요청을 오른쪽 아래 팝업으로</li>
 *   <li>아무 PC 에서나 [인쇄하기] → POST /api/admin/print-requests/{id}/claim — 먼저 누른 PC 하나만 성공,
 *       나머지 PC 팝업은 다음 조회 때 사라짐</li>
 *   <li>요청한 화면은 GET /api/public/print-requests/{id} 를 몇 초마다 물어 '인쇄됐어요' 알림</li>
 * </ol>
 * 공개(무인증) 쪽은 요청 만들기·상태 보기·취소뿐 — 실제 인쇄는 사무실 사람이 눌러야 하므로
 * 공개라도 프린터를 마음대로 돌릴 수는 없다. 같은 지시서에 대기 중 요청이 있으면 새로 안 만들고 그걸 돌려줌.
 */
@Slf4j
@RestController
@RequiredArgsConstructor
public class PrintRequestController {

    /** 이 시간 넘게 아무도 안 누른 요청은 없는 걸로(만료) */
    static final int EXPIRE_HOURS = PrintRequestQueries.EXPIRE_HOURS;

    private final OrderRepository orderRepository;
    private final PrintRequestRepository printRequestRepository;
    private final JdbcTemplate jdbcTemplate;
    private final PrintRequestQueries printRequestQueries;
    private final com.example.backend.service.PrintPushNotifier printPushNotifier;

    // ── 공개: 현장·모바일 ─────────────────────────────────────────────

    @PostMapping("/api/public/worksheets/{orderNumber}/print-request")
    public ResponseEntity<?> request(@PathVariable String orderNumber,
                                     @RequestBody(required = false) Map<String, Object> body) {
        Order order = orderRepository.findByOrderNumber(orderNumber).orElse(null);
        if (order == null) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND)
                    .body(Map.of("message", "해당 작업지시서를 찾을 수 없습니다."));
        }
        if (isBlank(order.getWorksheetPdfUrl()) && isBlank(order.getWorksheetOriginalPdfUrl())) {
            return ResponseEntity.badRequest().body(Map.of("message", "이 지시서는 아직 PDF 가 없어 인쇄할 수 없습니다."));
        }
        LocalDateTime since = LocalDateTime.now().minusHours(EXPIRE_HOURS);
        var existing = printRequestRepository.findFirstByOrderIdAndStatusAndCreatedAtAfterOrderByIdDesc(
                order.getId(), PrintRequest.PENDING, since);
        int copies = copiesOf(body);
        if (existing.isPresent()) {
            // 대기 중에 다시 보내면 장수만 새로 고른 걸로
            PrintRequest ex = existing.get();
            if (body != null && body.get("copies") != null && copiesOf(ex) != copies) {
                jdbcTemplate.update("UPDATE print_requests SET copies = ? WHERE id = ? AND status = ?",
                        copies, ex.getId(), PrintRequest.PENDING);
                ex.setCopies(copies);
            }
            Map<String, Object> m = toStatus(ex);
            m.put("alreadyPending", true);
            return ResponseEntity.ok(m);
        }
        String requester = str(body, "requester", 50);
        String source = "FIELD".equalsIgnoreCase(str(body, "source", 10)) ? "FIELD" : "MOBILE";
        PrintRequest pr = printRequestRepository.save(PrintRequest.builder()
                .orderId(order.getId())
                .orderNumber(order.getOrderNumber())
                .requester(requester == null ? "현장" : requester)
                .source(source)
                .pushEndpoint(str(body, "pushEndpoint", 500))
                .copies(copies)
                .status(PrintRequest.PENDING)
                .build());
        log.info("인쇄 요청 [{}] by {} ({})", orderNumber, pr.getRequester(), source);
        Map<String, Object> m = toStatus(pr);
        m.put("alreadyPending", false);
        return ResponseEntity.ok(m);
    }

    @GetMapping("/api/public/print-requests/{id}")
    public ResponseEntity<?> status(@PathVariable Long id) {
        return printRequestRepository.findById(id)
                .<ResponseEntity<?>>map(pr -> ResponseEntity.ok(toStatus(pr)))
                .orElseGet(() -> ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("message", "요청을 찾을 수 없습니다.")));
    }

    /** 잘못 누른 요청 취소 — 아직 아무도 인쇄 안 했을 때만. */
    @PostMapping("/api/public/print-requests/{id}/cancel")
    public ResponseEntity<?> cancel(@PathVariable Long id) {
        int n = jdbcTemplate.update(
                "UPDATE print_requests SET status = ? WHERE id = ? AND status = ?",
                PrintRequest.CANCELED, id, PrintRequest.PENDING);
        PrintRequest pr = printRequestRepository.findById(id).orElse(null);
        if (pr == null) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("message", "요청을 찾을 수 없습니다."));
        }
        Map<String, Object> m = toStatus(pr);
        m.put("canceled", n == 1);
        return ResponseEntity.ok(m);
    }

    // ── 관리자: 사무실 워처 ─────────────────────────────────────────────

    /** 대기 중 요청 + 처리된 것 — 워처는 보통 '작업 완료' 조회에 얹어 받음(요청 수 안 늘게). 이건 단독 확인용. */
    @GetMapping("/api/admin/print-requests")
    public ResponseEntity<Map<String, Object>> list(@RequestParam(required = false) Long handledAfter) {
        return ResponseEntity.ok(printRequestQueries.snapshot(handledAfter));
    }

    /** [인쇄하기] — 먼저 누른 PC 하나만 성공. 성공하면 인쇄할 PDF 주소를 같이 준다. */
    @PostMapping("/api/admin/print-requests/{id}/claim")
    public ResponseEntity<?> claim(@PathVariable Long id, @RequestBody(required = false) Map<String, Object> body) {
        String pc = str(body, "pc", 100);
        int n = jdbcTemplate.update(
                "UPDATE print_requests SET status = ?, printed_by = ?, printed_at = ? "
                        + "WHERE id = ? AND status = ? AND created_at >= ?",
                PrintRequest.PRINTED, pc == null ? "사무실 PC" : pc, LocalDateTime.now(),
                id, PrintRequest.PENDING, LocalDateTime.now().minusHours(EXPIRE_HOURS));
        PrintRequest pr = printRequestRepository.findById(id).orElse(null);
        if (pr == null) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("message", "요청을 찾을 수 없습니다."));
        }
        Map<String, Object> m = toStatus(pr);
        m.put("claimed", n == 1);
        if (n == 1) {
            Order o = orderRepository.findById(pr.getOrderId()).orElse(null);
            // 종이 인쇄는 원본(평탄화 전)이 더 선명 — 있으면 원본, 없으면 웹용
            m.put("pdfUrl", o == null ? null
                    : (!isBlank(o.getWorksheetOriginalPdfUrl()) ? o.getWorksheetOriginalPdfUrl() : o.getWorksheetPdfUrl()));
            log.info("인쇄 요청 처리 [{}] by {}", pr.getOrderNumber(), pr.getPrintedBy());
            // 요청한 휴대폰에 '인쇄 완료 — 가져가세요' 푸시(지시서 변경 알림과 같은 길). 실패해도 인쇄는 그대로.
            String company = o != null && o.getClient() != null ? o.getClient().getCompanyName() : null;
            printPushNotifier.notifyPrinted(pr, company);
        }
        return ResponseEntity.ok(m);
    }

    /** 워처 우클릭 [요청 삭제하기] — 모든 PC 팝업이 사라지고 요청자에겐 '사무실에서 요청을 거절했어요'. */
    @PostMapping("/api/admin/print-requests/{id}/dismiss")
    public ResponseEntity<?> dismiss(@PathVariable Long id, @RequestBody(required = false) Map<String, Object> body) {
        String pc = str(body, "pc", 100);
        int n = jdbcTemplate.update(
                "UPDATE print_requests SET status = ?, printed_by = ?, printed_at = ? WHERE id = ? AND status = ?",
                PrintRequest.DISMISSED, pc == null ? "사무실 PC" : pc, LocalDateTime.now(), id, PrintRequest.PENDING);
        PrintRequest pr = printRequestRepository.findById(id).orElse(null);
        if (pr == null) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("message", "요청을 찾을 수 없습니다."));
        }
        Map<String, Object> m = toStatus(pr);
        m.put("dismissed", n == 1);
        if (n == 1) log.info("인쇄 요청 삭제(거절) [{}] by {}", pr.getOrderNumber(), pr.getPrintedBy());
        return ResponseEntity.ok(m);
    }

    /** 인쇄 실패(프린터 없음·PDF 못 받음) — 다시 대기로 돌려 다른 PC 가 누를 수 있게. */
    @PostMapping("/api/admin/print-requests/{id}/release")
    public ResponseEntity<?> release(@PathVariable Long id) {
        int n = jdbcTemplate.update(
                "UPDATE print_requests SET status = ?, printed_by = NULL, printed_at = NULL WHERE id = ? AND status = ?",
                PrintRequest.PENDING, id, PrintRequest.PRINTED);
        return ResponseEntity.ok(Map.of("released", n == 1));
    }

    // ── 공통 ──

    private static Map<String, Object> toStatus(PrintRequest pr) {
        Map<String, Object> m = new LinkedHashMap<>();
        String st = pr.getStatus();
        if (PrintRequest.PENDING.equals(st) && pr.getCreatedAt() != null
                && pr.getCreatedAt().isBefore(LocalDateTime.now().minusHours(EXPIRE_HOURS))) {
            st = "EXPIRED";
        }
        m.put("id", pr.getId());
        m.put("orderNumber", pr.getOrderNumber());
        m.put("status", st);
        m.put("copies", copiesOf(pr));
        m.put("printedBy", pr.getPrintedBy());
        m.put("printedAt", pr.getPrintedAt() != null ? pr.getPrintedAt().toString() : null);
        m.put("createdAt", pr.getCreatedAt() != null ? pr.getCreatedAt().toString() : null);
        return m;
    }

    private static String str(Map<String, Object> body, String key, int max) {
        if (body == null || !(body.get(key) instanceof String s)) return null;
        String t = s.trim();
        if (t.isEmpty()) return null;
        return t.length() > max ? t.substring(0, max) : t;
    }

    static final int MAX_COPIES = 10;

    private static int copiesOf(Map<String, Object> body) {
        if (body == null) return 1;
        Object v = body.get("copies");
        int n = 1;
        if (v instanceof Number num) n = num.intValue();
        else if (v instanceof String s) {
            try { n = Integer.parseInt(s.trim()); } catch (NumberFormatException ignore) { n = 1; }
        }
        return Math.max(1, Math.min(MAX_COPIES, n));
    }

    private static int copiesOf(PrintRequest pr) {
        return pr.getCopies() == null ? 1 : Math.max(1, Math.min(MAX_COPIES, pr.getCopies()));
    }

    private static boolean isBlank(String s) {
        return s == null || s.isBlank();
    }
}
