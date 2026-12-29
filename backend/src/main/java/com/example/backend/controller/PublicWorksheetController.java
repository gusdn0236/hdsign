package com.example.backend.controller;

import com.example.backend.entity.Order;
import com.example.backend.entity.WorkerCompletion;
import com.example.backend.repository.OrderFileRepository;
import com.example.backend.repository.OrderRepository;
import com.example.backend.repository.WorkerCompletionRepository;
import com.example.backend.repository.WorkerCompletionEventRepository;
import com.example.backend.entity.WorkerCompletionEvent;
import com.example.backend.entity.DeptCall;
import com.example.backend.repository.DeptCallRepository;
import com.example.backend.service.CompletionWatchNotifier;
import com.example.backend.service.QrScanFeed;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.InputStreamResource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import software.amazon.awssdk.core.ResponseInputStream;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.GetObjectResponse;

import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * 휴대폰 모바일 지시서 뷰어(/m/worksheets) 용 공개 엔드포인트.
 * 무인증 — 회사 와이파이/현장 휴대폰에서 바로 열 수 있어야 하므로.
 *
 * 노출 조건: 작업지시서가 출력된 이후의 "진행중(IN_PROGRESS)" 주문만.
 *  - 접수완료(RECEIVED): 아직 워처가 처리 안 했거나 출력 전 — 모바일에 노출 X
 *  - 진행중(IN_PROGRESS): 출력 → 작업 진행 단계 — 모바일 노출 ✓
 *  - 완료(COMPLETED): 끝난 작업 — 모바일에 노출 X
 *
 * worksheetPdfUrl 도 추가로 검사 — 이론상 IN_PROGRESS 면 PDF 가 있어야 하지만
 * 워처 흐름의 엣지케이스로 PDF 없이 IN_PROGRESS 가 되는 경우 모바일에서는 표시 무의미.
 */
@Slf4j
@RestController
@RequestMapping("/api/public/worksheets")
@RequiredArgsConstructor
public class PublicWorksheetController {

    private final OrderRepository orderRepository;
    private final OrderFileRepository orderFileRepository;
    private final WorkerCompletionRepository workerCompletionRepository;
    private final WorkerCompletionEventRepository workerCompletionEventRepository;
    private final CompletionWatchNotifier completionWatchNotifier;
    private final DeptCallRepository deptCallRepository;
    private final QrScanFeed qrScanFeed;
    private final DeptCallController deptCallController;
    private final com.example.backend.repository.QuoteNoteRepository quoteNoteRepository;
    private final S3Client s3Client;

    @Value("${r2.bucket}")
    private String bucket;

    @Value("${r2.public-url}")
    private String publicUrl;

    @GetMapping
    public ResponseEntity<?> list() {
        LocalDate today = LocalDate.now();
        List<Map<String, Object>> body = new ArrayList<>();
        Map<Long, Integer> evidenceCounts = loadEvidenceCounts();

        List<Order> all = orderRepository.findByDeletedAtIsNullOrderByCreatedAtDesc();
        all.stream()
                .filter(o -> !com.example.backend.security.DemoAccess.isDemoOrder(o)) // 예시(데모) 지시서는 현장·모바일에 안 띄움
                .filter(o -> o.getStatus() == Order.OrderStatus.IN_PROGRESS)
                .filter(o -> o.getWorksheetPdfUrl() != null && !o.getWorksheetPdfUrl().isBlank())
                .sorted(Comparator
                        // 납기 임박 순. null 납기는 뒤로.
                        .comparing((Order o) -> o.getDueDate() == null ? LocalDate.MAX : o.getDueDate())
                        .thenComparing(Order::getCreatedAt, Comparator.reverseOrder()))
                .forEach(o -> body.add(toSummary(o, today, evidenceCounts)));

        return ResponseEntity.ok(body);
    }

