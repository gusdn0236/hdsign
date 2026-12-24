package com.example.backend.controller;

import com.example.backend.service.QrScanFeed;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

/**
 * 책상 태블릿이 2초마다 — 같은 부서 QR 기계가 방금 찍은 것. DB 를 안 건드려 자주 물어도 가볍다.
 * after 없이 부르면(앱을 막 켬) 지금 번호만 주고 지난 것은 안 준다.
 */
@RestController
@RequiredArgsConstructor
public class QrScanController {

    private final QrScanFeed feed;

    @GetMapping("/api/public/qr-scans")
    public Map<String, Object> scans(@RequestParam String machine, @RequestParam(required = false) Long after) {
        // 번호를 먼저 읽으면 그 사이 찍힌 것이 다음 조회에 또 올 수 있어, 받은 것의 마지막 번호로 맞춘다
        long cursor = after == null ? feed.cursor() : after;
        List<QrScanFeed.Scan> scans = after == null ? List.of() : feed.since(machine.trim(), after);
        if (!scans.isEmpty()) cursor = scans.get(scans.size() - 1).id();
        return Map.of("cursor", cursor, "scans", scans);
    }
}
