package com.example.backend.controller;

import com.example.backend.autoquote.analytics.SalesAnalyticsService;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;


/**
 * 매출분석 대시보드 — 홈페이지 완료 명세서 집계 통계를 관리자에게 서빙(30분마다 자동 재집계).
 */
@RestController
@RequestMapping("/api/admin/analytics")
@PreAuthorize("hasRole('ADMIN')")
public class AdminAnalyticsController {

    private final SalesAnalyticsService analyticsService;

    public AdminAnalyticsController(SalesAnalyticsService analyticsService) {
        this.analyticsService = analyticsService;
    }

    /** 고른 달(ym=2026-12, 없으면 이번 달) + 지난달 명세서. */
    @GetMapping("/month")
    public ResponseEntity<?> month(@RequestParam(required = false) String ym) {
        return ResponseEntity.ok(analyticsService.month(ym));
    }

    /** 30분 자동 주기를 기다리지 않고 지금 다시 모으기. */
    @PostMapping("/month/refresh")
    public ResponseEntity<?> refresh(@RequestParam(required = false) String ym) {
        return ResponseEntity.ok(analyticsService.refresh(ym));
    }

    /** 고른 해(year=2026, 없으면 올해) + 지난해 명세서. */
    @GetMapping("/year")
    public ResponseEntity<?> year(@RequestParam(required = false) Integer year) {
        return ResponseEntity.ok(analyticsService.year(year));
    }

    @PostMapping("/year/refresh")
    public ResponseEntity<?> refreshYear(@RequestParam(required = false) Integer year) {
        return ResponseEntity.ok(analyticsService.refreshYear(year));
    }
}