    /**
     * 주문별 증거사진 건수를 한 번의 쿼리로 받아 Map 으로 정리 — N+1 회피.
     * 빈 결과(아직 사진 0건) 는 Map 에 키 자체가 없음 → getOrDefault(0) 로 처리.
     */
    private Map<Long, Integer> loadEvidenceCounts() {
        Map<Long, Integer> counts = new HashMap<>();
        for (Object[] row : orderFileRepository.countEvidenceByOrder()) {
            if (row == null || row.length < 2 || row[0] == null || row[1] == null) continue;
            Long orderId = ((Number) row[0]).longValue();
            int count = ((Number) row[1]).intValue();
            counts.put(orderId, count);
        }
        return counts;
    }

    /** 목록 새로고침 때 '견적요청 n건' 알림창용 — 지시서 번호만(금액·견적 내용은 관리자 로그인 전용). */
    @GetMapping("/quote-asks")
    public Map<String, Object> quoteAsks() {
        return Map.of("orderNumbers", quoteNoteRepository.findAskedOrderNumbers(java.time.LocalDateTime.now().minusDays(30)));
    }

    @GetMapping("/{orderNumber}")
    public ResponseEntity<?> detail(@PathVariable String orderNumber) {
        // deletedAt(=발주관리 [작업완료] 이동) 건도 함께 응답 — 모바일 [완료작업건] 탭에서 진입 시
        // PDF/세부 정보를 그대로 열어볼 수 있어야 한다. /completed 리스트가 이미 PDF URL/회사명 등을
        // 노출하고 있어 추가 정보 노출은 없음.
        return orderRepository.findByOrderNumber(orderNumber)
                .<ResponseEntity<?>>map(o -> {
                    Map<String, Object> body = toSummary(o, LocalDate.now(), loadEvidenceCounts());
                    body.put("note", o.getNote());
                    body.put("additionalItems", o.getAdditionalItems());
                    body.put("hasSMPS", o.getHasSMPS());
                    // 모바일 뷰어 PDF 한번 탭 시 노출되는 "변경사항 텍스트".
                    // null/빈문자면 모바일에서 추가요청사항(note) 으로 폴백.
                    body.put("worksheetChangeNote", o.getWorksheetChangeNote());
                    // 완료작업건 진입 시 뷰어가 [작업완료] 버튼/사진 업로드 후 자동 완료 흐름을 차단하기 위함.
                    body.put("deletedAt", o.getDeletedAt() != null ? o.getDeletedAt().toString() : null);
                    return ResponseEntity.ok(body);
                })
                .orElseGet(() -> ResponseEntity.status(HttpStatus.NOT_FOUND)
                        .body(Map.of("message", "해당 작업지시서를 찾을 수 없습니다.")));
    }

    /**
     * 현장 프로그램 '완료' 탭용 — 발주관리에서 '작업완료'(deletedAt != null) 처리된 주문 목록.
     * 30일 후 스케줄러가 완전삭제하기 전까지의 모든 작업완료 건. 작업완료 처리일(deletedAt) 최근 순.
     * 무인증(기존 list 와 동일 보안 수준).
     * 응답 필드는 list 와 동일 + 작업완료 처리일(deletedAt) 포함.
     */
    // 보관 3년 — 30일 창 단위(CompletedOrderWindow).
    //  - page 없음: 최근 30일 배열(옛 클라이언트·현장 캐시 호환).
    //  - page=N   : {items, page, hasMore, nextPage, windowDays}
    @GetMapping("/completed")
    public ResponseEntity<?> completed(@RequestParam(required = false) Integer page) {
        int p = com.example.backend.service.CompletedOrderWindow.clampPage(page);
        java.time.LocalDateTime[] r = com.example.backend.service.CompletedOrderWindow.range(p);
        LocalDate today = LocalDate.now();
        List<Map<String, Object>> items = new ArrayList<>();
        Map<Long, Integer> evidenceCounts = loadEvidenceCounts();
        for (Order o : orderRepository.findByDeletedAtGreaterThanEqualAndDeletedAtLessThanOrderByDeletedAtDesc(r[0], r[1])) {
            Map<String, Object> item = toSummary(o, today, evidenceCounts);
            item.put("deletedAt", o.getDeletedAt() != null ? o.getDeletedAt().toString() : null);
            items.add(item);
        }
        if (page == null) return ResponseEntity.ok(items);
        boolean hasMore = orderRepository.existsByDeletedAtLessThan(r[0]);
        Map<String, Object> body = new HashMap<>();
        body.put("items", items);
        body.put("page", p);
        body.put("hasMore", hasMore);
        body.put("nextPage", hasMore ? p + 1 : null);
        body.put("windowDays", com.example.backend.service.CompletedOrderWindow.WINDOW_DAYS);
        return ResponseEntity.ok(body);
    }

