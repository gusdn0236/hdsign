package com.example.backend.repository;

import com.example.backend.entity.DeptCall;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;

public interface DeptCallRepository extends JpaRepository<DeptCall, Long> {

    List<DeptCall> findByStatusAndCreatedAtAfterOrderByCreatedAtAsc(String status, LocalDateTime after);

    Optional<DeptCall> findFirstByOrderIdAndDeptKeyAndStatusOrderByIdDesc(Long orderId, String deptKey, String status);

    List<DeptCall> findByOrderIdAndStatus(Long orderId, String status);

    // 그 사이 답한 것을 덮지 않게 조건부로 한 칸만 바꾼다. 바뀐 줄 수(0/1).
    @Transactional
    @Modifying
    @Query("update DeptCall c set c.lostAt = :now where c.id = :id and c.status = 'PENDING' and c.lostAt is null")
    int markLost(@Param("id") Long id, @Param("now") LocalDateTime now);

    @Transactional
    void deleteByCreatedAtBefore(LocalDateTime cutoff);
}
