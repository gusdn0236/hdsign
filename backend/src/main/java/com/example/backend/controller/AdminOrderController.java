package com.example.backend.controller;

import com.example.backend.dto.OrderDto;
import com.example.backend.entity.AutoQuoteEstimate;
import com.example.backend.entity.ClientUser;
import com.example.backend.entity.Order;
import com.example.backend.entity.OrderFile;
import com.example.backend.repository.AutoQuoteEstimateRepository;
import com.example.backend.repository.OrderRepository;
import com.example.backend.service.ClientService;
import com.example.backend.service.OrderArchiveService;
import com.example.backend.service.StorageUsageService;
import com.example.backend.service.WorksheetFlattenService;
import com.example.backend.service.WorksheetThumbnailService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.domain.PageRequest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.DeleteObjectRequest;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;
// software.amazon.awssdk.core.sync.RequestBody 는 명시 임포트하지 않음 — Spring 의
// @RequestBody (org.springframework.web.bind.annotation.*) 와 클래스명 충돌해서
// 같은 파일 내 다른 핸들러의 @RequestBody 가 깨진다. 본문에서 FQN 으로 사용.

import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

@Slf4j
@RestController
@RequestMapping("/api/admin/orders")
@RequiredArgsConstructor
public class AdminOrderController {

    private final OrderRepository orderRepository;
    private final AutoQuoteEstimateRepository estimateRepository;
    private final com.example.backend.service.StatementSearchService statementSearchService;
    private final ClientService clientService;
    private final S3Client s3Client;
    private final WorksheetThumbnailService thumbnailService;
    private final WorksheetFlattenService flattenService;
    private final OrderArchiveService orderArchiveService;
    private final StorageUsageService storageUsageService;
    private final JdbcTemplate jdbcTemplate;
    private final com.example.backend.service.EasyformLinkService easyformLinkService;
    private final com.example.backend.repository.CompletionWatchRepository completionWatchRepository;
    private final com.example.backend.service.PrintRequestQueries printRequestQueries;
    private final com.example.backend.service.WorksheetPushNotifier worksheetPushNotifier;

    // 명세서 작성 잠금 TTL — 마지막 하트비트로부터 이 시간이 지나면 stale(자동 만료)로 본다.
    // 프론트 하트비트 주기(25초)보다 충분히 길게 잡아 비트 한두 번 빠져도 잠금이 안 끊기게.
    private static final long STATEMENT_LOCK_TTL_SECONDS = 90;

    @Value("${r2.bucket}")
    private String bucket;

    @Value("${r2.public-url}")
    private String publicUrl;

    // (보안 2026-12-17) 일회용 UTC→KST 일괄 보정 endpoint 제거 — 두 번 호출되면 전 테이블 시각이 +18h 되는 위험.

    // 관리자 대리 발주 — 메일/전화로 들어온 거래처 발주를 관리자가 직접 등록.
    // 거래처 로그인을 거치지 않고 clientId 만으로 동일한 발주 흐름을 태운다.
    // 납기/배송은 이 단계에서 선택 — 일러스트를 열어보지 않고 빠르게 등록한 뒤
    // 인쇄 매칭 다이얼로그에서 통화 후 확정해 채운다.
    @PostMapping("/proxy")
    public ResponseEntity<OrderDto.Response> proxyOrder(
            @RequestParam Long clientId,
            @RequestParam(required = false) String title,
            @RequestParam(required = false) String additionalItems,
            @RequestParam(required = false) String note,
            @RequestParam(required = false) String dueDate,
            @RequestParam(required = false) String dueTime,
            @RequestParam(required = false) String deliveryMethod,
            @RequestParam(required = false) String deliveryAddress,
            @RequestParam(required = false) List<MultipartFile> files
    ) {
        return ResponseEntity.ok(
                clientService.submitOrderByClientId(
                        clientId, title, additionalItems, note,
                        dueDate, dueTime, deliveryMethod, deliveryAddress, files
                )
        );
    }

    // 수동 작성 지시서용 — FlexSign 에 이미 그려놓은 지시서에 QR + 주문번호만 덧붙여
    // PDF24 로 웹에 등록하기 위한 빈 주문. 거래처는 필수, 제목/납기/배송은 워처
    // [신규 작성] 폼에서 같이 받아 채워둔다(미입력은 null 유지).
    @PostMapping("/qr-only")
    public ResponseEntity<OrderDto.Response> createQrOnlyOrder(
            @RequestParam Long clientId,
            @RequestParam(required = false) String title,
            @RequestParam(required = false) String dueDate,
            @RequestParam(required = false) String deliveryMethod,
            @RequestParam(required = false) String deliveryAddress
    ) {
        return ResponseEntity.ok(clientService.createQrOnlyOrder(
                clientId, title, dueDate, deliveryMethod, deliveryAddress));
    }

    // 전체 작업 목록 조회 (휴지통 제외, 최신순)
    @GetMapping
    public ResponseEntity<List<OrderDto.Response>> getAllOrders() {
        List<Order> all = orderRepository.findByDeletedAtIsNullOrderByCreatedAtDesc();
        // 데모(둘러보기) = 예시 지시서('데모-')만. 실제 지시서는 절대 내보내지 않는다.
        // 실제 관리자 = 예시 지시서 숨김(2026-12-18 사용자: 발주 관리에 예시 카드 안 보이게).
        boolean demo = com.example.backend.security.DemoContext.isDemo();
        all = all.stream().filter(o -> demo == com.example.backend.security.DemoAccess.isDemoOrder(o)).toList();
        return ResponseEntity.ok(toResponsesWithEstimates(all));
    }

    // 워처 '작업 완료 알림' — 직원이 휴대폰 [작업완료]·QR 로 완료하면 사무실 워처가 몇 초마다 이걸 물어
    // 오른쪽 위 팝업 + 완료 목록에 쌓는다. 전체 주문 목록(무거움) 대신 완료 기록만 가볍게.
    //  - afterId 없음: 기준점만 {lastId} (처음 켤 때 옛 완료가 한꺼번에 쏟아지지 않게)
    //  - afterId=N  : 그 뒤 새 완료 {lastId, items:[{id,worker,completedAt,orderId,orderNumber,clientCompanyName,title,dueDate}]} (최대 50)
    @GetMapping("/worker-completions/recent")
    public ResponseEntity<Map<String, Object>> recentWorkerCompletions(@RequestParam(required = false) Long afterId) {
        // 비용: 워처가 PC마다 몇 초 간격으로 부르므로 평소(afterId 있음)엔 쿼리 1번·작은 응답만. 엔티티 안 읽고 캐시도 안 둠(메모리 안 잡음).
        Map<String, Object> body = new HashMap<>();
        if (afterId == null) {
            body.put("lastId", jdbcTemplate.queryForObject(
                    "SELECT COALESCE(MAX(id), 0) FROM worker_completions", Long.class));
            body.put("items", List.of());
            return ResponseEntity.ok(body);
        }
        List<Map<String, Object>> items = jdbcTemplate.query(
                "SELECT wc.id, wc.worker, wc.completed_at, o.id AS order_id, o.order_number, o.title, o.due_date, "
                        + "c.company_name FROM worker_completions wc "
                        + "JOIN orders o ON o.id = wc.order_id "
                        + "LEFT JOIN client_users c ON c.id = o.client_id "
                        + "WHERE wc.id > ? ORDER BY wc.id ASC LIMIT 50",
                (rs, i) -> {
                    Map<String, Object> m = new LinkedHashMap<>();
                    m.put("id", rs.getLong("id"));
                    m.put("worker", rs.getString("worker"));
                    java.sql.Timestamp ts = rs.getTimestamp("completed_at");
                    m.put("completedAt", ts != null ? ts.toLocalDateTime().toString() : null);
                    m.put("orderId", rs.getLong("order_id"));
                    m.put("orderNumber", rs.getString("order_number"));
                    m.put("title", rs.getString("title"));
                    java.sql.Date d = rs.getDate("due_date");
                    m.put("dueDate", d != null ? d.toLocalDate().toString() : null);
                    m.put("clientCompanyName", rs.getString("company_name"));
                    return m;
                },
                afterId);
        long last = afterId;
        for (Map<String, Object> m : items) last = Math.max(last, (Long) m.get("id"));
        body.put("lastId", last);
        body.put("items", items);
        return ResponseEntity.ok(body);
    }

    // 워처 '작업 완료' 알림 v2 — 완료(DONE) + 완료취소(UNDO) 기록. 응답 모양은 위 recent 와 같고 type 만 추가.
    // 위 /worker-completions/recent 는 아직 업데이트 안 한 워처용으로 남겨 둠.
    @GetMapping("/worker-completion-events/recent")
    public ResponseEntity<Map<String, Object>> recentWorkerCompletionEvents(
            @RequestParam(required = false) Long afterId,
            // 인쇄 요청(2026-12-15) — 워처가 같은 조회에 얹어 받음(HTTP 요청 수 안 늘리게). 옛 워처는 안 보내서 영향 없음.
            @RequestParam(required = false, defaultValue = "false") boolean print,
            @RequestParam(required = false) Long printAfter) {
        Map<String, Object> body = new HashMap<>();
        if (print) {
            body.put("print", printRequestQueries.snapshot(printAfter));
        }
        if (afterId == null) {
            body.put("lastId", jdbcTemplate.queryForObject(
                    "SELECT COALESCE(MAX(id), 0) FROM worker_completion_events", Long.class));
            body.put("items", List.of());
            return ResponseEntity.ok(body);
        }
        List<Map<String, Object>> items = jdbcTemplate.query(
                "SELECT e.id, e.worker, e.type, e.created_at, e.order_id, o.order_number, o.title, o.due_date, "
                        + "c.company_name FROM worker_completion_events e "
                        + "LEFT JOIN orders o ON o.id = e.order_id "
                        + "LEFT JOIN client_users c ON c.id = o.client_id "
                        + "WHERE e.id > ? ORDER BY e.id ASC LIMIT 50",
                (rs, i) -> {
                    Map<String, Object> m = new LinkedHashMap<>();
                    m.put("id", rs.getLong("id"));
                    m.put("type", rs.getString("type"));
                    m.put("worker", rs.getString("worker"));
                    java.sql.Timestamp ts = rs.getTimestamp("created_at");
                    m.put("completedAt", ts != null ? ts.toLocalDateTime().toString() : null);
                    m.put("orderId", rs.getLong("order_id"));
                    m.put("orderNumber", rs.getString("order_number"));
                    m.put("title", rs.getString("title"));
                    java.sql.Date d = rs.getDate("due_date");
                    m.put("dueDate", d != null ? d.toLocalDate().toString() : null);
                    m.put("clientCompanyName", rs.getString("company_name"));
                    return m;
                },
                afterId);
        // 웹 작업현황에서 "완료되면 알려줘" 신청한 부서가 이 완료로 울렸으면 표시 → 워처가 눈에 띄는 팝업(2026-12-16)
        if (!items.isEmpty()) {
            try {
                List<Long> ids = items.stream().map(m -> (Long) m.get("id")).toList();
                Map<Long, List<String>> hits = new HashMap<>();
                for (com.example.backend.entity.CompletionWatch w : completionWatchRepository.findByEndpointAndFiredEventIdIn(
                        com.example.backend.entity.CompletionWatch.OFFICE, ids)) {
                    hits.computeIfAbsent(w.getFiredEventId(), x -> new java.util.ArrayList<>()).add(w.getDeptLabel());
                }
                for (Map<String, Object> m : items) {
                    List<String> depts = hits.get((Long) m.get("id"));
                    if (depts != null) m.put("watchedDepts", depts);
                }
            } catch (Exception e) {
                log.warn("완료 알림 신청 표시 실패: {}", e.getMessage());
            }
        }
        long last = afterId;
        for (Map<String, Object> m : items) last = Math.max(last, (Long) m.get("id"));
        body.put("lastId", last);
        body.put("items", items);
        return ResponseEntity.ok(body);
    }

