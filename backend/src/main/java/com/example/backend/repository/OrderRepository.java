package com.example.backend.repository;

import com.example.backend.entity.Order;
import com.example.backend.entity.ClientUser;
import org.springframework.data.jpa.repository.EntityGraph;
import org.springframework.data.jpa.repository.JpaRepository;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;

public interface OrderRepository extends JpaRepository<Order, Long> {
    // OrderDto.toResponse() 가 client.companyName + files 목록을 모두 직렬화하므로
    // EntityGraph 로 한 쿼리에 같이 끌어와 N+1 제거. 주문이 누적될수록 효과 큼.
    @EntityGraph(attributePaths = {"client", "files"})
    List<Order> findByClientAndDeletedAtIsNullOrderByCreatedAtDesc(ClientUser client);

    // 거래처 삭제 가능 여부 판단용 — soft-delete 된 주문도 client_id FK 가 살아있어 포함해서 센다.
    // 요청 밖(스케줄러)에서 거래처 이름까지 읽을 때
    @EntityGraph(attributePaths = {"client"})
    Optional<Order> findWithClientById(Long id);

    long countByClient(ClientUser client);

    // 거래처 통합 시 client_id 재지정용 — soft-delete 포함 전체.
    List<Order> findByClient(ClientUser client);

    Optional<Order> findByOrderNumber(String orderNumber);

    @EntityGraph(attributePaths = {"client", "files"})
    List<Order> findByDeletedAtIsNullOrderByCreatedAtDesc();

    // 작업완료(휴지통) 목록 — 30일 후 자동 완전삭제 대상. 별도 아카이브 상태는 없음.
    @EntityGraph(attributePaths = {"client", "files"})
    List<Order> findByDeletedAtIsNotNullOrderByDeletedAtDesc();

    // 명세서 검색 결과(order_id 묶음) → 카드용 주문. client/files 같이 끌어와 N+1 회피.
    @EntityGraph(attributePaths = {"client", "files"})
    List<Order> findByIdIn(java.util.Collection<Long> ids);

    // 작업완료 목록 30일 창 단위 조회(CompletedOrderWindow) — [from, to).
    @EntityGraph(attributePaths = {"client", "files"})
    List<Order> findByDeletedAtGreaterThanEqualAndDeletedAtLessThanOrderByDeletedAtDesc(
            LocalDateTime from, LocalDateTime to);

    // 창보다 더 옛날 작업완료가 남아 있는지 — '더보기' 표시 여부.
    boolean existsByDeletedAtLessThan(LocalDateTime t);

    long countByDeletedAtIsNotNull();

    // 자동 완전삭제 스케줄러용 (보관기간 = CompletedOrderWindow.RETENTION_DAYS).
    List<Order> findByDeletedAtBefore(LocalDateTime cutoff);

    // 매일 오전 10시 자동 작업완료 스케줄러용 — 납기 지난 '작업중' 건만 대상.
    // (접수/이미 완료 건은 제외, 휴지통 안 간 것만. 프론트 '완료 검토(지연)' 목록과 같은 dueDate < 오늘 기준.)
    List<Order> findByStatusAndDeletedAtIsNullAndDueDateBefore(
            Order.OrderStatus status, java.time.LocalDate date);

    // 발주번호 채번에 사용 — count(11) + 1 = 12 라도 중간에 삭제로 빈 슬롯이 생기면
    // 이미 -12 가 존재해 unique 충돌이 났다(2026-05-06). MAX(suffix) + 1 로 바꾸기 위해
    // 같은 prefix 의 모든 번호를 가져와 Java 에서 max 계산. 하루 최대 ~수십 건이라 비용 미미.
    List<Order> findByOrderNumberStartingWith(String prefix);

    // 이지폼 저장 자동반영 — 명세서 발행일(=보통 납기) 근처 지시서 후보(작업중+작업완료 모두).
    @EntityGraph(attributePaths = {"client", "files"})
    List<Order> findByDueDateBetween(java.time.LocalDate from, java.time.LocalDate to);

    // 이지폼 저장 자동반영 — 합친 명세서에 더할 '같은 거래처' 지시서(등록일 기준 최근 것).
    @EntityGraph(attributePaths = {"client", "files"})
    List<Order> findByClient_IdAndCreatedAtAfter(Long clientId, LocalDateTime after);

    // 납기 없는 지시서 — 등록일로 후보.
    @EntityGraph(attributePaths = {"client", "files"})
    List<Order> findByDueDateIsNullAndCreatedAtBetween(LocalDateTime from, LocalDateTime to);

    // 명세서 탭 똑똑한 검색 — 주문번호 칩만 있을 때(부분일치, 최신 등록순 300건).
    List<Order> findTop300ByOrderNumberContainingOrderByCreatedAtDesc(String part);

    // 이지폼 저장 반영 [＋ 다른 지시서 추가] 찾기 — 거래처명/제목 부분일치(최신 등록순 200건, 날짜 무관).
    List<Order> findTop200ByClient_CompanyNameContainingIgnoreCaseOrderByCreatedAtDesc(String part);
    List<Order> findTop200ByTitleContainingIgnoreCaseOrderByCreatedAtDesc(String part);

    // 백필 — worksheetPdfUrl 은 있는데 worksheetThumbnailUrl 이 비어있는 주문.
    // admin POST /backfill-worksheet-thumbnails 에서 페이지 단위로 처리.
    List<Order> findByWorksheetPdfUrlIsNotNullAndWorksheetThumbnailUrlIsNullOrderByCreatedAtDesc(
            org.springframework.data.domain.Pageable pageable);

    long countByWorksheetPdfUrlIsNotNullAndWorksheetThumbnailUrlIsNull();

    // 백필 — worksheetPdfUrl 이 있는 활성 주문 전체. admin POST /backfill-worksheet-flatten
    // 에서 페이지 단위로 처리해 기존 PDF 를 단일 이미지/페이지 구조로 재저장한다.
    // "이미 평탄화됨" 마커 컬럼은 두지 않음 — 재처리해도 시각적 결과 동일하고 비용 미미.
    List<Order> findByWorksheetPdfUrlIsNotNullAndDeletedAtIsNullOrderByCreatedAtDesc(
            org.springframework.data.domain.Pageable pageable);

    long countByWorksheetPdfUrlIsNotNullAndDeletedAtIsNull();
}
