package com.example.backend.entity;

import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.CreationTimestamp;

import java.time.LocalDateTime;

/**
 * 이지폼 저장 → '지시서만 연결'(반영 대기). 이지폼 명세서(사업자·발행일·합계)와 홈페이지 지시서 번호들만 기억하고,
 * 실제 반영(이지폼 표 읽기·비고 적기·홈페이지 명세서 덮어쓰기)은 나중에 [반영 대기 한꺼번에 반영]에서 한다(사용자 2026-12-14).
 * 매핑 컬럼은 Flyway {@code V26__add_easyform_pending_link.sql} 와 1:1.
 */
@Entity
@Table(name = "easyform_pending_link")
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class EasyformPendingLink {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    /** 'corp'(주식회사) | 'personal'(개인) — 어느 이지폼에 저장했나. */
    @Column(name = "ef_biz", nullable = false, length = 16)
    private String efBiz;

    @Column(name = "ef_biz_name", length = 100)
    private String efBizName;

    /** 이지폼 발행일 'YYYY.MM.DD'. */
    @Column(name = "ef_date", nullable = false, length = 16)
    private String efDate;

    /** 이지폼 합계(숫자 글자). */
    @Column(name = "ef_total", nullable = false, length = 32)
    private String efTotal;

    @Column(name = "ef_client", length = 200)
    private String efClient;

    @Column(name = "ef_biz_no", length = 32)
    private String efBizNo;

    /** 첫 품목(이지폼 목록 글자) — 같은 날 같은 합계 명세서가 여럿일 때 가려내기용. */
    @Column(name = "first_item", length = 200)
    private String firstItem;

    /** 고른 지시서 주문번호들(쉼표, 맨 앞 = 대표). */
    @Column(name = "order_numbers", nullable = false, length = 500)
    private String orderNumbers;

    @Column(name = "editor_name", length = 100)
    private String editorName;

    @CreationTimestamp
    @Column(name = "created_at", nullable = false, updatable = false)
    private LocalDateTime createdAt;
}
