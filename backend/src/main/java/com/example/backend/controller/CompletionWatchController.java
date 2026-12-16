package com.example.backend.controller;

import com.example.backend.entity.CompletionWatch;
import com.example.backend.entity.Order;
import com.example.backend.repository.CompletionWatchRepository;
import com.example.backend.repository.OrderRepository;
import com.example.backend.repository.PushSubscriptionRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.LocalDateTime;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 모바일 작업현황 탭 → 부서 점 눌러 "완료되면 알려드릴까요?" (2026-12-16 사용자).
 * 인증 없음(다른 /api/public/worksheets 와 같은 수준). 대신 실제 등록된 푸시 구독(endpoint)만 받는다
 * — 아무 문자열로 신청을 쌓지 못하게.
 */
@RestController
@RequestMapping("/api/public")
@RequiredArgsConstructor
public class CompletionWatchController {

    private static final int MAX_PER_DEVICE = 200;
    private static final int MAX_NAMES = 30;

    private final CompletionWatchRepository watchRepository;
    private final OrderRepository orderRepository;
    private final PushSubscriptionRepository pushSubscriptionRepository;

    // 이 기기가 걸어둔 알림 전부 → [{orderNumber, deptKey}] — 모바일 작업현황 탭을 열 때 한 번.
    @GetMapping("/completion-watches")
    public ResponseEntity<?> list(@RequestParam(required = false) String endpoint) {
        if (endpoint == null || endpoint.isBlank() || CompletionWatch.OFFICE.equals(endpoint.trim())) return ResponseEntity.ok(List.of());
        List<Map<String, String>> out = watchRepository.findByEndpoint(endpoint.trim()).stream()
                .map(w -> Map.of("orderNumber", w.getOrderNumber(), "deptKey", w.getDeptKey()))
                .toList();
        return ResponseEntity.ok(out);
    }

    // body: { endpoint, deptKey, deptLabel, matchNames: [...] }
    @PostMapping("/worksheets/{orderNumber}/completion-watches")
    public ResponseEntity<?> watch(@PathVariable String orderNumber, @RequestBody Map<String, Object> body) {
        String endpoint = str(body.get("endpoint"));
        String deptKey = str(body.get("deptKey"));
        String deptLabel = str(body.get("deptLabel"));
        if (endpoint == null || deptKey == null || deptLabel == null
                || deptKey.length() > 32 || deptLabel.length() > 64) {
            return ResponseEntity.badRequest().body(Map.of("message", "endpoint·deptKey·deptLabel 이 필요합니다."));
        }
        Set<String> names = new LinkedHashSet<>();
        if (body.get("matchNames") instanceof List<?> list) {
            for (Object o : list) {
                String n = str(o);
                if (n != null && n.length() <= 64 && !n.contains(",")) names.add(n);
                if (names.size() >= MAX_NAMES) break;
            }
        }
        if (names.isEmpty()) {
            return ResponseEntity.badRequest().body(Map.of("message", "matchNames 가 필요합니다."));
        }
        if (pushSubscriptionRepository.findByEndpoint(endpoint).isEmpty()) {
            return ResponseEntity.badRequest().body(Map.of("message", "알림이 등록된 기기가 아닙니다."));
        }
        Order order = orderRepository.findByOrderNumber(orderNumber).orElse(null);
        if (order == null || order.getDeletedAt() != null) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("message", "해당 작업지시서를 찾을 수 없습니다."));
        }
        if (order.getStatus() == Order.OrderStatus.COMPLETED) {
            return ResponseEntity.badRequest().body(Map.of("message", "이미 마감된 작업입니다."));
        }
        var existing = watchRepository.findFirstByOrderIdAndDeptKeyAndEndpoint(order.getId(), deptKey, endpoint);
        if (existing.isEmpty()) {
            if (watchRepository.countByEndpoint(endpoint) >= MAX_PER_DEVICE) {
                return ResponseEntity.badRequest().body(Map.of("message", "알림 신청이 너무 많아요."));
            }
            watchRepository.save(CompletionWatch.builder()
                    .orderId(order.getId())
                    .orderNumber(orderNumber)
                    .deptKey(deptKey)
                    .deptLabel(deptLabel)
                    .matchNames(String.join(",", names))
                    .endpoint(endpoint)
                    .createdAt(LocalDateTime.now())
                    .build());
        }
        return ResponseEntity.ok(Map.of("deptKey", deptKey));
    }

    // body: { endpoint, deptKey } — 알림 신청 취소
    @DeleteMapping("/worksheets/{orderNumber}/completion-watches")
    public ResponseEntity<?> unwatch(@PathVariable String orderNumber, @RequestBody Map<String, Object> body) {
        String endpoint = str(body.get("endpoint"));
        String deptKey = str(body.get("deptKey"));
        if (endpoint == null || deptKey == null || CompletionWatch.OFFICE.equals(endpoint)) {
            return ResponseEntity.badRequest().body(Map.of("message", "endpoint·deptKey 가 필요합니다."));
        }
        orderRepository.findByOrderNumber(orderNumber)
                .ifPresent(o -> watchRepository.deleteByOrderIdAndDeptKeyAndEndpoint(o.getId(), deptKey, endpoint));
        return ResponseEntity.status(HttpStatus.NO_CONTENT).build();
    }

    private static String str(Object o) {
        return o instanceof String s && !s.isBlank() ? s.trim() : null;
    }
}
