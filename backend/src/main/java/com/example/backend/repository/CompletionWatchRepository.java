package com.example.backend.repository;

import com.example.backend.entity.CompletionWatch;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;

public interface CompletionWatchRepository extends JpaRepository<CompletionWatch, Long> {
    List<CompletionWatch> findByOrderId(Long orderId);

    List<CompletionWatch> findByEndpoint(String endpoint);

    Optional<CompletionWatch> findFirstByOrderIdAndDeptKeyAndEndpoint(Long orderId, String deptKey, String endpoint);

    long countByEndpoint(String endpoint);

    // 사무실 신청 — 아직 안 울린 것(웹 작업현황 점에 🔔 표시)
    List<CompletionWatch> findByEndpointAndFiredEventIdIsNull(String endpoint);

    // 사무실 신청 — 울린 것(웹 팝업용, 이 완료기록 뒤)
    List<CompletionWatch> findByEndpointAndFiredEventIdGreaterThanOrderByFiredEventIdAsc(String endpoint, Long afterEventId);

    List<CompletionWatch> findByEndpointAndFiredEventIdIn(String endpoint, java.util.Collection<Long> eventIds);

    // 파생 delete 는 트랜잭션이 자동으로 안 붙는다(PushSubscriptionRepository 참고).
    @Transactional
    void deleteByOrderIdAndDeptKeyAndEndpoint(Long orderId, String deptKey, String endpoint);

    @Transactional
    void deleteByOrderIdAndDeptKeyAndEndpointAndFiredEventIdIsNull(Long orderId, String deptKey, String endpoint);

    @Transactional
    void deleteByCreatedAtBefore(LocalDateTime cutoff);
}