    // 작업완료(휴지통) 목록 — 보관 3년(CompletedOrderWindow.RETENTION_DAYS) 후 자동 완전삭제.
    // 30일 창 단위로 나눠 내려준다(화면 무거움 방지).
    //  - page 없음: 최근 30일 배열(옛 클라이언트 호환).
    //  - page=N   : {items, page, hasMore, nextPage, total, windowDays, retentionDays}
    @GetMapping("/trash")
    public ResponseEntity<?> getTrash(@RequestParam(required = false) Integer page) {
        int p = com.example.backend.service.CompletedOrderWindow.clampPage(page);
        java.time.LocalDateTime[] r = com.example.backend.service.CompletedOrderWindow.range(p);
        List<OrderDto.Response> items = toResponsesWithEstimates(
                orderRepository.findByDeletedAtGreaterThanEqualAndDeletedAtLessThanOrderByDeletedAtDesc(r[0], r[1]));
        if (page == null) return ResponseEntity.ok(items);
        boolean hasMore = orderRepository.existsByDeletedAtLessThan(r[0]);
        Map<String, Object> body = new HashMap<>();
        body.put("items", items);
        body.put("page", p);
        body.put("hasMore", hasMore);
        body.put("nextPage", hasMore ? p + 1 : null);
        body.put("total", orderRepository.countByDeletedAtIsNotNull());
        body.put("windowDays", com.example.backend.service.CompletedOrderWindow.WINDOW_DAYS);
        body.put("retentionDays", com.example.backend.service.CompletedOrderWindow.RETENTION_DAYS);
        return ResponseEntity.ok(body);
    }

    // 명세서 검색 — 명세서 탭. 저장된 명세서의 '같은 행'에서 품목코드·규격(가로세로 뒤집힘 허용)·품목 텍스트가
    // 모두 맞는 지시서 카드를 3년 보관분 전체(작업중+작업완료)에서 찾는다. 최신 저장순, 최대 300건.
    // client(여러 개, OR·부분일치)·requestType 도 DB 에서 같이 거른다(상한이 다른 거래처로 차지 않게).
    // 응답: {items:[주문카드...], matches:{orderId:[{품목코드,품목,규격,수량,단가}...]}, truncated}
    @GetMapping("/statement-search")
    public ResponseEntity<?> searchStatements(
            @RequestParam(required = false) List<String> code,
            @RequestParam(required = false) List<String> spec,
            @RequestParam(required = false) List<String> text,
            @RequestParam(required = false) List<String> client,
            @RequestParam(required = false) String requestType,
            @RequestParam(required = false) List<String> order,
            @RequestParam(required = false, defaultValue = "false") boolean textOr
    ) {
        long t0 = System.currentTimeMillis();
        List<String> os = com.example.backend.service.StatementSearchService.normOrderNos(order);
        boolean noRowTerms = (code == null || code.isEmpty()) && (spec == null || spec.isEmpty()) && (text == null || text.isEmpty());
        if (!os.isEmpty() && noRowTerms) {
            // 주문번호(+거래처)만 — 명세서 유무와 상관없이 그 번호의 지시서 카드(3년 보관분 전체).
            List<String> cl = client == null ? List.of() : client.stream()
                    .filter(c -> c != null && !c.isBlank()).map(c -> c.trim().toUpperCase(java.util.Locale.ROOT)).toList();
            Map<Long, Order> found = new LinkedHashMap<>();
            for (String part : os) {
                for (Order o : orderRepository.findTop300ByOrderNumberContainingOrderByCreatedAtDesc(part)) {
                    if (requestType != null && !requestType.isBlank()
                            && (o.getRequestType() == null || !o.getRequestType().name().equals(requestType.trim()))) continue;
                    if (!cl.isEmpty()) {
                        String name = o.getClient() == null || o.getClient().getCompanyName() == null
                                ? "" : o.getClient().getCompanyName().toUpperCase(java.util.Locale.ROOT);
                        if (cl.stream().noneMatch(name::contains)) continue;
                    }
                    found.putIfAbsent(o.getId(), o);
                }
            }
            List<Order> list = new ArrayList<>(found.values());
            list.sort((a, b) -> {
                if (a.getCreatedAt() == null || b.getCreatedAt() == null) return 0;
                return b.getCreatedAt().compareTo(a.getCreatedAt());
            });
            boolean trunc = list.size() > 300;
            if (trunc) list = new ArrayList<>(list.subList(0, 300));
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("items", toResponsesWithEstimates(list));
            body.put("matches", new LinkedHashMap<>());
            body.put("truncated", trunc);
            body.put("tookMs", System.currentTimeMillis() - t0);
            return ResponseEntity.ok(body);
        }
        com.example.backend.service.StatementSearchService.Result r =
                statementSearchService.search(code, spec, text, client, requestType, os, textOr);
        List<Long> ids = r.matches().stream().map(com.example.backend.service.StatementSearchService.Match::orderId).toList();
        Map<Long, Order> byId = new HashMap<>();
        if (!ids.isEmpty()) for (Order o : orderRepository.findByIdIn(ids)) byId.put(o.getId(), o);
        List<Order> ordered = new ArrayList<>();
        Map<String, Object> matches = new LinkedHashMap<>();
        for (com.example.backend.service.StatementSearchService.Match m : r.matches()) {
            Order o = byId.get(m.orderId());
            if (o == null) continue; // 보관기간 지나 지시서가 정리된 명세서 — 카드 없음
            ordered.add(o);
            matches.put(String.valueOf(m.orderId()), m.rows());
        }
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("items", toResponsesWithEstimates(ordered));
        body.put("matches", matches);
        body.put("truncated", r.truncated());
        body.put("tookMs", System.currentTimeMillis() - t0);
        return ResponseEntity.ok(body);
    }

    // 주문 목록 → 응답 변환 + 자동견적 명세서(estimate) 배지 플래그 enrich.
    // 목록의 order_id 들로 estimate 를 한 번에 배치 조회해 N+1 을 피한다.
    private List<OrderDto.Response> toResponsesWithEstimates(List<Order> orders) {
        if (orders.isEmpty()) return List.of();
        List<Long> ids = orders.stream().map(Order::getId).toList();
        Map<Long, AutoQuoteEstimate> byOrderId = new HashMap<>();
        for (AutoQuoteEstimate est : estimateRepository.findByOrderIdIn(ids)) {
            byOrderId.put(est.getOrderId(), est);
        }
        return orders.stream()
                .map(o -> OrderDto.toResponse(o, byOrderId.get(o.getId())))
                .toList();
    }

    // 주문 단건 조회 — 자동견적 명세서작성 화면(/admin/autoquote?order=id)이 지시서 이미지·거래처
    // 컨텍스트 + 명세서 배지 플래그를 얻는 데 사용. (목록 전체를 받지 않도록 단건 제공.)
    @GetMapping("/{id}")
    public ResponseEntity<OrderDto.Response> getOne(@PathVariable Long id) {
        Order order = orderRepository.findById(id)
                .orElseThrow(() -> new RuntimeException("작업을 찾을 수 없습니다."));
        if (com.example.backend.security.DemoContext.isDemo()
                && !com.example.backend.security.DemoAccess.isDemoOrder(order)) {
            return ResponseEntity.notFound().build();
        }
        AutoQuoteEstimate est = estimateRepository.findByOrderId(id).orElse(null);
        return ResponseEntity.ok(OrderDto.toResponse(order, est));
    }

    // 관리자가 모달을 열면 "본 시각" 갱신 → 행 배지(신규 사진/지시서 변경) 클리어.
    // 멱등 — 여러 번 호출해도 동일.
    @PutMapping("/{id}/viewed")
    public ResponseEntity<OrderDto.Response> markViewed(@PathVariable Long id) {
        Order order = orderRepository.findById(id)
                .orElseThrow(() -> new RuntimeException("작업을 찾을 수 없습니다."));
        order.setAdminViewedAt(LocalDateTime.now());
        return ResponseEntity.ok(OrderDto.toResponse(orderRepository.save(order)));
    }

    // ===== 명세서 작성 잠금(소프트 락) — 동시 중복작성 방지 =====
    // 관리자 계정을 여러 PC 가 '공유' 로그인하므로 username 으로는 PC 를 구분할 수 없다. 그래서
    // 소유자 식별(editorId)과 표시이름(editorName)을 모두 클라이언트(각 PC 의 localStorage)가 보낸다.
    // 명세서 모달을 열면 acquire 로 "이 PC 가 작성중" 표시 → 모달 열린 동안 하트비트로 갱신 → 닫으면 release.
    // 소프트 락이라 남이 잡고 있어도 강제로 빼앗아 열 수는 있다(중복작성은 카드 배지로 경고).

    /** 명세서 작성 잠금 획득/갱신(하트비트). body = { editorId, editorName }. editorId 는 PC별 고유값. */
    @PostMapping("/{id}/statement-lock")
    public ResponseEntity<?> acquireStatementLock(
            @PathVariable Long id,
            @RequestBody(required = false) Map<String, Object> reqBody
    ) {
        Order order = orderRepository.findById(id)
                .orElseThrow(() -> new RuntimeException("작업을 찾을 수 없습니다."));
        String editorId = reqBody != null && reqBody.get("editorId") instanceof String s ? s.trim() : "";
        String editorName = reqBody != null && reqBody.get("editorName") instanceof String s ? s.trim() : "";
        if (editorId.isBlank()) {
            return ResponseEntity.badRequest().body(Map.of("message", "editorId 가 필요합니다."));
        }
        if (editorName.isBlank()) editorName = "이름 미설정";
        if (editorName.length() > 30) editorName = editorName.substring(0, 30);
        LocalDateTime now = LocalDateTime.now();

        // 직전 소유자가 '이 PC 가 아니고' 아직 신선(TTL 이내)하면, 빼앗기 전에 그 이름을 알려준다.
        String previousHolderName = null;
        if (order.getStatementEditingBy() != null
                && !order.getStatementEditingBy().equals(editorId)
                && order.getStatementEditingAt() != null
                && order.getStatementEditingAt().isAfter(now.minusSeconds(STATEMENT_LOCK_TTL_SECONDS))) {
            previousHolderName = order.getStatementEditingName() != null
                    ? order.getStatementEditingName() : "다른 PC";
        }

        order.setStatementEditingBy(editorId);
        order.setStatementEditingName(editorName);
        order.setStatementEditingAt(now);
        orderRepository.save(order);

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("editingBy", editorId);
        body.put("editingName", editorName);
        body.put("editingAt", now.toString());
        body.put("previousHolderName", previousHolderName); // null 이면 비어있었거나 이 PC 가 갱신
        return ResponseEntity.ok(body);
    }

    /** 명세서 작성 잠금 해제 — 이 PC(editorId)가 잡은 잠금(또는 이미 비어있음)만 해제. 남의 잠금은 안 건드림. */
    @DeleteMapping("/{id}/statement-lock")
    public ResponseEntity<?> releaseStatementLock(
            @PathVariable Long id,
            @RequestParam(required = false) String editorId
    ) {
        Order order = orderRepository.findById(id)
                .orElseThrow(() -> new RuntimeException("작업을 찾을 수 없습니다."));
        if (order.getStatementEditingBy() == null
                || (editorId != null && order.getStatementEditingBy().equals(editorId.trim()))) {
            order.setStatementEditingBy(null);
            order.setStatementEditingName(null);
            order.setStatementEditingAt(null);
            orderRepository.save(order);
        }
        return ResponseEntity.noContent().build();
    }

    // ===== 자동견적 명세서(estimate) — slice-12 (ADDITIVE) =====
    // 주문 상세모달 "명세서작성" → /admin/autoquote 에서 작성한 명세서를 주문당 1건 저장/조회.
    // 작업중/작업완료 공용. 명세서 본문(grid 등)은 JSON 그대로 보관한다.

