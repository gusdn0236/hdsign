package com.example.backend.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;
import org.hibernate.annotations.CreationTimestamp;

import java.time.LocalDateTime;

/**
 * 작업완료 / 완료취소 기록(쌓기만 함) — 사무실 워처 '작업 완료' 알림용.
 * worker_completions 는 취소하면 row 가 지워져 워처가 취소를 알 수 없어서 따로 둔다.
 * order_id 는 FK 없이 숫자만(주문이 하드 삭제돼도 기록은 남게). 한 건 수십 바이트라 쌓여도 부담 없음.
 */
@Entity
@Table(name = "worker_completion_events",
        indexes = @Index(name = "idx_wce_order", columnList = "order_id"))
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class WorkerCompletionEvent {

    public static final String DONE = "DONE";
    public static final String UNDO = "UNDO";

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "order_id", nullable = false)
    private Long orderId;

    @Column(nullable = false, length = 50)
    private String worker;

    /** DONE = 완료, UNDO = 완료취소 */
    @Column(nullable = false, length = 10)
    private String type;

    @CreationTimestamp
    @Column(nullable = false, updatable = false)
    private LocalDateTime createdAt;
}
