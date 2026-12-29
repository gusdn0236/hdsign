package com.example.backend.entity;

import jakarta.persistence.*;
import lombok.*;

import java.time.LocalDateTime;

/**
 * 휴대폰 관리자모드의 견적 요청 + 지시서 위에 손으로 쓴 견적서(사용자 2026-12-29). 주문당 1건.
 * 매핑 컬럼은 Flyway {@code V27__add_quote_note.sql} 와 1:1.
 */
@Entity
@Table(
        name = "quote_note",
        uniqueConstraints = @UniqueConstraint(name = "uq_quote_note_order_id", columnNames = "order_id")
)
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class QuoteNote {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "order_id", nullable = false)
    private Long orderId;

    /** 견적을 기다리는 중 — 카드 빨간 느낌표. 견적서를 저장하면 꺼진다. */
    @Column(name = "requested", nullable = false)
    private boolean requested;

    @Column(name = "requested_by", length = 50)
    private String requestedBy;

    @Column(name = "requested_at")
    private LocalDateTime requestedAt;

    @Column(name = "written_by", length = 50)
    private String writtenBy;

    @Column(name = "written_at")
    private LocalDateTime writtenAt;

    /** 지시서+글씨를 합친 사진(R2) 주소 JSON 배열. */
    @Column(name = "image_urls", columnDefinition = "TEXT")
    private String imageUrls;

    /** 종이에 쓴 견적서를 찍어 올린 사진(R2) 주소 JSON 배열 — 그린 견적서와 따로. */
    @Column(name = "photo_urls", columnDefinition = "TEXT")
    private String photoUrls;

    /** 다시 열어 고칠 수 있게 남기는 획 좌표. */
    @Column(name = "drawing_json", columnDefinition = "LONGTEXT")
    private String drawingJson;
}
