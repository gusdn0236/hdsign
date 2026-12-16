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
 * 부서 완료 알림 신청 1건(2026-12-16 사용자) — 모바일 작업현황 탭에서 부서 점을 눌러
 * "'도장실' 완료되면 알려드릴까요?" → 예. 그 부서가 완료되면(작업완료 신고) 이 기기(endpoint)로 푸시 1번 보내고 지운다.
 *
 * <p>어느 완료가 '그 부서 완료'인지는 프론트의 작업현황 규칙(data/workProgress.js)과 같아야 해서,
 * 신청할 때 프론트가 그 부서를 완료시키는 이름들(matchNames = 부서 사람들 + 그 부서 QR 기계 이름)을 같이 보낸다.
 * 서버는 완료 신고의 worker 가 그 안에 있으면 발송 — 부서표를 서버에 따로 두지 않는다.
 */
@Entity
@Table(name = "completion_watches", indexes = {
        @Index(name = "idx_completion_watch_order", columnList = "orderId")
})
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class CompletionWatch {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false)
    private Long orderId;

    @Column(nullable = false, length = 64)
    private String orderNumber;

    // 프론트 DEPARTMENTS key (예: paint)
    @Column(nullable = false, length = 32)
    private String deptKey;

    // 알림 문구용 (예: 도장실)
    @Column(nullable = false, length = 64)
    private String deptLabel;

    // 이 부서를 완료시키는 이름들, 쉼표 구분 (예: "왕종길,QR 도장실")
    @Column(nullable = false, length = 1000)
    private String matchNames;

    @Column(nullable = false, length = 500)
    private String endpoint;

    @Column(nullable = false)
    private LocalDateTime createdAt;

    // ── 사무실(웹 작업현황) 신청만 — endpoint = OFFICE (2026-12-16 사용자) ──
    // 푸시 대신 '울렸음'을 남겨 두면 워처(작업 완료 조회에 얹어)와 웹 화면이 받아 가서 팝업.
    public static final String OFFICE = "OFFICE";

    // 울린 완료 기록(worker_completion_events.id). null = 아직 안 울림.
    @Column
    private Long firedEventId;

    @Column
    private LocalDateTime firedAt;

    // 완료한 이름(사람 또는 'QR 에폭시')
    @Column(length = 64)
    private String firedBy;

    public boolean isOffice() {
        return OFFICE.equals(endpoint);
    }
}
