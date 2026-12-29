package com.example.backend.repository;

import com.example.backend.entity.QuoteNote;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;

public interface QuoteNoteRepository extends JpaRepository<QuoteNote, Long> {
    Optional<QuoteNote> findByOrderId(Long orderId);

    /** 견적요청 중인 지시서 번호 — 작업중 전부 + from 이후에 완료된 것(카드로 볼 수 있는 범위). */
    @Query("select o.orderNumber from QuoteNote q, Order o where o.id = q.orderId and q.requested = true "
            + "and (o.deletedAt is null or o.deletedAt >= :from)")
    List<String> findAskedOrderNumbers(@Param("from") LocalDateTime from);

    void deleteByOrderId(Long orderId);
}
