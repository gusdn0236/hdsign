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
 * 지시서 인쇄 요청(사용자 2026-12-15) — 현장 프로그램·모바일 지시서에서 [인쇄 요청] →
 * 사무실 워처에 팝업 → 아무 PC 에서나 [인쇄하기] 누르면 그 PC 프린터로 1장.
 * 먼저 누른 PC 하나만 인정(claim 은 status=PENDING 일 때만 바뀌는 UPDATE 한 줄).
 * order_id 는 FK 없이 숫자만(주문 하드 삭제돼도 기록은 남게). 한 건 수십 바이트.
 */
@Entity
@Table(name = "print_requests",
        indexes = {
                @Index(name = "idx_pr_order", columnList = "order_id"),
                @Index(name = "idx_pr_status", columnList = "status")
        })
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class PrintRequest {

    public static final String PENDING = "PENDING";
    public static final String PRINTED = "PRINTED";
    public static final String CANCELED = "CANCELED";
    /** 사무실이 요청 삭제(거절) — 워처 우클릭 [요청 삭제하기](2026-12-15) */
    public static final String DISMISSED = "DISMISSED";

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "order_id", nullable = false)
    private Long orderId;

    @Column(name = "order_number", nullable = false, length = 50)
    private String orderNumber;

    /** 요청한 사람(담당 이름) — 없으면 '현장' */
    @Column(nullable = false, length = 50)
    private String requester;

    /** FIELD = 현장 프로그램, MOBILE = 모바일 지시서 */
    @Column(nullable = false, length = 10)
    private String source;

    @Column(nullable = false, length = 10)
    private String status;

    /** 인쇄한 PC 이름 */
    @Column(name = "printed_by", length = 100)
    private String printedBy;

    /** 요청 장수(1~10). null = 1장(이 칸 생기기 전 요청) */
    @Column(name = "copies")
    private Integer copies;

    /** 요청한 기기의 웹푸시 주소(알림 켠 기기만) — 인쇄되면 이 기기로 '가져가세요' 알림 */
    @Column(name = "push_endpoint", length = 500)
    private String pushEndpoint;

    @Column(name = "printed_at")
    private LocalDateTime printedAt;

    @CreationTimestamp
    @Column(nullable = false, updatable = false)
    private LocalDateTime createdAt;
}