    /**
     * 현장 에이전트(.fs 열기)용 — 주문번호로 거래처 폴더명·원본 PDF 파일명만 돌려준다.
     * detail 과 달리 deletedAt 상태를 따지지 않음: 작업완료 30일 이내 옛 지시서의 .fs 도 열 수 있어야 하므로.
     */
    @GetMapping("/{orderNumber}/locator")
    public ResponseEntity<?> locator(@PathVariable String orderNumber) {
        return orderRepository.findByOrderNumber(orderNumber)
                .<ResponseEntity<?>>map(o -> {
                    Map<String, Object> b = new HashMap<>();
                    b.put("orderNumber", o.getOrderNumber());
                    b.put("companyName", o.getClient() != null ? o.getClient().getCompanyName() : null);
                    b.put("networkFolderName", o.getClient() != null ? o.getClient().getNetworkFolderName() : null);
                    b.put("originalPdfFilename", o.getOriginalPdfFilename());
                    b.put("originalFsPath", o.getOriginalFsPath());
                    b.put("originalFsUid", o.getOriginalFsUid());
                    return ResponseEntity.ok(b);
                })
                .orElseGet(() -> ResponseEntity.status(HttpStatus.NOT_FOUND)
                        .body(Map.of("message", "해당 작업을 찾을 수 없습니다.")));
    }