    // 명세서 저장(upsert) — 주문당 1건. body = 명세서 JSON(grid + 메타) 전체.
    // editorName(쿼리) = 이 PC 작성자 이름. 매 저장마다 덮어써, 마지막 작성자가 배지에 뜬다.
    @PutMapping("/{id}/estimate")
    public ResponseEntity<?> putEstimate(
            @PathVariable Long id,
            @RequestParam(required = false) String editorName,
            @RequestParam(required = false) Boolean review,
            @RequestBody(required = false) JsonNode body
    ) {
        Order requested = orderRepository.findById(id)
                .orElseThrow(() -> new RuntimeException("작업을 찾을 수 없습니다."));
        if (body == null || body.isNull() || !body.isObject()) {
            return ResponseEntity.badRequest().body(Map.of("message", "명세서 본문이 비어 있습니다."));
        }
        // 합친 명세서(여러 주문이 1장 공유)의 '딸린 주문'에서 저장하면 대표 주문의 명세서에 저장한다.
        Order order = requested;
        AutoQuoteEstimate own = estimateRepository.findByOrderId(requested.getId()).orElse(null);
        Long target = sharedTarget(own);
        if (target != null) {
            Order primary = orderRepository.findById(target).orElse(null);
            if (primary != null) order = primary;
        }
        final Order owner = order;
        AutoQuoteEstimate est = estimateRepository.findByOrderId(owner.getId())
                .orElseGet(() -> AutoQuoteEstimate.builder().orderId(owner.getId()).build());
        // 화면은 grid·total·refPhotos 만 보낸다 → 합치기 정보(linkedOrders·easyformSync)는 이전 저장본 것을 유지.
        preserveKeys(est.getGridJson(), (com.fasterxml.jackson.databind.node.ObjectNode) body,
                "linkedOrders", "easyformSync");
        // 참고사진 — 이전 저장본엔 있었는데 이번엔 빠진 사진은 R2 에서 지운다(고아 방지).
        // (refPhotos 필드를 안 보내는 옛 화면이 저장해도 사진이 지워지지 않게 — 필드가 있을 때만 비교)
        if (est.getGridJson() != null && body.has("refPhotos")) {
            List<String> keep = refPhotoUrls(body);
            for (String old : refPhotoUrls(est.getGridJson())) {
                if (!keep.contains(old)) deleteRefPhoto(order, old);
            }
        }
        est.setGridJson(body.toString());
        est.setSavedAt(LocalDateTime.now());
        est.setEditorName(normalizeEditorName(editorName));
        // [확인요청] 켜고 저장(review=true)일 때만 켬. 일반 저장은 그대로 둠 — 끄기는 [확인요청] 토글 또는
        // 이지폼 → 홈페이지 저장(easyform-sync)에서(사용자 2026-11-26)
        if (Boolean.TRUE.equals(review)) est.setReviewRequested(Boolean.TRUE);
        return ResponseEntity.ok(estimateResponse(estimateRepository.save(est)));
    }

