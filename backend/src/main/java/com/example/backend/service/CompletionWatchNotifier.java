package com.example.backend.service;

import com.example.backend.entity.CompletionWatch;
import com.example.backend.entity.Order;
import com.example.backend.entity.PushSubscription;
import com.example.backend.repository.CompletionWatchRepository;
import com.example.backend.repository.PushSubscriptionRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.time.LocalDateTime;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 부서 완료 알림 발송(2026-12-16 사용자) — 작업완료 신고(휴대폰·QR 기계)가 들어오면
 * 그 지시서에 걸린 알림 신청 중 이 이름이 '그 부서를 완료시키는 이름'인 것에 푸시를 보내고 신청을 지운다(1회성).
 * 지시서 변경·인쇄 완료 알림과 같은 구독·서비스워커를 쓴다. 실패해도 완료 신고 자체는 그대로.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class CompletionWatchNotifier {

    private final CompletionWatchRepository watchRepository;
    private final PushSubscriptionRepository pushSubscriptionRepository;
    private final WebPushService webPushService;
    private final ObjectMapper objectMapper = new ObjectMapper();

    /** eventId = 방금 남긴 완료 기록(worker_completion_events.id). 사무실 신청은 이 번호로 '울렸음' 표시. */
    public void onCompleted(Order order, String worker, Long eventId) {
        onCompleted(order, worker, eventId, null);
    }

    /** skipEndpoint = 호출 답('다 됐어요')을 따로 받는 휴대폰 — 완료 알림까지 보내면 두 번 울려서 신청만 지운다. */
    public void onCompleted(Order order, String worker, Long eventId, String skipEndpoint) {
        try {
            List<CompletionWatch> watches = watchRepository.findByOrderId(order.getId());
            if (watches.isEmpty()) return;
            for (CompletionWatch w : watches) {
                boolean hit = Arrays.stream(w.getMatchNames().split(","))
                        .map(String::trim)
                        .anyMatch(worker::equals);
                if (!hit) continue;
                if (w.isOffice()) {
                    // 사무실(웹) 신청 — 지우지 않고 울렸음만. 워처·웹이 받아 가 팝업(60일 정리 배치가 나중에 지움)
                    if (w.getFiredEventId() == null && eventId != null) {
                        w.setFiredEventId(eventId);
                        w.setFiredAt(LocalDateTime.now());
                        w.setFiredBy(worker);
                        watchRepository.save(w);
                    }
                    continue;
                }
                watchRepository.deleteById(w.getId());
                if (w.getEndpoint().equals(skipEndpoint)) continue;
                if (!webPushService.isEnabled()) continue;
                pushSubscriptionRepository.findByEndpoint(w.getEndpoint()).ifPresent(sub -> send(sub, w, order, worker));
            }
        } catch (Exception e) {
            log.warn("부서 완료 알림 실패 [{}] {}: {}", order.getOrderNumber(), worker, e.getMessage());
        }
    }

    private void send(PushSubscription sub, CompletionWatch w, Order order, String worker) {
        String payload = buildPayload(w, order, worker);
        webPushService.sendAsync(sub, payload).thenAccept(r -> {
            if (r == WebPushService.SendResult.GONE) {
                try {
                    pushSubscriptionRepository.deleteById(sub.getId());
                } catch (Exception ignore) {
                    // 다음 정리 배치가 지움
                }
            }
        });
    }

    private String buildPayload(CompletionWatch w, Order order, String worker) {
        String company = order.getClient() != null ? order.getClient().getCompanyName() : null;
        String what = company == null || company.isBlank() ? order.getOrderNumber() : company;
        if (order.getTitle() != null && !order.getTitle().isBlank()) what += " · " + order.getTitle();
        // QR 기계 이름("QR 도장실")은 그대로 두면 어색해서 'QR'로만
        String by = worker.startsWith("QR ") ? "QR" : worker;
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("title", "✅ " + w.getDeptLabel() + " 작업 완료");
        data.put("body", what + " (" + by + ")");
        data.put("url", "/m/worksheets/" + order.getOrderNumber());
        data.put("orderNumber", order.getOrderNumber());
        data.put("tag", "done-" + order.getOrderNumber() + "-" + w.getDeptKey()); // 변경 알림을 덮지 않게 따로
        try {
            return objectMapper.writeValueAsString(data);
        } catch (Exception e) {
            return "{\"title\":\"작업 완료\",\"body\":\"\"}";
        }
    }

    // 끝내 완료 안 된(또는 마감된) 지시서의 신청은 60일 뒤 정리.
    @Scheduled(cron = "0 30 4 * * SUN", zone = "Asia/Seoul")
    public void cleanupOld() {
        try {
            watchRepository.deleteByCreatedAtBefore(LocalDateTime.now().minusDays(60));
        } catch (Exception e) {
            log.warn("부서 완료 알림 정리 실패: {}", e.getMessage());
        }
    }
}