    /**
     * PDF 프록시 — R2 의 PDF 를 서버 사이드에서 가져와 같은 출처(백엔드) 로 응답.
     * R2 버킷 자체에 CORS 를 안 열어도 fetch 기반 PDF.js 가 바이트를 받을 수 있게 함.
     * 인증 없음 — 어차피 R2 public URL 도 무인증이라 보안 수준은 동일.
     */
    @GetMapping("/{orderNumber}/pdf")
    public ResponseEntity<?> proxyPdf(
            @PathVariable String orderNumber,
            @RequestParam(value = "v", required = false) String version,
            @RequestHeader(value = "Range", required = false) String rangeHeader,
            @RequestHeader(value = "If-None-Match", required = false) String ifNoneMatch,
            @RequestHeader(value = "User-Agent", required = false) String userAgent
    ) {
        // 완료작업건(deletedAt != null)도 PDF 노출 — /completed 리스트가 이미 worksheetPdfUrl 을
        // 내보내고 있으므로 프록시도 함께 열어둔다(보안 동일).
        Order order = orderRepository.findByOrderNumber(orderNumber).orElse(null);
        if (order == null) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).build();
        }
        String pdfUrl = shouldServeOriginalPdf(userAgent)
                ? firstNonBlank(order.getWorksheetOriginalPdfUrl(), order.getWorksheetPdfUrl())
                : firstNonBlank(order.getWorksheetPdfUrl(), order.getWorksheetOriginalPdfUrl());
        if (pdfUrl == null || pdfUrl.isBlank()) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).build();
        }
        String key = extractKey(pdfUrl);
        if (key == null) {
            log.warn("PDF 프록시 — key 추출 실패 [{}], url={}", orderNumber, pdfUrl);
            return ResponseEntity.status(HttpStatus.NOT_FOUND).build();
        }

        try {
            String requestedRange = normalizeRangeHeader(rangeHeader);
            String etag = quoteEtag(Integer.toHexString(key.hashCode()));
            if (requestedRange == null && etag.equals(ifNoneMatch)) {
                HttpHeaders headers = new HttpHeaders();
                headers.setCacheControl(hasText(version)
                        ? "public, max-age=31536000, immutable"
                        : "public, max-age=300");
                headers.setETag(etag);
                headers.add(HttpHeaders.ACCEPT_RANGES, "bytes");
                headers.add(HttpHeaders.VARY, HttpHeaders.USER_AGENT + ", " + HttpHeaders.RANGE);
                return new ResponseEntity<>(headers, HttpStatus.NOT_MODIFIED);
            }
            ResponseInputStream<GetObjectResponse> stream = s3Client.getObject(
                    GetObjectRequest.builder()
                            .bucket(bucket)
                            .key(key)
                            .range(requestedRange)
                            .build()
            );
            long contentLength = stream.response().contentLength();
            HttpHeaders headers = new HttpHeaders();
            headers.setContentType(MediaType.APPLICATION_PDF);
            headers.setContentLength(contentLength);
            headers.add(HttpHeaders.ACCEPT_RANGES, "bytes");
            if (stream.response().contentRange() != null && !stream.response().contentRange().isBlank()) {
                headers.add(HttpHeaders.CONTENT_RANGE, stream.response().contentRange());
            }
            // 워처가 같은 주문에 대해 PDF 를 재업로드하면 worksheetPdfUrl(R2 키) 자체가 바뀌므로
            // 같은 프록시 URL 응답이 짧게 stale 해도 다음 fetch 시 새 PDF 가 자동으로 보인다.
            // 5분 캐시 — 같은 사용자가 반복 조회할 때 트래픽 절감 (워처 재인쇄 → 5분 내 반영).
            headers.setCacheControl(hasText(version)
                    ? "public, max-age=31536000, immutable"
                    : "public, max-age=300");
            headers.setETag(etag);
            headers.add(HttpHeaders.VARY, HttpHeaders.USER_AGENT + ", " + HttpHeaders.RANGE);
            headers.add(HttpHeaders.ACCESS_CONTROL_EXPOSE_HEADERS,
                    "Accept-Ranges, Content-Length, Content-Range, ETag");
            // 인라인 표시(첨부 다운로드 X).
            headers.setContentDispositionFormData("inline", "worksheet.pdf");
            return new ResponseEntity<>(
                    new InputStreamResource(stream),
                    headers,
                    requestedRange != null ? HttpStatus.PARTIAL_CONTENT : HttpStatus.OK
            );
        } catch (Exception e) {
            log.warn("PDF 프록시 실패 [{}/{}]: {}", orderNumber, key, e.getMessage());
            return ResponseEntity.status(HttpStatus.BAD_GATEWAY).build();
        }
    }

    /**
     * 썸네일 JPEG 프록시 — PDF 프록시(/pdf) 와 동일 패턴. R2 가 워처 PC 의 직접 GET 을 403 으로
     * 막는 환경에서 백엔드를 거쳐 받게 한다(CORS/access policy 무관). 워처 [기존 변경] 탭 그리드의
     * 1차 빠른 로드를 항상 성공시키는 게 목적 — 실패하면 PDF 폴백으로 5~10배 느려졌었음.
     */
    @GetMapping("/{orderNumber}/thumbnail")
    public ResponseEntity<?> proxyThumbnail(
            @PathVariable String orderNumber,
            @RequestParam(value = "v", required = false) String version,
            @RequestHeader(value = "If-None-Match", required = false) String ifNoneMatch
    ) {
        // 완료작업건(deletedAt != null)도 썸네일 노출 — /completed 리스트가 worksheetThumbnailUrl 을
        // 내보내므로 같은 보안 수준.
        Order order = orderRepository.findByOrderNumber(orderNumber).orElse(null);
        if (order == null) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).build();
        }
        String thumbUrl = order.getWorksheetThumbnailUrl();
        if (thumbUrl == null || thumbUrl.isBlank()) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).build();
        }
        String key = extractKey(thumbUrl);
        if (key == null) {
            log.warn("썸네일 프록시 — key 추출 실패 [{}], url={}", orderNumber, thumbUrl);
            return ResponseEntity.status(HttpStatus.NOT_FOUND).build();
        }
        try {
            String etag = quoteEtag(Integer.toHexString((key + ":" + firstNonBlank(version, thumbUrl)).hashCode()));
            if (etag.equals(ifNoneMatch)) {
                HttpHeaders headers = new HttpHeaders();
                headers.setCacheControl(hasText(version)
                        ? "public, max-age=31536000, immutable"
                        : "public, max-age=600");
                headers.setETag(etag);
                return new ResponseEntity<>(headers, HttpStatus.NOT_MODIFIED);
            }
            ResponseInputStream<GetObjectResponse> stream = s3Client.getObject(
                    GetObjectRequest.builder().bucket(bucket).key(key).build()
            );
            long contentLength = stream.response().contentLength();
            HttpHeaders headers = new HttpHeaders();
            headers.setContentType(MediaType.IMAGE_JPEG);
            headers.setContentLength(contentLength);
            // 썸네일은 worksheetUpdatedAt 갱신 시 R2 키 자체가 바뀌므로 길게 캐시해도 안전.
            headers.setCacheControl(hasText(version)
                    ? "public, max-age=31536000, immutable"
                    : "public, max-age=600");
            headers.setETag(etag);
            headers.setContentDispositionFormData("inline", "worksheet-thumb.jpg");
            return new ResponseEntity<>(new InputStreamResource(stream), headers, HttpStatus.OK);
        } catch (Exception e) {
            log.warn("썸네일 프록시 실패 [{}/{}]: {}", orderNumber, key, e.getMessage());
            return ResponseEntity.status(HttpStatus.BAD_GATEWAY).build();
        }
    }

    /**
     * 지시서 오브젝트 지오메트리(mm) JSON 프록시 — R2 의 JSON 을 백엔드를 거쳐 같은 출처로 응답.
     * 명세서 작성 화면이 이 JSON 으로 지시서 위 클릭 시 치수 오버레이를 그린다. 무인증(PDF 프록시와 동일).
     */
    @GetMapping("/{orderNumber}/objects")
    public ResponseEntity<?> proxyObjects(@PathVariable String orderNumber) {
        Order order = orderRepository.findByOrderNumber(orderNumber).orElse(null);
        if (order == null) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).build();
        }
        String url = order.getWorksheetObjectsUrl();
        if (url == null || url.isBlank()) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).build();
        }
        String key = extractKey(url);
        if (key == null) {
            log.warn("지오메트리 프록시 — key 추출 실패 [{}], url={}", orderNumber, url);
            return ResponseEntity.status(HttpStatus.NOT_FOUND).build();
        }
        try {
            ResponseInputStream<GetObjectResponse> stream = s3Client.getObject(
                    GetObjectRequest.builder().bucket(bucket).key(key).build()
            );
            long contentLength = stream.response().contentLength();
            HttpHeaders headers = new HttpHeaders();
            headers.setContentType(MediaType.APPLICATION_JSON);
            headers.setContentLength(contentLength);
            // 워처가 재인쇄하면 worksheetObjectsUrl(R2 키)이 바뀌므로 짧은 캐시면 충분.
            headers.setCacheControl("public, max-age=60");
            return new ResponseEntity<>(new InputStreamResource(stream), headers, HttpStatus.OK);
        } catch (Exception e) {
            log.warn("지오메트리 프록시 실패 [{}/{}]: {}", orderNumber, key, e.getMessage());
            return ResponseEntity.status(HttpStatus.BAD_GATEWAY).build();
        }
    }

    private String extractKey(String url) {
        if (url == null || url.isBlank()) return null;
        if (publicUrl == null || publicUrl.isBlank()) return null;
        String base = publicUrl.endsWith("/") ? publicUrl : publicUrl + "/";
        if (!url.startsWith(base)) return null;
        return url.substring(base.length());
    }

    private static boolean hasText(String value) {
        return value != null && !value.isBlank();
    }

    private static String quoteEtag(String value) {
        return "\"" + value + "\"";
    }

    private static String normalizeRangeHeader(String rangeHeader) {
        if (rangeHeader == null || rangeHeader.isBlank()) return null;
        String value = rangeHeader.trim();
        if (!value.matches("bytes=\\d*-\\d*")) return null;
        if ("bytes=-".equals(value)) return null;
        return value;
    }

    private Map<String, Object> toSummary(Order o, LocalDate today, Map<Long, Integer> evidenceCounts) {
        Map<String, Object> item = new HashMap<>();
        item.put("orderNumber", o.getOrderNumber());
        item.put("title", o.getTitle());
        item.put("companyName", o.getClient() != null ? o.getClient().getCompanyName() : null);
        item.put("dueDate", o.getDueDate() != null ? o.getDueDate().toString() : null);
        item.put("dueTime", o.getDueTime());
        item.put("deliveryMethod", o.getDeliveryMethod() != null ? o.getDeliveryMethod().name() : null);
        item.put("worksheetPdfUrl", o.getWorksheetPdfUrl());
        item.put("worksheetPdfSize", o.getWorksheetPdfSize());
        // 모바일 카드 빠른 로딩용 — 백엔드가 PDF 업로드 시 PDFBox 로 미리 만든 작은 JPEG.
        // null 이면 프론트가 기존 PDF 직접 렌더로 폴백.
        item.put("worksheetThumbnailUrl", o.getWorksheetThumbnailUrl());
        item.put("status", o.getStatus().name());
        item.put("worksheetUpdatedAt", o.getWorksheetUpdatedAt() != null ? o.getWorksheetUpdatedAt().toString() : null);
        item.put("evidenceLastUploadedAt", o.getEvidenceLastUploadedAt() != null ? o.getEvidenceLastUploadedAt().toString() : null);
        // 모바일 썸네일 우상단 [사진 N장] 배지용. 0 이면 프론트가 배지 자체를 안 그린다.
        item.put("evidenceCount", evidenceCounts == null ? 0 : evidenceCounts.getOrDefault(o.getId(), 0));
        // 카드에서 D-day 표시용. 음수면 지난 납기.
        // ChronoUnit.DAYS.between — Period.getDays() 는 "년·월 뺀 나머지 일수" 라
        // 1년 차이가 26일로 표시되던 버그(주문-260506-15: dueDate=2027-05-07 인데
        // daysUntilDue=26 으로 내려가 모바일에서 한 달 뒤로 보이던 문제) 수정.
        if (o.getDueDate() != null) {
            item.put("daysUntilDue", ChronoUnit.DAYS.between(today, o.getDueDate()));
        }
        // 모바일 뷰어 부서 필터용 태그. 워처 인쇄 다이얼로그에서 분배함 칸 클릭으로 지정.
        item.put("departmentTags", splitTags(o.getDepartmentTags()));
        // 워처가 다이얼로그에서 "이전 클릭 슬롯 그대로" 복원하기 위한 라벨 단위 저장본.
        // 모바일 뷰어는 사용 안 함(부서 필터는 위 departmentTags 만 본다).
        item.put("departmentSlots", splitTags(o.getDepartmentSlots()));
        // 워처 다이얼로그에서 "변경된 내용" 텍스트 박스를 이전에 입력한 메모로 그대로 복원하기 위함.
        // 모바일 뷰어는 detail 엔드포인트에서 별도로 받아 PDF 탭 시 노출 — list 와 detail 양쪽에 노출.
        item.put("worksheetChangeNote", o.getWorksheetChangeNote());
        // per-worker 완료 신고 목록. 모바일은 자기 worker 가 이 안에 있는지 체크해 본인 리스트에서만
        // 제외(다른 직원에겐 그대로 보임). 작업현황 탭은 이 목록을 직원별 카드로 펼친다.
        List<Map<String, Object>> wcs = new ArrayList<>();
        for (WorkerCompletion wc : o.getWorkerCompletions()) {
            Map<String, Object> entry = new HashMap<>();
            entry.put("worker", wc.getWorker());
            entry.put("completedAt", wc.getCompletedAt() != null ? wc.getCompletedAt().toString() : null);
            wcs.add(entry);
        }
        item.put("workerCompletions", wcs);
        // 현장 뷰어 [FS에서 열기] 용 — 로컬 에이전트가 거래처 네트워크 폴더에서
        // .fs 파일을 찾아 FlexiSIGN 으로 열기 위한 필드들.
        // 모바일 뷰어는 무시. originalFsPath 가 있으면 그 경로로 직행, 없으면 originalPdfFilename
        // + networkFolderName 으로 폴백 매칭. 셋 다 비면 프론트는 [FS에서 열기] 버튼 비활성.
        item.put("originalPdfFilename", o.getOriginalPdfFilename());
        item.put("originalFsPath", o.getOriginalFsPath());
        item.put("originalFsUid", o.getOriginalFsUid());
        item.put("networkFolderName", o.getClient() != null ? o.getClient().getNetworkFolderName() : null);
        return item;
    }

    /**
     * 모바일 [작업완료] — 직원이 본인 작업이 끝났음을 신고. per-worker independent.
     * body: { "worker": "신문식" }. 인증 없음(IN_PROGRESS PDF 노출과 동일한 보안 수준).
     *
     * <p>같은 직원이 같은 지시서를 두 번 누르면 두 번째는 멱등(no-op). 다른 직원이 같은 지시서를
     * 누르면 row 가 추가됨 — 다른 직원에게는 영향 없음(같은 슬롯 동료라도 그대로 보임).
     */
    @PostMapping("/{orderNumber}/worker-complete")
    public ResponseEntity<?> workerComplete(
            @PathVariable String orderNumber,
            @RequestBody Map<String, Object> body
    ) {
        String worker = body == null ? null : (body.get("worker") instanceof String s ? s.trim() : null);
        if (worker == null || worker.isBlank()) {
            return ResponseEntity.badRequest().body(Map.of("message", "worker 이름이 필요합니다."));
        }
        Order order = orderRepository.findByOrderNumber(orderNumber).orElse(null);
        if (order == null || order.getDeletedAt() != null) {
            qrScanFeed.record(worker, QrScanFeed.NOT_FOUND, orderNumber, null);
            return ResponseEntity.status(HttpStatus.NOT_FOUND)
                    .body(Map.of("message", "해당 작업지시서를 찾을 수 없습니다."));
        }
        if (order.getStatus() == Order.OrderStatus.COMPLETED) {
            qrScanFeed.record(worker, QrScanFeed.CLOSED, orderNumber, order);
            deptCallController.answerByQr(order, worker);
            return ResponseEntity.badRequest()
                    .body(Map.of("message", "이미 마감된 작업입니다."));
        }
        // QR 로 찍었으면 이 부서로 온 호출에도 '다 됐어요'
        String qrTold = deptCallController.answerByQr(order, worker);
        // (order, worker) 기준 멱등 — 같은 직원이 또 누르면 무시. 다른 직원의 row 는 그대로.
        var existing = workerCompletionRepository.findByOrder_IdAndWorker(order.getId(), worker);
        if (existing.isEmpty()) {
            WorkerCompletion wc = WorkerCompletion.builder()
                    .order(order)
                    .worker(worker)
                    .build();
            workerCompletionRepository.save(wc);
            Long eventId = recordEvent(order.getId(), worker, WorkerCompletionEvent.DONE);
            log.info("작업완료 신고 [{}] by {}", orderNumber, worker);
            // 모바일 작업현황 탭에서 "이 부서 완료되면 알려줘" 신청한 기기들에 푸시(1회성)
            // 호출에 '다 됐어요'로 답한 것이면(callId) 물어본 휴대폰엔 호출 답만 간다
            String skipEndpoint = body.get("callId") instanceof Number n
                    ? deptCallRepository.findById(n.longValue())
                            .filter(c -> c.getOrderId().equals(order.getId()))
                            .map(DeptCall::getRequesterEndpoint).orElse(null)
                    : qrTold;
            completionWatchNotifier.onCompleted(order, worker, eventId, skipEndpoint);
        }
        // QR 기계로 찍었으면 같은 부서 책상 태블릿에 "완료 처리됐어요" 창(2026-12-24 사용자)
        qrScanFeed.record(worker, existing.isEmpty() ? QrScanFeed.DONE : QrScanFeed.AGAIN, orderNumber, order);
        return ResponseEntity.ok(Map.of(
                "orderNumber", orderNumber,
                "worker", worker
        ));
    }

    /**
     * 작업완료 신고 취소 — 잘못 누른 [완료] 되돌리기. 본인이 신고한 row 만 삭제.
     * 다른 직원의 row 는 건드리지 않음. 멱등(이미 없으면 no-op).
     */
    @PostMapping("/{orderNumber}/worker-uncomplete")
    public ResponseEntity<?> workerUncomplete(
            @PathVariable String orderNumber,
            @RequestBody Map<String, Object> body
    ) {
        String worker = body == null ? null : (body.get("worker") instanceof String s ? s.trim() : null);
        if (worker == null || worker.isBlank()) {
            return ResponseEntity.badRequest().body(Map.of("message", "worker 이름이 필요합니다."));
        }
        Order order = orderRepository.findByOrderNumber(orderNumber).orElse(null);
        if (order == null || order.getDeletedAt() != null) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND)
                    .body(Map.of("message", "해당 작업지시서를 찾을 수 없습니다."));
        }
        if (order.getStatus() == Order.OrderStatus.COMPLETED) {
            return ResponseEntity.badRequest()
                    .body(Map.of("message", "이미 사무실에서 마감된 작업입니다."));
        }
        var existing = workerCompletionRepository.findByOrder_IdAndWorker(order.getId(), worker);
        existing.ifPresent(wc -> {
            workerCompletionRepository.delete(wc);
            recordEvent(order.getId(), worker, WorkerCompletionEvent.UNDO);
            log.info("작업완료 취소 [{}] by {}", orderNumber, worker);
        });
        return ResponseEntity.ok(Map.of(
                "orderNumber", orderNumber,
                "worker", worker
        ));
    }

    // 워처 알림용 기록 — 실패해도 완료/취소 자체는 그대로 되게(알림만 빠짐).
    // 반환: 남긴 기록 id(부서 완료 알림이 이 번호로 '울렸음' 표시). 실패면 null.
    private Long recordEvent(Long orderId, String worker, String type) {
        try {
            return workerCompletionEventRepository.save(WorkerCompletionEvent.builder()
                    .orderId(orderId).worker(worker).type(type).build()).getId();
        } catch (Exception e) {
            log.warn("작업완료 기록 저장 실패 [{}] {} {}: {}", orderId, worker, type, e.getMessage());
            return null;
        }
    }

    private static boolean shouldServeOriginalPdf(String userAgent) {
        if (userAgent == null || userAgent.isBlank()) return false;
        String ua = userAgent.toLowerCase();
        return ua.contains("iphone")
                || ua.contains("ipad")
                || ua.contains("ipod")
                || (ua.contains("macintosh") && ua.contains("mobile") && ua.contains("safari"));
    }

    private static String firstNonBlank(String primary, String fallback) {
        if (primary != null && !primary.isBlank()) return primary;
        if (fallback != null && !fallback.isBlank()) return fallback;
        return null;
    }

    private static List<String> splitTags(String csv) {
        if (csv == null || csv.isBlank()) return List.of();
        List<String> out = new ArrayList<>();
        for (String part : csv.split(",")) {
            String t = part.trim();
            if (!t.isEmpty()) out.add(t);
        }
        return out;
    }
}
