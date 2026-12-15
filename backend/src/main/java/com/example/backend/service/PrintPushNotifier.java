package com.example.backend.service;

import com.example.backend.entity.PrintRequest;
import com.example.backend.entity.PushSubscription;
import com.example.backend.repository.PushSubscriptionRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 인쇄 완료 푸시(사용자 2026-12-15) — 사무실에서 [인쇄하기] 누르면 요청한 휴대폰 알림창에
 * "지시서 인쇄 완료 — 사무실 프린터에서 가져가세요". 지시서 변경 알림과 같은 구독·서비스워커를 쓴다.
 * 대상: 요청한 기기(pushEndpoint) 우선. 없으면(옛 화면·현장 PC) 그 이름으로 '내 지시서만' 알림을 켠 기기.
 * 알림을 아예 안 켠 기기는 대상 없음 → 화면 안 팝업만.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class PrintPushNotifier {

    private final PushSubscriptionRepository pushSubscriptionRepository;
    private final WebPushService webPushService;
    private final ObjectMapper objectMapper = new ObjectMapper();

    public void notifyPrinted(PrintRequest pr, String company) {
        try {
            if (!webPushService.isEnabled()) return;
            List<PushSubscription> targets = new ArrayList<>();
            if (pr.getPushEndpoint() != null && !pr.getPushEndpoint().isBlank()) {
                pushSubscriptionRepository.findByEndpoint(pr.getPushEndpoint()).ifPresent(targets::add);
            }
            if (targets.isEmpty() && pr.getRequester() != null && !"현장".equals(pr.getRequester())) {
                for (PushSubscription s : pushSubscriptionRepository.findByMode(PushSubscription.Mode.MINE)) {
                    if (pr.getRequester().equals(s.getWorker())) targets.add(s);
                }
            }
            if (targets.isEmpty()) return;
            String payload = buildPayload(pr, company);
            for (PushSubscription s : targets) {
                // sendAsync 는 실패도 FAILED/GONE 으로 접어 정상 완료 — 기다리지 않음(인쇄 응답 안 늦게)
                webPushService.sendAsync(s, payload).thenAccept(r -> {
                    if (r == WebPushService.SendResult.GONE) {
                        try {
                            pushSubscriptionRepository.deleteById(s.getId());
                        } catch (Exception ignore) {
                            // 다음 정리 배치가 지움
                        }
                    }
                });
            }
        } catch (Exception e) {
            log.warn("인쇄 완료 푸시 실패 [{}]: {}", pr.getOrderNumber(), e.getMessage());
        }
    }

    private String buildPayload(PrintRequest pr, String company) {
        String label = company == null || company.isBlank() ? pr.getOrderNumber() : company;
        Map<String, Object> data = new LinkedHashMap<>();
        int n = pr.getCopies() == null ? 1 : pr.getCopies();
        data.put("title", "🖨 " + label + " 지시서 " + n + "장 인쇄 완료");
        data.put("body", "사무실 프린터에서 가져가세요"
                + (pr.getPrintedBy() != null ? " (" + pr.getPrintedBy() + ")" : ""));
        data.put("url", "/m/worksheets/" + pr.getOrderNumber());
        data.put("orderNumber", pr.getOrderNumber());
        data.put("tag", "print-" + pr.getId()); // 변경 알림(worksheet-번호)을 덮지 않게 따로
        try {
            return objectMapper.writeValueAsString(data);
        } catch (Exception e) {
            return "{\"title\":\"지시서 인쇄 완료\",\"body\":\"사무실 프린터에서 가져가세요\"}";
        }
    }
}
