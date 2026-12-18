package com.example.backend.repository;

import com.example.backend.entity.DeptCall;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;

public interface DeptCallRepository extends JpaRepository<DeptCall, Long> {

    List<DeptCall> findByStatusAndCreatedAtAfterOrderByCreatedAtAsc(String status, LocalDateTime after);

    Optional<DeptCall> findFirstByOrderIdAndDeptKeyAndStatusOrderByIdDesc(Long orderId, String deptKey, String status);

    @Transactional
    void deleteByCreatedAtBefore(LocalDateTime cutoff);
}
