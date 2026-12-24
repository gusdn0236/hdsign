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

import java.time.LocalDateTime;

/**
 * 부서 호출 1건(2026-12-18 사용자) — 작업현황 점을 눌러 [📢 호출] → 그 부서 책상 태블릿이 띵동 울리고
 * "다 됐어요 / 5분 / 15분 / 30분 / 아직" 중 하나로 답한다. 답은 물어본 사람에게 돌아간다
 * (휴대폰 = 푸시 + 화면, 사무실 웹 = 화면 조회).
 *
 * <p>'완료 알림'(CompletionWatch)과는 별개 — 그건 기다렸다가 받는 것, 이건 지금 묻는 것.
 * 다만 "5분 뒤" 같은 답이 오면 물어본 사람 앞으로 완료 알림을 자동으로 하나 걸어 준다(matchNames 재사용).
 */
@Entity
@Table(name = "dept_calls", indexes = {
        @Index(name = "idx_dept_call_status", columnList = "status,createdAt")
})
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class DeptCall {

    public static final String PENDING = "PENDING";
    public static final String ANSWERED = "ANSWERED";
    public static final String CANCELED = "CANCELED";
    public static final String EXPIRED = "EXPIRED";
    // 태블릿에서 ✕ — 답장 없이 닫음
    public static final String CLOSED = "CLOSED";

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false)
    private Long orderId;

    @Column(nullable = false, length = 64)
    private String orderNumber;

    // 프론트 DEPARTMENTS key / 이름 (예: paint / 도장실)
    @Column(nullable = false, length = 32)
    private String deptKey;

    @Column(nullable = false, length = 64)
    private String deptLabel;

    // 이 부서 책상 태블릿 이름들, 쉼표 구분 (예: "태블릿 도장실"). 배송팀처럼 여러 대일 수 있음.
    @Column(nullable = false, length = 500)
    private String tablets;

    // 이 부서를 완료시키는 이름들(완료 알림 자동 신청용), 쉼표 구분
    @Column(nullable = false, length = 1000)
    private String matchNames;

    // 물어본 사람(휴대폰 직원 이름, 책상 태블릿 이름 또는 '사무실')
    @Column(nullable = false, length = 64)
    private String requester;

    // 물어본 기기 푸시 주소. 사무실 웹 = CompletionWatch.OFFICE, 푸시 안 되는 기기 = null
    @Column(length = 500)
    private String requesterEndpoint;

    @Column(nullable = false, length = 16)
    private String status;

    // DONE / MIN5 / MIN15 / MIN30 / NOT_YET
    @Column(length = 16)
    private String answer;

    // 답한 태블릿 이름
    @Column(length = 64)
    private String answeredBy;

    @Column(nullable = false)
    private LocalDateTime createdAt;

    // 마지막으로 울린 시각 — [다시 울리기] 누르면 갱신, 태블릿은 이 값이 바뀌면 다시 띵동
    @Column(nullable = false)
    private LocalDateTime ringAt;

    @Column
    private LocalDateTime answeredAt;

    // 호출창을 띄우고 있던 태블릿이 꺼진 시각(답은 아직 — 켜면 다시 뜨고 답할 수 있음). 다시 물어보면 비움.
    @Column
    private LocalDateTime lostAt;
}
