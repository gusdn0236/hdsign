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

    // 파생 delete 는 트랜잭션이 자동으로 안 붙는다(PushSubscriptionRepository 참고).
    @Transactional
    void deleteByOrderIdAndDeptKeyAndEndpoint(Long orderId, String deptKey, String endpoint);

    @Transactional
    void deleteByCreatedAtBefore(LocalDateTime cutoff);
}
