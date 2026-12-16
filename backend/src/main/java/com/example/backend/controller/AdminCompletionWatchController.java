package com.example.backend.controller;

import com.example.backend.entity.CompletionWatch;
import com.example.backend.entity.Order;
import com.example.backend.repository.CompletionWatchRepository;
import com.example.backend.repository.OrderRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 웹 작업현황 → 부서 점 눌러 "'에폭시' 완료되면 알려드릴까요?" (2026-12-16 사용자).
 * 사무실 공용 신청(endpoint=OFFICE) — 그 부서 QR 기계나 그 부서 사람이 완료하면 '울렸음'이 남고,
 * 워처는 작업 완료 조회(worker-completion-events/recent)에 얹어, 웹은 아래 /fired 로 받아 팝업.
 */
@RestController
@RequestMapping("/api/admin/completion-watches")
@RequiredArgsConstructor
public class AdminCompletionWatchController {

    private static final int MAX_NAMES = 30;

    private final CompletionWatchRepository watchRepository;
    private final OrderRepository orderRepository;

    // 아직 안 울린 사무실 신청 → [{orderNumber, deptKey}] (점에 🔔 표시용)
    @GetMapping
    public ResponseEntity<?> active() {
        List<Map<String, String>> out = watchRepository.findByEndpointAndFiredEventIdIsNull(CompletionWatch.OFFICE).stream()
                .map(w -> Map.of("orderNumber", w.getOrderNumber(), "deptKey", w.getDeptKey()))
                .toList();
        return ResponseEntity.ok(out);
    }

    // 웹 팝업용 — afterEventId 없으면 기준점만 {lastEventId}. 있으면 그 뒤 울린 것들.
    @GetMapping("/fired")
    public ResponseEntity<?> fired(@RequestParam(required = false) Long afterEventId) {
        Map<String, Object> body = new HashMap<>();
        List<CompletionWatch> list = watchRepository.findByEndpointAndFiredEventIdGreaterThanOrderByFiredEventIdAsc(
                CompletionWatch.OFFICE, afterEventId == null ? 0L : afterEventId);
        long last = afterEventId == null ? 0L : afterEventId;
        for (CompletionWatch w : list) last = Math.max(last, w.getFiredEventId());
        body.put("lastEventId", last);
        if (afterEventId == null) {
            body.put("items", List.of());
            return ResponseEntity.ok(body);
        }
        List<Map<String, Object>> items = new ArrayList<>();
        for (CompletionWatch w : list) {
            Order o = orderRepository.findById(w.getOrderId()).orElse(null);
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("eventId", w.getFiredEventId());
            m.put("orderId", w.getOrderId());
            m.put("orderNumber", w.getOrderNumber());
            m.put("deptKey", w.getDeptKey());
            m.put("deptLabel", w.getDeptLabel());
            m.put("worker", w.getFiredBy());
            m.put("clientCompanyName", o != null && o.getClient() != null ? o.getClient().getCompanyName() : null);
            m.put("title", o != null ? o.getTitle() : null);
            items.add(m);
        }
        body.put("items", items);
        return ResponseEntity.ok(body);
    }

    // body: { orderNumber, deptKey, deptLabel, matchNames: [...] }
    @PostMapping
    public ResponseEntity<?> watch(@RequestBody Map<String, Object> body) {
        String orderNumber = str(body.get("orderNumber"));
        String deptKey = str(body.get("deptKey"));
        String deptLabel = str(body.get("deptLabel"));
        if (orderNumber == null || deptKey == null || deptLabel == null
                || deptKey.length() > 32 || deptLabel.length() > 64) {
            return ResponseEntity.badRequest().body(Map.of("message", "orderNumber·deptKey·deptLabel 이 필요합니다."));
        }
        Set<String> names = new LinkedHashSet<>();
        if (body.get("matchNames") instanceof List<?> list) {
            for (Object o : list) {
                String n = str(o);
                if (n != null && n.length() <= 64 && !n.contains(",")) names.add(n);
                if (names.size() >= MAX_NAMES) break;
            }
        }
        if (names.isEmpty()) return ResponseEntity.badRequest().body(Map.of("message", "matchNames 가 필요합니다."));
        Order order = orderRepository.findByOrderNumber(orderNumber).orElse(null);
        if (order == null || order.getDeletedAt() != null) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("message", "해당 작업지시서를 찾을 수 없습니다."));
        }
        // 같은 지시서·부서에 아직 안 울린 신청이 있으면 그대로
        boolean exists = watchRepository.findByOrderId(order.getId()).stream()
                .anyMatch(w -> w.isOffice() && w.getFiredEventId() == null && deptKey.equals(w.getDeptKey()));
        if (!exists) {
            watchRepository.save(CompletionWatch.builder()
                    .orderId(order.getId())
                    .orderNumber(orderNumber)
                    .deptKey(deptKey)
                    .deptLabel(deptLabel)
                    .matchNames(String.join(",", names))
                    .endpoint(CompletionWatch.OFFICE)
                    .createdAt(LocalDateTime.now())
                    .build());
        }
        return ResponseEntity.ok(Map.of("deptKey", deptKey));
    }

    // body: { orderNumber, deptKey } — 안 울린 신청 취소
    @DeleteMapping
    public ResponseEntity<?> unwatch(@RequestBody Map<String, Object> body) {
        String orderNumber = str(body.get("orderNumber"));
        String deptKey = str(body.get("deptKey"));
        if (orderNumber == null || deptKey == null) {
            return ResponseEntity.badRequest().body(Map.of("message", "orderNumber·deptKey 가 필요합니다."));
        }
        orderRepository.findByOrderNumber(orderNumber).ifPresent(o ->
                watchRepository.deleteByOrderIdAndDeptKeyAndEndpointAndFiredEventIdIsNull(o.getId(), deptKey, CompletionWatch.OFFICE));
        return ResponseEntity.status(HttpStatus.NO_CONTENT).build();
    }

    private static String str(Object o) {
        return o instanceof String s && !s.isBlank() ? s.trim() : null;
    }
}