    /** [확인요청] 붙였다 떼기(사용자 2026-11-26) — 명세서 내용은 안 건드림. 명세서가 없으면 404(화면이 먼저 임시저장). */
    @PutMapping("/{id}/estimate/review")
    public ResponseEntity<?> setEstimateReview(@PathVariable Long id, @RequestParam boolean on) {
        AutoQuoteEstimate est = estimateRepository.findByOrderId(id).orElse(null);
        if (est == null) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND)
                    .body(Map.of("error", "estimate_not_found", "message", "먼저 명세서를 저장해야 합니다."));
        }
        est.setReviewRequested(on ? Boolean.TRUE : null);
        estimateRepository.save(est);
        return ResponseEntity.ok(Map.of("orderId", id, "reviewRequested", on));
    }

    /** 작성자 표시이름 정리 — 공백 trim, 비면 null, 최대 30자. */
    private static String normalizeEditorName(String raw) {
        if (raw == null) return null;
        String t = raw.trim();
        if (t.isEmpty()) return null;
        return t.length() > 30 ? t.substring(0, 30) : t;
    }

    // 명세서 임시저장 삭제 — 행을 전부 비운 채 임시저장하면 프론트가 호출해 '임시저장' 라벨을 뗀다
    // (원래 아무것도 없는 상태로 복귀). estimate 행을 지우면 목록 enrich 에서 hasEstimate=false 가 된다.
    // 없으면 멱등하게 ok(이미 비어 있음).
    @DeleteMapping("/{id}/estimate")
    public ResponseEntity<?> deleteEstimate(@PathVariable Long id) {
        estimateRepository.findByOrderId(id).ifPresent(est -> {
            // 딸린 주문(공유 포인터)이면 연결만 끊는다 — 대표 주문의 합친 명세서는 그대로.
            if (sharedTarget(est) != null) {
                estimateRepository.delete(est);
                return;
            }
            // 대표 주문이면 딸린 주문들의 포인터도 같이 지운다(가리킬 곳이 없어지므로).
            for (Long other : linkedOrderIds(est.getGridJson())) {
                if (other.equals(id)) continue;
                estimateRepository.findByOrderId(other)
                        .filter(e -> id.equals(sharedTarget(e)))
                        .ifPresent(estimateRepository::delete);
            }
            orderRepository.findById(id).ifPresent(o -> {
                for (String u : refPhotoUrls(est.getGridJson())) deleteRefPhoto(o, u);
            });
            estimateRepository.delete(est);
        });
        return ResponseEntity.ok(Map.of("orderId", id, "hasEstimate", false));
    }

    // ===== 명세서 참고사진 — 명세서 작성 때 붙여넣은 사진(여러 장). =====
    // 프론트가 임시저장/이지폼 입력 직전에 아직 안 올라간 사진을 여기로 올리고, 받은 URL 을
    // 명세서 JSON 의 refPhotos 배열에 넣어 저장한다. R2 키는 orders/{주문번호}/estimate-ref/ 아래 —
    // 주문 하드삭제(OrderArchiveService) 때 이 접두어 통째로 같이 지워진다.
    private static final long REF_PHOTO_MAX_BYTES = 8L * 1024 * 1024;

    @PostMapping("/{id}/estimate/ref-photo")
    public ResponseEntity<?> uploadEstimateRefPhoto(
            @PathVariable Long id,
            @RequestParam("file") MultipartFile file
    ) {
        Order order = orderRepository.findById(id)
                .orElseThrow(() -> new RuntimeException("작업을 찾을 수 없습니다."));
        if (file == null || file.isEmpty()) {
            return ResponseEntity.badRequest().body(Map.of("message", "사진이 비어 있습니다."));
        }
        String ct = file.getContentType() == null ? "" : file.getContentType().toLowerCase();
        if (!ct.startsWith("image/")) {
            return ResponseEntity.badRequest().body(Map.of("message", "이미지만 올릴 수 있습니다."));
        }
        if (file.getSize() > REF_PHOTO_MAX_BYTES) {
            return ResponseEntity.badRequest().body(Map.of("message", "사진이 너무 큽니다(8MB 초과)."));
        }
        String ext = ct.contains("png") ? ".png" : ct.contains("webp") ? ".webp" : ".jpg";
        String key = refPhotoPrefix(order) + UUID.randomUUID() + ext;
        try {
            s3Client.putObject(
                    PutObjectRequest.builder().bucket(bucket).key(key).contentType(ct).build(),
                    software.amazon.awssdk.core.sync.RequestBody.fromBytes(file.getBytes())
            );
        } catch (Exception e) {
            log.warn("참고사진 업로드 실패 [{}]: {}", order.getOrderNumber(), e.getMessage());
            return ResponseEntity.status(HttpStatus.BAD_GATEWAY).body(Map.of("message", "사진 업로드 실패"));
        }
        String base = publicUrl == null || publicUrl.isBlank()
                ? "" : (publicUrl.endsWith("/") ? publicUrl : publicUrl + "/");
        return ResponseEntity.ok(Map.of("url", base + key));
    }

    private static String refPhotoPrefix(Order order) {
        return "orders/" + order.getOrderNumber() + "/estimate-ref/";
    }

    private List<String> refPhotoUrls(Object jsonOrNode) {
        List<String> out = new ArrayList<>();
        try {
            JsonNode root = jsonOrNode instanceof JsonNode n ? n
                    : jsonOrNode == null ? null : new ObjectMapper().readTree(jsonOrNode.toString());
            if (root == null) return out;
            for (JsonNode u : root.path("refPhotos")) {
                if (u.isTextual() && !u.asText().isBlank()) out.add(u.asText());
            }
        } catch (Exception ignored) {
            // 옛 저장본/깨진 JSON — 참고사진 없음으로 취급
        }
        return out;
    }

    /** 이 주문의 참고사진 접두어 아래 키일 때만 지운다(다른 파일은 절대 안 건드림). */
    private void deleteRefPhoto(Order order, String url) {
        if (url == null || publicUrl == null || publicUrl.isBlank()) return;
        String base = publicUrl.endsWith("/") ? publicUrl : publicUrl + "/";
        if (!url.startsWith(base)) return;
        String key = url.substring(base.length());
        if (!key.startsWith(refPhotoPrefix(order)) || key.contains("..")) return;
        try {
            s3Client.deleteObject(DeleteObjectRequest.builder().bucket(bucket).key(key).build());
        } catch (Exception e) {
            log.warn("참고사진 삭제 실패 [{}]: {}", key, e.getMessage());
        }
    }

    // 명세서 조회 — 없으면 404(프론트는 "신규 작성"으로 처리).
    @GetMapping("/{id}/estimate")
    public ResponseEntity<?> getEstimate(@PathVariable Long id) {
        AutoQuoteEstimate est = estimateRepository.findByOrderId(id).orElse(null);
        Long target = sharedTarget(est);
        if (target != null) {
            // 딸린 주문 → 대표 주문의 합친 명세서를 보여준다(어느 쪽을 열어도 같은 1장).
            est = estimateRepository.findByOrderId(target).orElse(null);
        }
        if (est == null) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND)
                    .body(Map.of("error", "estimate_not_found"));
        }
        Map<String, Object> res = estimateResponse(est);
        if (target != null) res.put("sharedFrom", id);
        return ResponseEntity.ok(res);
    }

    // ===== 이지폼 → 홈페이지 동기화 + 합친 명세서(여러 주문이 1장 공유) =====
    // 이지폼 명세서 비고에 적힌 주문번호(예: 261103-19, 261103-20)로 홈페이지 주문을 찾아,
    // 이지폼 내용(=최종본)으로 홈페이지 명세서를 맞춘다. 주문번호가 여럿이면 첫 번째가 '대표'로
    // 명세서 본문을 갖고, 나머지는 {sharedWith: 대표id} 포인터만 갖는다(매출이 두 번 잡히지 않게).
    // 이지폼 쪽은 절대 건드리지 않는다 — 이 API 는 홈페이지 DB 만 쓴다.
    private static final java.util.regex.Pattern EF_ORDER_NO =
            java.util.regex.Pattern.compile("(?<!\\d)(\\d{6}-\\d{1,4})(?!\\d)");

    @PostMapping("/estimate/easyform-sync")
    public ResponseEntity<?> easyformSync(
            @RequestParam(required = false) String editorName,
            @RequestBody JsonNode body
    ) {
        if (body == null || !body.isObject() || !body.path("grid").isArray()) {
            return ResponseEntity.badRequest().body(Map.of("message", "grid 가 없습니다."));
        }
        // 주문번호 — orderNumbers 배열 또는 remark 글자에서 추출. 순서 유지·중복 제거.
        List<String> nums = new ArrayList<>();
        for (JsonNode n : body.path("orderNumbers")) addOrderNos(nums, n.asText(""));
        addOrderNos(nums, body.path("remark").asText(""));
        List<Order> orders = new ArrayList<>();
        List<String> notFound = new ArrayList<>();
        for (String n : nums) {
            Order o = findOrderByLooseNumber(n);
            if (o == null) notFound.add(n);
            else if (orders.stream().noneMatch(x -> x.getId().equals(o.getId()))) orders.add(o);
        }
        if (orders.isEmpty()) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of(
                    "message", nums.isEmpty() ? "주문번호가 없습니다." : "홈페이지에서 주문을 못 찾았습니다.",
                    "notFound", notFound));
        }
        // 이미 합친 명세서 묶음에 든 주문을 '같은 이지폼 명세서'(거래처|발행일|합계)로 다시 저장하면 묶음을 유지한다
        // (기존 묶음 주문 + 이번 주문, 대표는 그대로). 예: 이지폼 비고엔 시작 줄 번호 하나만 있어서 가져오기가
        // 주문 1개로 저장하면 예전엔 묶음이 풀렸다. '따로 저장'(keepLinked=false)일 때만 묶음을 푼다.
        // exact = 이지폼 저장 카드에서 지시서를 직접 고름 → 고른 지시서 그대로만(사용자 2026-12-24). 뺀 지시서(unlink)는 연동을 푼다.
        boolean exact = body.path("exact").asBoolean(false);
        com.example.backend.service.EasyformLinkService.Released released = null;
        if (exact) {
            released = easyformLinkService.release(orders.stream().map(Order::getId).toList(), looseIds(body.path("unlink")),
                    body.path("efDate").asText("").trim(), body.path("efTotal").asText(""));
        }
        if (!exact && body.path("keepLinked").asBoolean(true)) {
            String reqKey = efKey(orders.get(0), body.path("efDate").asText(""), body.path("efTotal").asText(""));
            for (Order o : new ArrayList<>(orders)) {
                AutoQuoteEstimate e0 = estimateRepository.findByOrderId(o.getId()).orElse(null);
                Long t = sharedTarget(e0);
                AutoQuoteEstimate head = t != null ? estimateRepository.findByOrderId(t).orElse(null) : e0;
                if (head == null) continue;
                List<Long> ids = linkedOrderIds(head.getGridJson());
                if (ids.size() < 2) continue;
                String oldKey = syncedEfKey(head.getGridJson());
                if (reqKey != null && oldKey != null && !reqKey.equals(oldKey)) continue; // 다른 명세서 → 새로 묶음
                List<Order> merged = new ArrayList<>();
                for (Long lid : ids) {
                    orderRepository.findById(lid).ifPresent(x -> {
                        if (merged.stream().noneMatch(m -> m.getId().equals(x.getId()))) merged.add(x);
                    });
                }
                for (Order x : orders) {
                    if (merged.stream().noneMatch(m -> m.getId().equals(x.getId()))) merged.add(x);
                }
                orders.clear();
                orders.addAll(merged);
                break;
            }
        }
        Order primary = orders.get(0);
        AutoQuoteEstimate est = estimateRepository.findByOrderId(primary.getId())
                .orElseGet(() -> AutoQuoteEstimate.builder().orderId(primary.getId()).build());
        // 대표가 원래 다른 묶음의 딸린 주문이었다면 그 포인터는 버리고 새 본문으로.
        com.fasterxml.jackson.databind.node.ObjectNode doc;
        try {
            JsonNode old = est.getGridJson() == null || sharedTarget(est) != null
                    ? null : OM.readTree(est.getGridJson());
            doc = old != null && old.isObject()
                    ? (com.fasterxml.jackson.databind.node.ObjectNode) old.deepCopy()
                    : OM.createObjectNode();
        } catch (Exception e) {
            doc = OM.createObjectNode();
        }
        boolean changed = !gridSig(doc.path("grid")).equals(gridSig(body.path("grid")));
        // 딸린 주문이 따로 갖고 있던 참고사진은 합친 명세서로 모은다(사진 유실 방지).
        com.fasterxml.jackson.databind.node.ArrayNode refs = OM.createArrayNode();
        List<String> seen = new ArrayList<>();
        for (String u : refPhotoUrls(doc)) { if (!seen.contains(u)) { seen.add(u); refs.add(u); } }
        for (Order o : orders.subList(1, orders.size())) {
            estimateRepository.findByOrderId(o.getId()).filter(e -> sharedTarget(e) == null).ifPresent(e -> {
                for (String u : refPhotoUrls(e.getGridJson())) { if (!seen.contains(u)) { seen.add(u); refs.add(u); } }
            });
        }
        // 연동을 푼 지시서에만 있던 참고사진도 이 명세서 것 → 옮겨 붙인다
        if (released != null) {
            for (List<String> us : released.photos().values()) {
                for (String u : us) { if (!seen.contains(u)) { seen.add(u); refs.add(u); } }
            }
        }
        com.fasterxml.jackson.databind.node.ArrayNode linked = OM.createArrayNode();
        for (Order o : orders) {
            linked.addObject().put("id", o.getId()).put("orderNumber", o.getOrderNumber());
        }
        doc.set("grid", body.get("grid"));
        if (body.has("total")) doc.set("total", body.get("total"));
        doc.put("savedFrom", "easyform-sync");
        if (!refs.isEmpty()) doc.set("refPhotos", refs);
        if (orders.size() > 1) doc.set("linkedOrders", linked);
        else doc.remove("linkedOrders");
        com.fasterxml.jackson.databind.node.ObjectNode syncMeta = doc.putObject("easyformSync")
                .put("at", LocalDateTime.now().toString())
                .put("source", body.path("source").asText("pull"));
        // 이지폼 명세서 '지문'(거래처|발행일|합계) — 같은 명세서를 다른 주문에서 또 찾았을 때 알아보는 데 쓴다.
        String efKey = efKey(primary, body.path("efDate").asText(""), body.path("efTotal").asText(""));
        if (efKey != null) syncMeta.put("efKey", efKey);
        // 이지폼 쪽 거래처(이지폼에 등록된 이름 — 홈페이지 거래처명과 다를 수 있음)·사업자(corp/personal) — 명세서 화면
        // '이지폼 거래처' 칸 표시 + [이지폼에서 열기]가 그 이지폼부터 찾는 데 쓴다. 안 보내면 이전 값 유지.
        String efClient = body.path("efClient").asText("").trim();
        String efBiz = body.path("efBiz").asText("").trim();
        JsonNode prevSync = est.getGridJson() == null ? null : readSyncMeta(est.getGridJson());
        if (efClient.isEmpty() && prevSync != null) efClient = prevSync.path("efClient").asText("");
        if (efBiz.isEmpty() && prevSync != null) efBiz = prevSync.path("efBiz").asText("");
        if (!efClient.isEmpty()) syncMeta.put("efClient", efClient.length() > 80 ? efClient.substring(0, 80) : efClient);
        if (efBiz.equals("corp") || efBiz.equals("personal")) syncMeta.put("efBiz", efBiz);
        LocalDateTime now = LocalDateTime.now();
        String editor = normalizeEditorName(editorName);
        est.setGridJson(doc.toString());
        if (changed || est.getSavedAt() == null) est.setSavedAt(now);
        if (est.getEasyformUploadedAt() == null) est.setEasyformUploadedAt(now); // 이지폼에 있으니 완료
        if (editor != null) est.setEditorName(editor);
        est.setReviewRequested(null); // 이지폼 → 홈페이지 저장 = 확인요청 풀림(사용자 2026-11-26)
        estimateRepository.save(est);
        // 딸린 주문 → 포인터. 카드엔 '명세서 완료' 배지가 똑같이 뜬다.
        for (Order o : orders.subList(1, orders.size())) {
            AutoQuoteEstimate p = estimateRepository.findByOrderId(o.getId())
                    .orElseGet(() -> AutoQuoteEstimate.builder().orderId(o.getId()).build());
            com.fasterxml.jackson.databind.node.ObjectNode ptr = OM.createObjectNode();
            ptr.put("sharedWith", primary.getId());
            ptr.put("sharedWithNumber", primary.getOrderNumber());
            ptr.set("linkedOrders", linked);
            ptr.set("grid", OM.createArrayNode());
            p.setGridJson(ptr.toString());
            p.setSavedAt(est.getSavedAt());
            p.setEasyformUploadedAt(est.getEasyformUploadedAt());
            if (editor != null) p.setEditorName(editor);
            p.setReviewRequested(null);
            estimateRepository.save(p);
        }
        List<Map<String, Object>> linkedOut = new ArrayList<>();
        for (Order o : orders) linkedOut.add(Map.of("id", o.getId(), "orderNumber", o.getOrderNumber()));
        Map<String, Object> res = new LinkedHashMap<>();
        res.put("primaryOrderId", primary.getId());
        res.put("primaryOrderNumber", primary.getOrderNumber());
        res.put("linked", linkedOut);
        res.put("notFound", notFound);
        res.put("changed", changed);
        putReleased(res, released);
        return ResponseEntity.ok(res);
    }

    /** 이지폼 저장 카드 — 이 명세서에 전에 연동돼 있었는데 지금 비고엔 없는 지시서들. body = {nos, efDate, efTotal, efBiz, efClient, grid?}. */
    @PostMapping("/estimate/easyform-previous")
    public ResponseEntity<?> easyformPrevious(@RequestBody JsonNode body) {
        List<Long> noIds = looseIds(body.path("nos"));
        List<com.example.backend.service.EasyformLinkService.Previous> prev = easyformLinkService.previous(
                noIds, !body.path("nos").isEmpty(), body.path("efDate").asText("").trim(), body.path("efTotal").asText(""),
                body.path("efBiz").asText(""), body.path("efClient").asText(""), body.get("grid"));
        Map<Long, Order> byId = new HashMap<>();
        for (Order o : orderRepository.findAllById(prev.stream().map(p -> p.orderId()).toList())) byId.put(o.getId(), o);
        List<Order> list = prev.stream().map(p -> byId.get(p.orderId())).filter(java.util.Objects::nonNull).toList();
        return ResponseEntity.ok(Map.of(
                "items", toResponsesWithEstimates(list),
                "inRemark", prev.stream().filter(p -> p.inRemark()).map(p -> p.orderId()).toList()));
    }

    /** 지시서 연동만 풀기(고른 지시서 없이 해제 · 나중에 연결). body = {unlink:[주문번호], efDate}. */
    @PostMapping("/estimate/easyform-unlink")
    public ResponseEntity<?> easyformUnlink(@RequestBody JsonNode body) {
        var released = easyformLinkService.release(List.of(), looseIds(body.path("unlink")),
                body.path("efDate").asText("").trim(), "");
        released.photos().forEach((id, urls) -> orderRepository.findById(id).ifPresent(o -> {
            for (String u : urls) deleteRefPhoto(o, u);
        }));
        Map<String, Object> res = new LinkedHashMap<>();
        putReleased(res, released);
        return ResponseEntity.ok(res);
    }

    private List<Long> looseIds(JsonNode numbers) {
        List<String> nums = new ArrayList<>();
        for (JsonNode n : numbers) addOrderNos(nums, n.asText(""));
        List<Long> out = new ArrayList<>();
        for (String n : nums) {
            Order o = findOrderByLooseNumber(n);
            if (o != null && !out.contains(o.getId())) out.add(o.getId());
        }
        return out;
    }

    private void putReleased(Map<String, Object> res, com.example.backend.service.EasyformLinkService.Released r) {
        res.put("released", numbered(r == null ? List.of() : r.released()));
        res.put("kept", numbered(r == null ? List.of() : r.kept()));
    }

    private List<Map<String, Object>> numbered(List<Long> ids) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (Long id : ids) {
            orderRepository.findById(id).ifPresent(o -> out.add(Map.of("id", o.getId(), "orderNumber", o.getOrderNumber())));
        }
        return out;
    }

    // 같은 이지폼 명세서가 이미 다른 주문에 저장돼 있나 — 거래처|발행일|합계 지문으로 찾는다.
    // 한 이지폼 명세서에 지시서 2개가 적힌 경우, 두 번째 주문에서 찾았을 때 '합친 명세서로 묶기'를 제안하려고.
    // 저장된 명세서 JSON 에서 글자 검색 1번(수천 건 규모라 가벼움). 결과 = 그 명세서를 쓰는 주문 묶음들.
    @GetMapping("/estimate/easyform-match")
    public ResponseEntity<?> easyformMatch(
            @RequestParam Long orderId,
            @RequestParam String date,
            @RequestParam String total,
            // true = 이 주문이 이미 든 묶음도 돌려준다(다시 등록할 때 같이 쓰는 다른 지시서를 보여주려고)
            @RequestParam(defaultValue = "false") boolean includeOwn,
            // 이지폼 명세서 비고에 적힌 주문번호들(쉼표) — 명세서 밑에 줄을 더 써서 합계가 바뀌면 지문으로는 못 찾으므로,
            // 비고 번호의 주문이 홈페이지에 명세서가 저장돼 있으면 그 묶음도 돌려준다(2026-11-20).
            @RequestParam(required = false) String nos
    ) {
        Order me = orderRepository.findById(orderId).orElse(null);
        String key = me == null ? null : efKey(me, date, total);
        List<Map<String, Object>> groups = new ArrayList<>();
        java.util.Set<Long> seenPrimary = new java.util.HashSet<>();
        java.util.function.BiConsumer<Long, String> addGroup = (primaryId, gridJson) -> {
            if (!seenPrimary.add(primaryId)) return;
            List<Long> ids = linkedOrderIds(gridJson);
            if (ids.isEmpty()) ids = List.of(primaryId);
            if (ids.contains(orderId) && !includeOwn) return; // 이미 이 주문과 같은 묶음
            List<Map<String, Object>> orders = new ArrayList<>();
            for (Long id : ids) {
                orderRepository.findById(id).ifPresent(o ->
                        orders.add(Map.of("id", o.getId(), "orderNumber", o.getOrderNumber())));
            }
            if (!orders.isEmpty()) groups.add(Map.of("primaryOrderId", primaryId, "orders", orders));
        };
        if (key != null) {
            String needle = "%\"efKey\":\"" + key.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "\"%";
            jdbcTemplate.query("SELECT order_id, grid_json FROM autoquote_estimate WHERE grid_json LIKE ?",
                    rs -> { addGroup.accept(rs.getLong("order_id"), rs.getString("grid_json")); }, needle);
        }
        if (nos != null && !nos.isBlank()) {
            List<String> list = new ArrayList<>();
            addOrderNos(list, nos);
            for (String n : list) {
                Order o = findOrderByLooseNumber(n);
                if (o == null || o.getId().equals(orderId)) continue;
                AutoQuoteEstimate e = estimateRepository.findByOrderId(o.getId()).orElse(null);
                if (e == null || e.getGridJson() == null) continue; // 홈페이지에 명세서가 없는 주문 = 합칠 대상 아님
                Long t = sharedTarget(e);
                AutoQuoteEstimate head = t != null ? estimateRepository.findByOrderId(t).orElse(null) : e;
                if (head == null) continue;
                addGroup.accept(head.getOrderId(), head.getGridJson());
            }
        }
        return ResponseEntity.ok(Map.of("groups", groups));
    }

    // 이미 홈페이지에 가져온 이지폼 명세서들의 지문 — 명세서 탭 [이지폼에서 가져오기](일괄)가
    // 이지폼 목록에서 이 명세서들을 후보에서 뺀다(같은 명세서를 두 주문에 붙이지 않게).
    // 결과 = [{date, total, client(거래처명), orderId}]. 저장 JSON 글자검색 1번.
    @GetMapping("/estimate/easyform-keys")
    public ResponseEntity<?> easyformKeys() {
        List<Object[]> raw = new ArrayList<>();
        jdbcTemplate.query("SELECT order_id, grid_json FROM autoquote_estimate WHERE grid_json LIKE '%\"efKey\"%'", rs -> {
            try {
                String key = OM.readTree(rs.getString("grid_json")).path("easyformSync").path("efKey").asText("");
                String[] p = key.split("\\|");
                if (p.length == 3) raw.add(new Object[]{rs.getLong("order_id"), p[1], p[2]});
            } catch (Exception ignored) {
                // 깨진 JSON 은 건너뜀
            }
        });
        // 지문의 거래처 = 그 명세서를 가진(대표) 주문의 거래처 → 주문을 한 번에 읽어 거래처명으로.
        Map<Long, String> clientOf = new java.util.HashMap<>();
        for (Order o : orderRepository.findAllById(raw.stream().map(r -> (Long) r[0]).toList())) {
            clientOf.put(o.getId(), o.getClient() != null && o.getClient().getCompanyName() != null
                    ? o.getClient().getCompanyName() : "");
        }
        List<Map<String, Object>> out = new ArrayList<>();
        for (Object[] r : raw) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("orderId", r[0]);
            m.put("date", r[1]);
            m.put("total", r[2]);
            m.put("client", clientOf.getOrDefault((Long) r[0], ""));
            out.add(m);
        }
        return ResponseEntity.ok(Map.of("keys", out));
    }

    // 이지폼 저장 자동반영(워처가 '매출 거래명세서' [저장]을 감지 → 홈페이지 확인 카드) — 그 명세서 발행일 근처의
    // 지시서 후보. 작업중+작업완료(3년 보관분) 모두, 발주(ORDER)만. 거래처 짝짓기·순위는 프론트(clientSim)가 한다.
    // date = 'YYYY.MM.DD'(이지폼 발행일), days = 앞뒤 며칠(기본 7, 최대 45).
    // sameAs = 주문 id → 그 주문과 **같은 거래처** 지시서만, 발행일 앞뒤 days(최대 120)일. 합친 명세서에 다른 지시서를
    // 더할 때 — 일주일 넘게 지난 현장 건에 다음 주 추가 발주를 같이 끊는 경우가 있어 날짜보다 거래처로(사용자 2026-11-20).
    /** 이지폼 저장 반영 [＋ 다른 지시서 추가] — 거래처·날짜 상관없이 거래처명/주문번호/제목으로 찾기(사용자 2026-11-26).
     *  띄어쓴 낱말은 모두 맞아야(AND). 최신 등록순 60건. */
    @GetMapping("/estimate/easyform-search")
    public ResponseEntity<?> easyformSearch(@RequestParam String q) {
        List<String> words = java.util.Arrays.stream(q.trim().split("\\s+"))
                .filter(w -> !w.isBlank()).toList();
        if (words.isEmpty()) return ResponseEntity.ok(Map.of("items", List.of()));
        String first = words.stream().max(java.util.Comparator.comparingInt(String::length)).orElse(words.get(0));
        Map<Long, Order> found = new LinkedHashMap<>();
        for (Order o : orderRepository.findTop300ByOrderNumberContainingOrderByCreatedAtDesc(first)) found.putIfAbsent(o.getId(), o);
        for (Order o : orderRepository.findTop200ByClient_CompanyNameContainingIgnoreCaseOrderByCreatedAtDesc(first)) found.putIfAbsent(o.getId(), o);
        for (Order o : orderRepository.findTop200ByTitleContainingIgnoreCaseOrderByCreatedAtDesc(first)) found.putIfAbsent(o.getId(), o);
        List<Order> list = found.values().stream()
                .filter(o -> o.getRequestType() == null || o.getRequestType() == Order.RequestType.ORDER)
                .filter(o -> {
                    String hay = ((o.getOrderNumber() == null ? "" : o.getOrderNumber()) + " "
                            + (o.getClient() == null || o.getClient().getCompanyName() == null ? "" : o.getClient().getCompanyName()) + " "
                            + (o.getTitle() == null ? "" : o.getTitle())).toUpperCase(java.util.Locale.ROOT);
                    return words.stream().allMatch(w -> hay.contains(w.toUpperCase(java.util.Locale.ROOT)));
                })
                .sorted((a, b) -> a.getCreatedAt() == null || b.getCreatedAt() == null ? 0 : b.getCreatedAt().compareTo(a.getCreatedAt()))
                .limit(60)
                .toList();
        return ResponseEntity.ok(Map.of("items", toResponsesWithEstimates(list)));
    }

    @GetMapping("/estimate/easyform-candidates")
    public ResponseEntity<?> easyformCandidates(
            @RequestParam String date,
            @RequestParam(defaultValue = "7") int days,
            @RequestParam(required = false) Long sameAs
    ) {
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("(\\d{4})[.\\-/](\\d{1,2})[.\\-/](\\d{1,2})").matcher(date);
        if (!m.find()) return ResponseEntity.badRequest().body(Map.of("message", "날짜를 못 읽었어요: " + date));
        java.time.LocalDate d = java.time.LocalDate.of(
                Integer.parseInt(m.group(1)), Integer.parseInt(m.group(2)), Integer.parseInt(m.group(3)));
        if (sameAs != null) {
            Order base = orderRepository.findById(sameAs).orElse(null);
            if (base == null || base.getClient() == null) return ResponseEntity.ok(Map.of("items", List.of()));
            int w = Math.max(1, Math.min(120, days));
            java.time.LocalDate from = d.minusDays(w), to = d.plusDays(w);
            List<Order> list = orderRepository.findByClient_IdAndCreatedAtAfter(
                            base.getClient().getId(), from.minusDays(60).atStartOfDay()).stream()
                    .filter(o -> o.getRequestType() == null || o.getRequestType() == Order.RequestType.ORDER)
                    .filter(o -> {
                        java.time.LocalDate od = o.getDueDate() != null ? o.getDueDate()
                                : o.getCreatedAt() != null ? o.getCreatedAt().toLocalDate() : null;
                        return od != null && !od.isBefore(from) && !od.isAfter(to);
                    })
                    .toList();
            return ResponseEntity.ok(Map.of("items", toResponsesWithEstimates(list)));
        }
        int n = Math.max(0, Math.min(45, days));
        Map<Long, Order> found = new LinkedHashMap<>();
        for (Order o : orderRepository.findByDueDateBetween(d.minusDays(n), d.plusDays(n))) found.putIfAbsent(o.getId(), o);
        for (Order o : orderRepository.findByDueDateIsNullAndCreatedAtBetween(
                d.minusDays(n).atStartOfDay(), d.plusDays(n + 1).atStartOfDay())) found.putIfAbsent(o.getId(), o);
        List<Order> list = found.values().stream()
                .filter(o -> o.getRequestType() == null || o.getRequestType() == Order.RequestType.ORDER)
                .toList();
        return ResponseEntity.ok(Map.of("items", toResponsesWithEstimates(list)));
    }

    /** 이지폼 명세서 지문 '거래처id|YYYY.MM.DD|합계숫자'. 발행일·합계가 없으면 null. */
    private static String efKey(Order order, String date, String total) {
        String d = date == null ? "" : date.trim();
        String t = total == null ? "" : total.replaceAll("[^0-9-]", "");
        if (d.isEmpty() || t.isEmpty() || order == null) return null;
        String client = order.getClient() != null ? String.valueOf(order.getClient().getId()) : "none";
        return client + "|" + d + "|" + t;
    }

    private static final ObjectMapper OM = new ObjectMapper();

    private static void addOrderNos(List<String> out, String text) {
        if (text == null) return;
        java.util.regex.Matcher m = EF_ORDER_NO.matcher(text);
        while (m.find()) if (!out.contains(m.group(1))) out.add(m.group(1));
    }

    /** '261103-19' / '주문-261103-19' / '견적-261103-19' 아무거나 → 주문. */
    private Order findOrderByLooseNumber(String n) {
        String core = n.replaceFirst("^(주문|견적)-", "");
        for (String cand : new String[]{n, "주문-" + core, "견적-" + core}) {
            Order o = orderRepository.findByOrderNumber(cand).orElse(null);
            if (o != null) return o;
        }
        return null;
    }

    /** 공유 포인터(딸린 주문)면 대표 주문 id, 아니면 null. */
    private static Long sharedTarget(AutoQuoteEstimate est) {
        if (est == null || est.getGridJson() == null || !est.getGridJson().contains("sharedWith")) return null;
        try {
            JsonNode n = OM.readTree(est.getGridJson()).path("sharedWith");
            return n.canConvertToLong() ? n.asLong() : null;
        } catch (Exception e) {
            return null;
        }
    }

    /** 저장본의 easyformSync 객체(없거나 깨졌으면 null). */
    private static JsonNode readSyncMeta(String gridJson) {
        try {
            JsonNode s = OM.readTree(gridJson).path("easyformSync");
            return s.isObject() ? s : null;
        } catch (Exception e) {
            return null;
        }
    }

    /** 저장본에 남은 이지폼 명세서 지문(easyformSync.efKey). 없으면 null. */
    private static String syncedEfKey(String gridJson) {
        if (gridJson == null) return null;
        try {
            String k = OM.readTree(gridJson).path("easyformSync").path("efKey").asText("");
            return k.isEmpty() ? null : k;
        } catch (Exception e) {
            return null;
        }
    }

    private static List<Long> linkedOrderIds(String gridJson) {
        List<Long> out = new ArrayList<>();
        if (gridJson == null) return out;
        try {
            for (JsonNode l : OM.readTree(gridJson).path("linkedOrders")) {
                if (l.path("id").canConvertToLong()) out.add(l.path("id").asLong());
            }
        } catch (Exception ignored) {
        }
        return out;
    }

    private static void preserveKeys(String oldJson, com.fasterxml.jackson.databind.node.ObjectNode body, String... keys) {
        if (oldJson == null) return;
        try {
            JsonNode old = OM.readTree(oldJson);
            for (String k : keys) if (!body.has(k) && old.has(k)) body.set(k, old.get(k));
        } catch (Exception ignored) {
        }
    }

    /** 바뀜 비교용 — 품목코드·품목·규격·수량·단가 5칸(공백·콤마 무시), 빈 줄 제외. */
    private static String gridSig(JsonNode grid) {
        StringBuilder sb = new StringBuilder();
        for (JsonNode r : grid) {
            String line = String.join("\u0001",
                    r.path("품목코드").asText("").trim(), r.path("품목").asText("").trim(),
                    r.path("규격").asText("").trim(), r.path("수량").asText("").replace(",", "").trim(),
                    r.path("단가").asText("").replace(",", "").trim());
            if (line.replace("\u0001", "").isEmpty()) continue;
            sb.append(line).append('\n');
        }
        return sb.toString();
    }

    // 이지폼 업로드 완료 표시(slice-14 매크로가 호출) → "이지폼" 배지. 명세서 선행 필수.
    // editorName(쿼리) = 이지폼으로 옮겨적은 사람. 최종 배지에 이 이름이 뜬다(임시저장자와 달라도 됨).
    // 이지폼에서 이 명세서를 찾았을 때(웹 [이지폼에서 열기]·[이지폼 명세서 수정]) — 지금 이지폼의 발행일·합계·거래처명·사업자를
    // easyformSync 에만 적는다(명세서 본문·저장시각은 그대로). 지문 합계가 옛 값이면(이지폼에서 고치고 홈페이지 반영 '아니오')
    // 매번 같은 날 명세서를 다 열어 찾게 되므로, 찾은 순간 최신으로 맞춘다(사용자 2026-11-23).
    @PostMapping("/{id}/estimate/easyform-locate")
    public ResponseEntity<?> easyformLocate(
            @PathVariable Long id,
            @RequestBody JsonNode body
    ) {
        Map<String, Object> res = locateOne(id, body);
        return res == null ? ResponseEntity.notFound().build() : ResponseEntity.ok(res);
    }

    // 거래처별 이지폼 익히기(웹 [🧠 이지폼 거래처 익히기]·[이지폼 새로 작성]) — 이지폼 목록(올해) × 홈페이지 지문으로 맞춘
    // 주문들에 이지폼 거래처명·주식회사/개인을 한꺼번에 적는다. body = [{orderId, efDate, efTotal, efClient, efBiz}].
    @PostMapping("/estimate/easyform-locate-bulk")
    public ResponseEntity<?> easyformLocateBulk(@RequestBody JsonNode body) {
        int ok = 0;
        if (body != null && body.isArray()) {
            for (JsonNode it : body) {
                long id = it.path("orderId").asLong(0);
                if (id > 0 && locateOne(id, it) != null) ok++;
            }
        }
        return ResponseEntity.ok(Map.of("updated", ok));
    }

    // 이 주문 거래처가 이지폼 어느 쪽(주식회사/개인)·어느 이지폼 거래처로 주로 끊는지 — 같은 거래처 다른 주문들의 기록 집계.
    // [이지폼에서 열기]·[이지폼에 적용하기]가 이 명세서 기록이 없을 때 주로 끊는 쪽 이지폼부터 보게(사용자 2026-11-23).
    @GetMapping("/{id}/estimate/easyform-pref")
    public ResponseEntity<?> easyformPref(@PathVariable Long id) {
        Order order = orderRepository.findById(id).orElse(null);
        if (order == null || order.getClient() == null) return ResponseEntity.ok(Map.of("corp", 0, "personal", 0));
        Map<String, Integer> biz = new LinkedHashMap<>();
        biz.put("corp", 0);
        biz.put("personal", 0);
        Map<String, Integer> names = new LinkedHashMap<>();
        jdbcTemplate.query(
                "SELECT e.grid_json FROM autoquote_estimate e JOIN orders o ON o.id = e.order_id "
                        + "WHERE o.client_id = ? AND e.grid_json LIKE '%\"efBiz\"%'",
                rs -> {
                    JsonNode s = readSyncMeta(rs.getString(1));
                    if (s == null) return;
                    String b = s.path("efBiz").asText("");
                    if (biz.containsKey(b)) biz.put(b, biz.get(b) + 1);
                    String c = s.path("efClient").asText("");
                    if (!c.isEmpty() && biz.containsKey(b)) names.merge(b + "|" + c, 1, Integer::sum);
                },
                order.getClient().getId());
        String best = biz.get("corp") >= biz.get("personal") ? "corp" : "personal";
        String bestClient = names.entrySet().stream()
                .filter(e -> e.getKey().startsWith(best + "|"))
                .max(Map.Entry.comparingByValue())
                .map(e -> e.getKey().substring(best.length() + 1)).orElse("");
        Map<String, Object> res = new LinkedHashMap<>(biz);
        if (biz.get("corp") + biz.get("personal") > 0) {
            res.put("biz", best);
            res.put("client", bestClient);
        }
        return ResponseEntity.ok(res);
    }

    /** 찾은 이지폼 위치를 easyformSync 에만 적기(본문·저장시각 그대로). 없거나 깨졌으면 null. */
    private Map<String, Object> locateOne(Long id, JsonNode body) {
        AutoQuoteEstimate own = estimateRepository.findByOrderId(id).orElse(null);
        if (own == null) return null;
        Long target = sharedTarget(own);
        AutoQuoteEstimate est = target != null ? estimateRepository.findByOrderId(target).orElse(null) : own;
        if (est == null || est.getGridJson() == null) return null;
        Order owner = orderRepository.findById(est.getOrderId()).orElse(null);
        com.fasterxml.jackson.databind.node.ObjectNode doc;
        try {
            JsonNode n = OM.readTree(est.getGridJson());
            if (!n.isObject()) return null;
            doc = (com.fasterxml.jackson.databind.node.ObjectNode) n;
        } catch (Exception e) {
            return null;
        }
        com.fasterxml.jackson.databind.node.ObjectNode sync = doc.path("easyformSync").isObject()
                ? (com.fasterxml.jackson.databind.node.ObjectNode) doc.get("easyformSync")
                : doc.putObject("easyformSync");
        String key = efKey(owner, body.path("efDate").asText(""), body.path("efTotal").asText(""));
        if (key != null) sync.put("efKey", key);
        String efClient = body.path("efClient").asText("").trim();
        if (!efClient.isEmpty()) sync.put("efClient", efClient.length() > 80 ? efClient.substring(0, 80) : efClient);
        String efBiz = body.path("efBiz").asText("").trim();
        if (efBiz.equals("corp") || efBiz.equals("personal")) sync.put("efBiz", efBiz);
        sync.put("locatedAt", LocalDateTime.now().toString());
        est.setGridJson(doc.toString());
        estimateRepository.save(est);
        Map<String, Object> res = new LinkedHashMap<>();
        res.put("efKey", key);
        res.put("efClient", sync.path("efClient").asText(""));
        res.put("efBiz", sync.path("efBiz").asText(""));
        return res;
    }

    @PostMapping("/{id}/estimate/easyform-uploaded")
    public ResponseEntity<?> markEasyformUploaded(
            @PathVariable Long id,
            @RequestParam(required = false) String editorName
    ) {
        AutoQuoteEstimate est = estimateRepository.findByOrderId(id).orElse(null);
        if (est == null) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND)
                    .body(Map.of("error", "estimate_not_found",
                            "message", "먼저 명세서를 저장해야 합니다."));
        }
        est.setEasyformUploadedAt(LocalDateTime.now());
        String normalized = normalizeEditorName(editorName);
        if (normalized != null) est.setEditorName(normalized); // 비어오면 직전(임시저장자) 유지
        // 합친 명세서의 딸린 주문에서 눌렀으면 대표 주문도 같이 완료 표시.
        Long target = sharedTarget(est);
        if (target != null) {
            estimateRepository.findByOrderId(target).ifPresent(p -> {
                p.setEasyformUploadedAt(LocalDateTime.now());
                if (normalized != null) p.setEditorName(normalized);
                estimateRepository.save(p);
            });
        }
        return ResponseEntity.ok(estimateResponse(estimateRepository.save(est)));
    }

    // estimate 응답 — gridJson 을 다시 JSON 으로 파싱해 estimate 필드로 돌려준다.
    private Map<String, Object> estimateResponse(AutoQuoteEstimate est) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("orderId", est.getOrderId());
        body.put("hasEstimate", true);
        body.put("savedAt", est.getSavedAt() != null ? est.getSavedAt().toString() : null);
        body.put("easyformUploadedAt",
                est.getEasyformUploadedAt() != null ? est.getEasyformUploadedAt().toString() : null);
        body.put("editorName", est.getEditorName());
        try {
            body.put("estimate", new ObjectMapper().readTree(est.getGridJson()));
        } catch (Exception e) {
            body.put("estimate", null);
        }
        return body;
    }

    // 상태 변경
    @PutMapping("/{id}/status")
    public ResponseEntity<OrderDto.Response> updateStatus(
            @PathVariable Long id,
            @RequestBody OrderDto.StatusUpdateRequest req
    ) {
        Order order = orderRepository.findById(id)
                .orElseThrow(() -> new RuntimeException("작업을 찾을 수 없습니다."));

        order.setStatus(Order.OrderStatus.valueOf(req.getStatus()));
        return ResponseEntity.ok(OrderDto.toResponse(orderRepository.save(order)));
    }

    // 납기 갱신 — 일괄 완료 검토에서 "지연으로 떠있지만 실제 납기는 미래"인 건의 dueDate 만 교체.
    // 본문: { "dueDate": "yyyy-MM-dd" }. 같은 값으로 와도 변경 없음(배지 트리거 X).
    @PutMapping("/{id}/due-date")
    public ResponseEntity<?> updateDueDate(
            @PathVariable Long id,
            @RequestBody Map<String, Object> body
    ) {
        Order order = orderRepository.findById(id)
                .orElseThrow(() -> new RuntimeException("작업을 찾을 수 없습니다."));
        if (body == null) body = Map.of();
        String dueRaw = body.get("dueDate") instanceof String s ? s : null;
        if (dueRaw == null || dueRaw.isBlank()) {
            return ResponseEntity.badRequest().body(Map.of("message", "dueDate 가 필요합니다."));
        }
        java.time.LocalDate parsed;
        try {
            parsed = java.time.LocalDate.parse(dueRaw.trim());
        } catch (java.time.format.DateTimeParseException e) {
            return ResponseEntity.badRequest().body(Map.of("message", "dueDate 포맷은 yyyy-MM-dd 입니다."));
        }
        if (!parsed.equals(order.getDueDate())) {
            order.setDueDate(parsed);
            order.setWorksheetUpdatedAt(LocalDateTime.now());
            // 이 엔드포인트는 이미 존재하는 주문의 납기만 바꾸는 것이라 "첫 업로드" 케이스가 없음 —
            // 값이 실제로 바뀐 경우 항상 발송 대상.
            //
            // 알림 본문은 이번 변경 내용을 직접 써서 넘긴다. order.worksheetChangeNote 는 지난번
            // 지시서 재업로드 때의 메모라, 납기 변경 알림에 실으면 엉뚱한 내용이 나간다.
            worksheetPushNotifier.notifyWorksheetChanged(order, "납기가 " + parsed + " 로 변경되었습니다");
        }
        return ResponseEntity.ok(OrderDto.toResponse(orderRepository.save(order)));
    }

    // 휴지통으로 이동 (soft delete) — 어떤 상태에서도 가능. COMPLETED 가 아니면
    // 동시에 COMPLETED 로 바꿔 의미를 통일한다(휴지통 = 완료 아카이브).
    @DeleteMapping("/{id}")
    public ResponseEntity<?> moveToTrash(@PathVariable Long id) {
        Order order = orderRepository.findById(id)
                .orElseThrow(() -> new RuntimeException("작업을 찾을 수 없습니다."));

        if (order.getDeletedAt() != null) {
            return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                    .body(Map.of("message", "이미 작업완료로 이동된 작업입니다."));
        }

        if (order.getStatus() != Order.OrderStatus.COMPLETED) {
            order.setStatus(Order.OrderStatus.COMPLETED);
        }
        order.setDeletedAt(LocalDateTime.now());
        orderRepository.save(order);
        return ResponseEntity.noContent().build();
    }

    // 휴지통에서 복원
    @PostMapping("/{id}/restore")
    public ResponseEntity<?> restoreFromTrash(@PathVariable Long id) {
        Order order = orderRepository.findById(id)
                .orElseThrow(() -> new RuntimeException("작업을 찾을 수 없습니다."));

        if (order.getDeletedAt() == null) {
            return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                    .body(Map.of("message", "작업완료 상태가 아닌 작업입니다."));
        }

        order.setDeletedAt(null);
        Order saved = orderRepository.save(order);
        return ResponseEntity.ok(OrderDto.toResponse(saved));
    }

    // 작업완료에서 즉시 완전 삭제 — R2 의 도안·미리보기·지시서 PDF·order_files 행 + Order 행까지
    // 모두 하드 삭제. 30일 자동 삭제 전에 관리자가 수동으로 지울 수도 있게 둠.
    @DeleteMapping("/{id}/permanent")
    public ResponseEntity<?> deletePermanently(@PathVariable Long id) {
        Order order = orderRepository.findById(id)
                .orElseThrow(() -> new RuntimeException("작업을 찾을 수 없습니다."));

        if (order.getDeletedAt() == null) {
            return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                    .body(Map.of("message", "작업완료 상태의 작업만 영구 삭제할 수 있습니다."));
        }

        orderArchiveService.hardDeleteOrder(order);
        storageUsageService.invalidateCache();
        return ResponseEntity.noContent().build();
    }

    // 작업완료 전체 일괄 영구삭제 — 사고 방지를 위해 본문에 confirmation="전부삭제" 가 필수.
    // 30일 자동 삭제를 기다리지 않고 관리자가 직접 R2 사용량을 정리할 때 사용. 한 건씩 best-effort
    // 로 hardDeleteOrder 를 돌고, 실패 건수는 응답에 포함해 프론트에 표시한다.
    @DeleteMapping("/trash/purge-all")
    public ResponseEntity<?> purgeAllTrash(@RequestBody(required = false) Map<String, Object> body) {
        String confirmation = body == null ? null : String.valueOf(body.getOrDefault("confirmation", ""));
        if (!"전부삭제".equals(confirmation)) {
            return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                    .body(Map.of("message", "confirmation 값이 일치하지 않습니다. \"전부삭제\" 를 정확히 입력해 주세요."));
        }

        // 작업완료 탭에 보이는 최근 30일 창만 지운다. 그보다 옛날 건은 명세서 탭에서 찾는 3년 보관분이라
        // '전부 영구삭제' 한 번에 몇 년치 지시서가 날아가지 않게 막는다(옛 건은 보관기간 만료 시 스케줄러가 정리).
        java.time.LocalDateTime[] win = com.example.backend.service.CompletedOrderWindow.range(0);
        List<Order> targets = orderRepository.findByDeletedAtGreaterThanEqualAndDeletedAtLessThanOrderByDeletedAtDesc(win[0], win[1]);
        int deleted = 0;
        int failed = 0;
        for (Order order : targets) {
            try {
                orderArchiveService.hardDeleteOrder(order);
                deleted += 1;
            } catch (Exception e) {
                log.warn("[PurgeAllTrash] 주문 {} 삭제 실패: {}", order.getOrderNumber(), e.getMessage());
                failed += 1;
            }
        }
        storageUsageService.invalidateCache();
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("deleted", deleted);
        result.put("failed", failed);
        return ResponseEntity.ok(result);
    }

    /**
     * 일회성 백필 — worksheetPdfUrl 은 있는데 worksheetThumbnailUrl 이 비어있는 옛 주문들에 대해
     * R2 의 PDF 를 받아 썸네일을 생성/업로드/저장. 신규 PDF 업로드 흐름과 동일한 결과를 만든다.
     *
     * 한 번에 너무 많이 처리하면 HTTP 타임아웃 / R2 throttling 우려가 있어 limit (기본 50) 으로
     * 페이지 단위 처리. 호출 결과의 remaining 이 0 이 될 때까지 반복 호출하면 끝.
     * 각 주문은 best-effort — 실패하면 worksheetThumbnailUrl 을 NULL 로 두고 다음 호출에서 재시도.
     *
     * force=true 면 이미 썸네일이 있는 주문도 전부 다시 렌더한다(WorksheetThumbnailService 의
     * 크롭 로직처럼 렌더 결과 자체를 바꾼 뒤 기존 썸네일을 교체할 때 사용). 이 경로는 NULL 필터가
     * 없어 처리해도 대상 집합이 줄지 않으므로 page 로 직접 넘겨가며 호출해야 전체를 순회할 수 있다
     * (backfill-worksheet-flatten 과 동일한 패턴). hasMore 가 false 가 될 때까지 page 를 올려 반복 호출.
     */
    @PostMapping("/backfill-worksheet-thumbnails")
    public ResponseEntity<?> backfillWorksheetThumbnails(
            @RequestParam(defaultValue = "50") int limit,
            @RequestParam(defaultValue = "false") boolean force,
            @RequestParam(defaultValue = "0") int page
    ) {
        if (limit < 1) limit = 1;
        if (limit > 200) limit = 200;
        if (page < 0) page = 0;

        long total;
        List<Order> batch;
        if (force) {
            total = orderRepository.countByWorksheetPdfUrlIsNotNullAndDeletedAtIsNull();
            batch = orderRepository.findByWorksheetPdfUrlIsNotNullAndDeletedAtIsNullOrderByCreatedAtDesc(
                    PageRequest.of(page, limit));
        } else {
            total = orderRepository.countByWorksheetPdfUrlIsNotNullAndWorksheetThumbnailUrlIsNull();
            batch = orderRepository.findByWorksheetPdfUrlIsNotNullAndWorksheetThumbnailUrlIsNullOrderByCreatedAtDesc(
                    PageRequest.of(0, limit));
        }

        int processed = 0;
        int succeeded = 0;
        int failed = 0;
        for (Order order : batch) {
            processed += 1;
            String pdfUrl = order.getWorksheetPdfUrl();
            String pdfKey = thumbnailService.extractKey(pdfUrl);
            if (pdfKey == null) {
                log.warn("백필 — R2 key 추출 실패 [{}], url={}", order.getOrderNumber(), pdfUrl);
                failed += 1;
                continue;
            }
            byte[] pdfBytes = thumbnailService.downloadObject(pdfKey);
            if (pdfBytes == null) {
                failed += 1;
                continue;
            }
            String thumbUrl = thumbnailService.renderAndUpload(order.getOrderNumber(), pdfBytes);
            if (thumbUrl == null) {
                failed += 1;
                continue;
            }
            order.setWorksheetThumbnailUrl(thumbUrl);
            orderRepository.save(order);
            succeeded += 1;
        }

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("total", total);
        body.put("processed", processed);
        body.put("succeeded", succeeded);
        body.put("failed", failed);
        body.put("force", force);
        if (force) {
            body.put("page", page);
            boolean hasMore = (long) (page + 1) * limit < total;
            body.put("hasMore", hasMore);
            body.put("nextPage", hasMore ? page + 1 : null);
        } else {
            long remainingAfter = Math.max(0L, total - succeeded);
            body.put("remaining", remainingAfter);
        }
        body.put("limit", limit);
        log.info("지시서 썸네일 백필(force={}, page={}) — 처리 {}, 성공 {}, 실패 {}",
                force, page, processed, succeeded, failed);
        return ResponseEntity.ok(body);
    }

    /**
     * 기존 R2 의 작업지시서 PDF 를 평탄화(페이지당 단일 JPEG)된 PDF 로 재저장.
     * 갤럭시 등 안드로이드 Chrome 의 pdf.js 가 다중 비트맵 타일 PDF 에서 멈추는 문제를
     * 기존 데이터에도 적용하기 위함. 신규 업로드는 PublicEvidenceController 가 자동 처리하므로
     * 이 엔드포인트는 한 번만 돌려 백로그를 정리하는 용도.
     *
     * <p>"이미 평탄화됨" 마커 컬럼은 두지 않음 — 재처리해도 결과는 시각적으로 동일하고
     * 비용도 페이지당 1~2초로 미미. 페이지 파라미터(page=0,1,...) 로 walk 하거나 limit 만
     * 키워 한 번에 끝내면 됨. worksheetUpdatedAt 는 손대지 않아 모바일/관리자에 "변경" 배지가
     * 잘못 트리거되지 않는다(동일 내용 재포맷이라 사용자 입장에선 변경 아님).
     */
    @PostMapping("/backfill-worksheet-flatten")
    public ResponseEntity<?> backfillWorksheetFlatten(
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int limit
    ) {
        if (limit < 1) limit = 1;
        // 평탄화는 썸네일보다 무거움(페이지당 PDFBox 렌더 + JPEG 인코딩 + 새 PDF 직렬화).
        // Railway 60s HTTP 타임아웃 안에 들어오도록 한도 조심스럽게 잡음.
        if (limit > 50) limit = 50;
        if (page < 0) page = 0;

        long total = orderRepository.countByWorksheetPdfUrlIsNotNullAndDeletedAtIsNull();
        List<Order> batch = orderRepository
                .findByWorksheetPdfUrlIsNotNullAndDeletedAtIsNullOrderByCreatedAtDesc(
                        PageRequest.of(page, limit));

        String normalizedPublicUrl = publicUrl == null || publicUrl.isBlank()
                ? "" : (publicUrl.endsWith("/") ? publicUrl : publicUrl + "/");

        int processed = 0, reverted = 0, reflattened = 0, skipped = 0, failed = 0;
        for (Order order : batch) {
            processed += 1;
            String currentUrl = order.getWorksheetPdfUrl();
            // 평가는 항상 '진짜 원본'으로. 이미 평탄화된 주문은 originalPdfUrl 에 원본이 보존돼
            // 있고, 아직 평탄화 안 된(구) 주문은 worksheetPdfUrl 자체가 원본이다.
            String preservedOriginalUrl = order.getWorksheetOriginalPdfUrl();
            boolean hasPreservedOriginal = preservedOriginalUrl != null && !preservedOriginalUrl.isBlank();
            String originalUrl = hasPreservedOriginal ? preservedOriginalUrl : currentUrl;
            String originalKey = thumbnailService.extractKey(originalUrl);
            if (originalKey == null) {
                log.warn("평탄화 백필 — R2 key 추출 실패 [{}], url={}", order.getOrderNumber(), originalUrl);
                failed += 1;
                continue;
            }
            byte[] originalBytes = thumbnailService.downloadObject(originalKey);
            if (originalBytes == null) {
                failed += 1;
                continue;
            }
            byte[] flattened = flattenService.flatten(originalBytes);

            if (flattened == null) {
                // 타일이 적은 일반 지시서 — 원본(벡터)이 더 선명·경량. 흐린 평탄화본이 노출 중이면
                // worksheetPdfUrl 을 보존된 원본으로 되돌린다(= 기존 흐린 지시서 선명화).
                if (hasPreservedOriginal && !originalUrl.equals(currentUrl)) {
                    order.setWorksheetPdfUrl(originalUrl);
                    orderRepository.save(order);
                    deleteStaleFlattened(currentUrl, originalKey, order.getOrderNumber());
                    log.info("평탄화 해제 [{}] — 원본(벡터)로 복귀", order.getOrderNumber());
                    reverted += 1;
                } else {
                    // 이미 원본을 그대로 노출 중(구 주문) — 변경 불필요.
                    skipped += 1;
                }
                continue;
            }

            // 진짜 타일 폭탄(>임계값) — 안전 DPI 로 (재)평탄화해 교체. worksheetUpdatedAt 은 손대지 않음.
            String newKey = "orders/" + order.getOrderNumber() + "/worksheet/flattened-" + UUID.randomUUID() + ".pdf";
            try {
                s3Client.putObject(
                        PutObjectRequest.builder()
                                .bucket(bucket)
                                .key(newKey)
                                .contentType("application/pdf")
                                .build(),
                        software.amazon.awssdk.core.sync.RequestBody.fromBytes(flattened)
                );
            } catch (Exception e) {
                log.warn("평탄화 PDF 업로드 실패 [{}]: {}", order.getOrderNumber(), e.getMessage());
                failed += 1;
                continue;
            }
            if (!hasPreservedOriginal) {
                // 이번이 첫 평탄화 — 현재(=원본) URL 을 원본 슬롯에 보존.
                order.setWorksheetOriginalPdfUrl(originalUrl);
            }
            order.setWorksheetPdfUrl(normalizedPublicUrl + newKey);
            orderRepository.save(order);
            // 직전 평탄화본만 정리 — 원본(originalKey)은 절대 삭제하지 않는다.
            if (hasPreservedOriginal) {
                deleteStaleFlattened(currentUrl, originalKey, order.getOrderNumber());
            }
            log.info("지시서 PDF 평탄화 [{}]: {} → {} bytes",
                    order.getOrderNumber(), originalBytes.length, flattened.length);
            reflattened += 1;
        }

        int succeeded = reverted + reflattened;
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("total", total);
        body.put("page", page);
        body.put("processed", processed);
        body.put("succeeded", succeeded);
        body.put("reverted", reverted);     // 평탄화 해제(원본 복귀)
        body.put("reflattened", reflattened); // 타일 폭탄 재평탄화
        body.put("skipped", skipped);       // 이미 원본 노출 중 — 변경 없음
        body.put("failed", failed);
        body.put("limit", limit);
        log.info("지시서 PDF 평탄화 백필 — page={} 처리 {}, 원본복귀 {}, 재평탄화 {}, 스킵 {}, 실패 {}",
                page, processed, reverted, reflattened, skipped, failed);
        return ResponseEntity.ok(body);
    }

    /** 더 이상 안 쓰는 평탄화본을 best-effort 로 R2 에서 지운다. 원본(keepKey)과 같으면 건드리지 않는다. */
    private void deleteStaleFlattened(String staleUrl, String keepKey, String orderNumber) {
        String staleKey = thumbnailService.extractKey(staleUrl);
        if (staleKey == null || staleKey.equals(keepKey)) return;
        try {
            s3Client.deleteObject(DeleteObjectRequest.builder().bucket(bucket).key(staleKey).build());
        } catch (Exception e) {
            log.warn("옛 평탄화본 삭제 실패 [{}/{}]: {}", orderNumber, staleKey, e.getMessage());
        }
    }

    private void purgeR2Files(Order order) {
        List<String> keysToDelete = new ArrayList<>();
        for (OrderFile file : order.getFiles()) {
            if (file.getStoredName() != null && !file.getStoredName().isBlank()) {
                keysToDelete.add(file.getStoredName());
            }
            String previewKey = extractKeyFromPublicUrl(file.getPreviewUrl());
            if (previewKey != null) {
                keysToDelete.add(previewKey);
            }
        }
        // 지시서 PDF (worksheetPdfUrl) 도 함께 영구삭제. order_files 테이블엔 없는
        // Order 자체의 컬럼이라 위 루프에서 누락되는 R2 누수 지점이었음.
        String worksheetKey = extractKeyFromPublicUrl(order.getWorksheetPdfUrl());
        if (worksheetKey != null) {
            keysToDelete.add(worksheetKey);
        }
        String worksheetOriginalKey = extractKeyFromPublicUrl(order.getWorksheetOriginalPdfUrl());
        if (worksheetOriginalKey != null && !worksheetOriginalKey.equals(worksheetKey)) {
            keysToDelete.add(worksheetOriginalKey);
        }
        String worksheetThumbKey = extractKeyFromPublicUrl(order.getWorksheetThumbnailUrl());
        if (worksheetThumbKey != null) {
            keysToDelete.add(worksheetThumbKey);
        }

        for (String key : keysToDelete) {
            try {
                s3Client.deleteObject(DeleteObjectRequest.builder()
                        .bucket(bucket)
                        .key(key)
                        .build());
            } catch (Exception ignored) {
                // best-effort
            }
        }
    }

    @GetMapping("/{id}/worksheet-package")
    public ResponseEntity<StreamingResponseBody> downloadWorksheetPackage(@PathVariable Long id) {
        Order order = orderRepository.findById(id)
                .orElseThrow(() -> new RuntimeException("작업을 찾을 수 없습니다."));

        // ZIP 빌드 시작 전에 트랜잭션 안에서 메타/파일 컬렉션을 모두 확정한다.
        // StreamingResponseBody 람다는 핸들러 리턴 후 별도 스레드에서 실행 — LAZY 컬렉션 직접
        // 접근 시 LazyInitializationException 발생하므로, files 를 ArrayList 로 분리해 캡처.
        Map<String, Object> info = buildWorksheetInfo(order);
        byte[] jsonBytes;
        try {
            jsonBytes = new ObjectMapper().writerWithDefaultPrettyPrinter().writeValueAsBytes(info);
        } catch (Exception e) {
            throw new RuntimeException("지시서 정보 직렬화 실패: " + e.getMessage());
        }
        String orderNumber = order.getOrderNumber();
        List<OrderFile> files = new ArrayList<>(order.getFiles());

        // R2 객체별로 InputStream 을 받아 ZipOutputStream 으로 transferTo — 8KB 청크 흐름.
        // 거래처 원본 파일 합이 수백 MB 가 돼도 메모리 사용은 청크 한 개분(수 KB) 만 점유.
        StreamingResponseBody body = output -> {
            try (ZipOutputStream zos = new ZipOutputStream(output, StandardCharsets.UTF_8)) {
                zos.putNextEntry(new ZipEntry(orderNumber + ".json"));
                zos.write(jsonBytes);
                zos.closeEntry();

                for (OrderFile file : files) {
                    if (file.getStoredName() == null || file.getStoredName().isBlank()) continue;
                    String name = file.getOriginalName() != null ? file.getOriginalName() : file.getStoredName();
                    zos.putNextEntry(new ZipEntry(name));
                    try (InputStream in = s3Client.getObject(
                            GetObjectRequest.builder().bucket(bucket).key(file.getStoredName()).build())) {
                        in.transferTo(zos);
                    } catch (Exception ignored) {
                        // 한 파일 실패는 best-effort — 다음 파일 계속 진행. 이미 putNextEntry 한 상태라
                        // closeEntry 로 빈 엔트리 마무리.
                    }
                    zos.closeEntry();
                }
            }
        };

        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_OCTET_STREAM);
        headers.set("Content-Disposition",
                "attachment; filename*=UTF-8''" + java.net.URLEncoder.encode(orderNumber + "_지시서.zip", StandardCharsets.UTF_8).replace("+", "%20"));
        return ResponseEntity.ok().headers(headers).body(body);
    }

    // 자동지시서작성이 실패해 거래처 원본만 받아진 경우의 폴백.
    // 거래처 원본 AI 는 빼고 메타데이터만 ZIP 으로 내보낸다. 워처가 headerOnly 플래그를 보고
    // 빈 캔버스에 헤더(QR + 박스 + 좌측텍스트 + 노트박스)만 그린 작은 AI 를 만들어 FlexSign 에 띄움.
    // 사용자는 그 헤더를 복사해 거래처 원본 캔버스에 붙여 인쇄 → PDF24 → 매칭 으로 동일 흐름 복귀.
    @GetMapping("/{id}/worksheet-header-package")
    public ResponseEntity<StreamingResponseBody> downloadWorksheetHeaderPackage(@PathVariable Long id) {
        Order order = orderRepository.findById(id)
                .orElseThrow(() -> new RuntimeException("작업을 찾을 수 없습니다."));

        Map<String, Object> info = buildWorksheetInfo(order);
        info.put("headerOnly", true);
        byte[] jsonBytes;
        try {
            jsonBytes = new ObjectMapper().writerWithDefaultPrettyPrinter().writeValueAsBytes(info);
        } catch (Exception e) {
            throw new RuntimeException("헤더 정보 직렬화 실패: " + e.getMessage());
        }
        String orderNumber = order.getOrderNumber();

        StreamingResponseBody body = output -> {
            try (ZipOutputStream zos = new ZipOutputStream(output, StandardCharsets.UTF_8)) {
                zos.putNextEntry(new ZipEntry(orderNumber + ".json"));
                zos.write(jsonBytes);
                zos.closeEntry();
            }
        };

        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_OCTET_STREAM);
        headers.set("Content-Disposition",
                "attachment; filename*=UTF-8''" + java.net.URLEncoder.encode(orderNumber + "_지시서_헤더만.zip", StandardCharsets.UTF_8).replace("+", "%20"));
        return ResponseEntity.ok().headers(headers).body(body);
    }

    private Map<String, Object> buildWorksheetInfo(Order order) {
        Map<String, Object> info = new LinkedHashMap<>();
        info.put("orderNumber", order.getOrderNumber());
        ClientUser client = order.getClient();
        String companyName = client.getCompanyName();
        String networkFolderName = client.getNetworkFolderName();
        String contactName = client.getContactName();
        String effectiveNetworkFolderName = stripContactSuffix(
                isBlank(networkFolderName) ? companyName : networkFolderName
        );
        String effectiveContactName = isBlank(contactName)
                ? firstNonBlank(extractContactSuffix(companyName), extractContactSuffix(networkFolderName))
                : contactName.trim();

        info.put("companyName", companyName);
        // 워처가 거래처 폴더 매칭에 우선 사용. 빈 값이면 워처가 companyName 으로 폴백.
        // 담당자가 여러 명이어도 거래처 폴더는 회사 폴더 하나를 사용하고,
        // 워처가 주문 폴더명 끝에 담당자명을 붙여 구분한다.
        info.put("networkFolderName", effectiveNetworkFolderName);
        info.put("contactName", effectiveContactName);
        info.put("phone", client.getPhone());
        info.put("title", order.getTitle());
        info.put("requestType", order.getRequestType().name());
        info.put("dueDate", order.getDueDate() != null ? order.getDueDate().toString() : null);
        info.put("dueTime", order.getDueTime());
        info.put("deliveryMethod", order.getDeliveryMethod() != null ? deliveryLabel(order.getDeliveryMethod()) : null);
        info.put("deliveryAddress", order.getDeliveryAddress());
        info.put("additionalItems", order.getAdditionalItems());
        info.put("note", order.getNote());
        info.put("createdAt", order.getCreatedAt().toString());
        return info;
    }

    private boolean isBlank(String value) {
        return value == null || value.trim().isEmpty();
    }

    private String firstNonBlank(String first, String second) {
        if (!isBlank(first)) return first.trim();
        if (!isBlank(second)) return second.trim();
        return "";
    }

    private String stripContactSuffix(String value) {
        String raw = value == null ? "" : value.trim();
        int open = raw.lastIndexOf('(');
        if (open <= 0 || !raw.endsWith(")")) {
            return raw;
        }
        String root = raw.substring(0, open).trim();
        String contact = raw.substring(open + 1, raw.length() - 1).trim();
        return root.isEmpty() || contact.isEmpty() ? raw : root;
    }

    private String extractContactSuffix(String value) {
        String raw = value == null ? "" : value.trim();
        int open = raw.lastIndexOf('(');
        if (open <= 0 || !raw.endsWith(")")) {
            return "";
        }
        String root = raw.substring(0, open).trim();
        String contact = raw.substring(open + 1, raw.length() - 1).trim();
        return root.isEmpty() ? "" : contact;
    }

    private String deliveryLabel(Order.DeliveryMethod method) {
        return switch (method) {
            case CARGO -> "화물 발송";
            case QUICK -> "퀵 발송";
            case DIRECT -> "직접 배송";
            case PICKUP -> "직접 수령";
            case LOCAL_CARGO -> "지방화물차 배송";
            case TBD -> "배송 추후결정";
        };
    }

    private String extractKeyFromPublicUrl(String url) {
        if (url == null || url.isBlank()) return null;
        if (publicUrl == null || publicUrl.isBlank()) return null;

        String normalizedBase = publicUrl.endsWith("/") ? publicUrl : publicUrl + "/";
        if (!url.startsWith(normalizedBase)) return null;
        return url.substring(normalizedBase.length());
    }
}
