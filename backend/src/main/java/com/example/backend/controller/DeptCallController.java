package com.example.backend.controller;

import com.example.backend.entity.CompletionWatch;
import com.example.backend.entity.DeptCall;
import com.example.backend.entity.Order;
import com.example.backend.repository.CompletionWatchRepository;
import com.example.backend.repository.DeptCallRepository;
import com.example.backend.repository.OrderRepository;
import com.example.backend.repository.PushSubscriptionRepository;
import com.example.backend.service.WebPushService;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.Duration;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;

/**
 * 부서 호출(2026-12-18 사용자) — [📢 호출] → 그 부서 책상 태블릿 띵동 → 태블릿이 답 → 물어본 사람에게.
 *
 * <p>태블릿은 화면이 켜져 있는 동안 몇 초마다 inbox 를 묻는다(전체화면 키오스크라 늘 켜져 있음).
 * 푸시는 앱이 안 떠 있을 때만(2026-12-24 사용자 — 화면 팝업과 겹쳐 두 번 울림): 최근에 조회하던 기기면
 * 잠깐 기다려 화면이 받아 갔는지 보고, 안 받아 갔을 때만 보낸다. 태블릿 푸시 주소는 inbox 조회 때 같이 받아 메모리에만 둔다
 * (서버가 재시작돼도 태블릿이 몇 초 안에 다시 알려 줌). 같은 기록으로 '태블릿 켜져 있음'도 알려 준다.
 *
 * <p>인증 없음(다른 /api/public/worksheets 와 같은 수준). 사무실 웹도 이 주소를 그대로 쓴다.
 */
@Slf4j
@RestController
@RequiredArgsConstructor
public class DeptCallController {

    // 답하거나 ✕ 누를 때까지 태블릿에 계속 떠 있음(2026-12-24 사용자). 30일은 기록 정리 주기와 같은 값.
    private static final Duration CALL_TTL = Duration.ofDays(30);
    // 예전(2시간 만료) 때 답 없이 남은 옛 호출이 한꺼번에 되살아나지 않게
    private static final LocalDateTime KEEP_FROM = LocalDateTime.of(2026, 12, 24, 12, 50);
    private static final Duration ONLINE_WINDOW = Duration.ofSeconds(60);
    private static final Set<String> ANSWERS = Set.of("DONE", "MIN5", "MIN15", "MIN30", "NOT_YET");

    private final DeptCallRepository callRepository;
    private final OrderRepository orderRepository;
    private final CompletionWatchRepository watchRepository;
    private final PushSubscriptionRepository pushSubscriptionRepository;
    private final WebPushService webPushService;
    private final ObjectMapper objectMapper = new ObjectMapper();

    private record Device(String endpoint, LocalDateTime lastSeen) {
    }

    // 태블릿 이름 → 마지막 조회(켜져 있음 표시 + 푸시 주소)
    private final Map<String, Device> devices = new ConcurrentHashMap<>();

    // 호출 id → 태블릿이 그 창을 마지막으로 띄우고 있던 시각(끊기면 '답장 없이 닫혔어요')
    private final Map<Long, LocalDateTime> shownAt = new ConcurrentHashMap<>();

    // 호출 id → 물어본 화면이 마지막으로 답을 조회한 시각
    private final Map<Long, LocalDateTime> requesterSeen = new ConcurrentHashMap<>();

    // 이 안에 조회한 적 있으면 앱이 떠 있을 수 있음 → PUSH_WAIT 만큼 기다려 봄(화면 조회 간격 4~5초보다 길게)
    private static final Duration ACTIVE_WINDOW = Duration.ofSeconds(12);
    private static final Duration PUSH_WAIT = Duration.ofSeconds(8);

    private static void unlessSeen(Supplier<LocalDateTime> lastSeen, Runnable push) {
        LocalDateTime since = LocalDateTime.now();
        LocalDateTime seen = lastSeen.get();
        if (seen == null || seen.isBefore(since.minus(ACTIVE_WINDOW))) {
            push.run();
            return;
        }
        CompletableFuture.delayedExecutor(PUSH_WAIT.toMillis(), TimeUnit.MILLISECONDS).execute(() -> {
            try {
                LocalDateTime later = lastSeen.get();
                if (later == null || !later.isAfter(since)) push.run();
            } catch (Exception e) {
                log.warn("호출 알림 발송 실패: {}", e.getMessage());
            }
        });
    }

    // body: { deptKey, deptLabel, tablets:[...], matchNames:[...], requester, pushEndpoint }
    @PostMapping("/api/public/worksheets/{orderNumber}/dept-calls")
    public ResponseEntity<?> call(@PathVariable String orderNumber, @RequestBody Map<String, Object> body) {
        String deptKey = str(body.get("deptKey"), 32);
        String deptLabel = str(body.get("deptLabel"), 64);
        String requester = str(body.get("requester"), 64);
        String pushEndpoint = str(body.get("pushEndpoint"), 500);
        Set<String> tablets = names(body.get("tablets"), 10);
        Set<String> matchNames = names(body.get("matchNames"), 30);
        if (deptKey == null || deptLabel == null || tablets.isEmpty()) {
            return ResponseEntity.badRequest().body(Map.of("message", "부서·태블릿 정보가 필요합니다."));
        }
        if (requester == null) requester = "사무실";
        Order order = orderRepository.findByOrderNumber(orderNumber).orElse(null);
        if (order == null || order.getDeletedAt() != null) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("message", "해당 작업지시서를 찾을 수 없습니다."));
        }
        if (pushEndpoint != null && !CompletionWatch.OFFICE.equals(pushEndpoint)
                && pushSubscriptionRepository.findByEndpoint(pushEndpoint).isEmpty()) {
            pushEndpoint = null; // 등록 안 된 주소는 버림(답은 화면 조회로만)
        }
        LocalDateTime now = LocalDateTime.now();
        // 같은 지시서·부서로 아직 답 안 온 호출이 있으면 새로 안 만들고 다시 울림
        DeptCall c = callRepository.findFirstByOrderIdAndDeptKeyAndStatusOrderByIdDesc(order.getId(), deptKey, DeptCall.PENDING)
                .filter(x -> !tooOld(x))
                .orElse(null);
        boolean again = c != null;
        if (c == null) {
            c = DeptCall.builder()
                    .orderId(order.getId())
                    .orderNumber(orderNumber)
                    .deptKey(deptKey)
                    .deptLabel(deptLabel)
                    .tablets(String.join(",", tablets))
                    .matchNames(String.join(",", matchNames))
                    .requester(requester)
                    .requesterEndpoint(pushEndpoint)
                    .status(DeptCall.PENDING)
                    .createdAt(now)
                    .ringAt(now)
                    .build();
        } else {
            c.setRingAt(now);
            c.setLostAt(null);
            c.setRequester(requester);
            if (pushEndpoint != null) c.setRequesterEndpoint(pushEndpoint);
        }
        c = callRepository.save(c);
        pushToTablets(c, order);
        log.info("부서 호출 [{}] {} ← {}{}", orderNumber, deptLabel, requester, again ? " (다시)" : "");
        Map<String, Object> out = view(c, order);
        out.put("again", again);
        out.put("online", isOnline(c));
        return ResponseEntity.ok(out);
    }

    // 물어본 쪽이 답을 기다리며 조회
    @GetMapping("/api/public/dept-calls/{id}")
    public ResponseEntity<?> get(@PathVariable Long id) {
        DeptCall c = callRepository.findById(id).orElse(null);
        if (c == null) return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("message", "호출을 찾을 수 없습니다."));
        expireIfOld(c);
        requesterSeen.put(id, LocalDateTime.now());
        return ResponseEntity.ok(view(c, null));
    }

    // 물어본 화면이 기다리는 호출들을 한 번에 — ?ids=1,2,3 (지워진 것은 빠져서 옴)
    @GetMapping("/api/public/dept-calls")
    public ResponseEntity<?> list(@RequestParam List<Long> ids) {
        List<Map<String, Object>> out = new ArrayList<>();
        LocalDateTime now = LocalDateTime.now();
        for (DeptCall c : callRepository.findAllById(ids.stream().distinct().limit(50).toList())) {
            requesterSeen.put(c.getId(), now);
            out.add(view(c, null));
        }
        return ResponseEntity.ok(out);
    }

    // 태블릿 ✕ — 답장 없이 닫음. body: { by }
    @PostMapping("/api/public/dept-calls/{id}/close")
    public ResponseEntity<?> close(@PathVariable Long id, @RequestBody(required = false) Map<String, Object> body) {
        DeptCall c = callRepository.findById(id).orElse(null);
        if (c == null) return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("message", "호출을 찾을 수 없습니다."));
        if (DeptCall.PENDING.equals(c.getStatus())) {
            boolean told = c.getLostAt() != null; // 꺼졌을 때 이미 알렸으면 또 안 보냄
            c.setStatus(DeptCall.CLOSED);
            c.setAnsweredBy(body == null ? null : str(body.get("by"), 64));
            c.setAnsweredAt(LocalDateTime.now());
            c = callRepository.save(c);
            shownAt.remove(id);
            if (!told) pushToRequester(c, orderRepository.findById(c.getOrderId()).orElse(null));
        }
        return ResponseEntity.ok(view(c, null));
    }

    // 창을 띄우고 있던 태블릿이 60초 넘게 조용함 = 앱·화면이 꺼짐 → 물어본 쪽에 한 번 알림.
    // 호출은 살아 있어 태블릿을 켜면 다시 뜨고, 그때 답하면 답도 간다.
    @Scheduled(fixedDelay = 15_000)
    public void checkLostWindows() {
        noticeLostWindows(LocalDateTime.now().minus(ONLINE_WINDOW));
    }

    void noticeLostWindows(LocalDateTime cut) {
        for (Map.Entry<Long, LocalDateTime> e : shownAt.entrySet()) {
            LocalDateTime last = e.getValue();
            if (!last.isBefore(cut) || !shownAt.remove(e.getKey(), last)) continue;
            try {
                if (callRepository.markLost(e.getKey(), LocalDateTime.now()) == 0) continue;
                DeptCall c = callRepository.findById(e.getKey()).orElse(null);
                if (c != null) pushToRequester(c, orderRepository.findWithClientById(c.getOrderId()).orElse(null));
            } catch (Exception ex) {
                log.warn("호출창 꺼짐 알림 실패 [{}]: {}", e.getKey(), ex.getMessage());
            }
        }
    }

    // [다시 울리기]
    @PostMapping("/api/public/dept-calls/{id}/ring")
    public ResponseEntity<?> ring(@PathVariable Long id) {
        DeptCall c = callRepository.findById(id).orElse(null);
        if (c == null) return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("message", "호출을 찾을 수 없습니다."));
        expireIfOld(c);
        if (DeptCall.PENDING.equals(c.getStatus())) {
            c.setRingAt(LocalDateTime.now());
            c = callRepository.save(c);
            pushToTablets(c, orderRepository.findById(c.getOrderId()).orElse(null));
        }
        Map<String, Object> out = view(c, null);
        out.put("online", isOnline(c));
        return ResponseEntity.ok(out);
    }

    @PostMapping("/api/public/dept-calls/{id}/cancel")
    public ResponseEntity<?> cancel(@PathVariable Long id) {
        DeptCall c = callRepository.findById(id).orElse(null);
        if (c == null) return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("message", "호출을 찾을 수 없습니다."));
        if (DeptCall.PENDING.equals(c.getStatus())) {
            c.setStatus(DeptCall.CANCELED);
            c = callRepository.save(c);
        }
        return ResponseEntity.ok(view(c, null));
    }

    /**
     * 태블릿이 몇 초마다 — 나한테 온 답 안 한 호출들. endpoint = 이 태블릿 푸시 주소(있으면, 화면 꺼졌을 때용).
     */
    @GetMapping("/api/public/dept-calls/inbox")
    public ResponseEntity<?> inbox(@RequestParam String tablet, @RequestParam(required = false) String endpoint) {
        String name = tablet == null ? "" : tablet.trim();
        if (name.isEmpty() || name.length() > 64) return ResponseEntity.badRequest().body(Map.of("message", "tablet 이 필요합니다."));
        String ep = endpoint != null && !endpoint.isBlank() && endpoint.length() <= 500 ? endpoint.trim() : null;
        devices.put(name, new Device(ep, LocalDateTime.now()));
        LocalDateTime now = LocalDateTime.now();
        List<Map<String, Object>> out = new ArrayList<>();
        for (DeptCall c : callRepository.findByStatusAndCreatedAtAfterOrderByCreatedAtAsc(DeptCall.PENDING, cutoff())) {
            if (!tabletsOf(c).contains(name)) continue;
            shownAt.put(c.getId(), now);
            out.add(view(c, orderRepository.findById(c.getOrderId()).orElse(null)));
        }
        return ResponseEntity.ok(out);
    }

    // 지금 켜져 있는(최근 60초 안에 조회한) 태블릿 이름들 — 호출 창에 '태블릿 켜져 있음/꺼져 있음'
    @GetMapping("/api/public/dept-calls/online")
    public ResponseEntity<?> online() {
        LocalDateTime cut = LocalDateTime.now().minus(ONLINE_WINDOW);
        return ResponseEntity.ok(devices.entrySet().stream()
                .filter(e -> e.getValue().lastSeen().isAfter(cut))
                .map(Map.Entry::getKey)
                .sorted()
                .toList());
    }

    // body: { answer: DONE|MIN5|MIN15|MIN30|NOT_YET, by: "태블릿 도장실" }
    @PostMapping("/api/public/dept-calls/{id}/answer")
    public ResponseEntity<?> answer(@PathVariable Long id, @RequestBody Map<String, Object> body) {
        String answer = str(body.get("answer"), 16);
        String by = str(body.get("by"), 64);
        if (answer == null || !ANSWERS.contains(answer)) {
            return ResponseEntity.badRequest().body(Map.of("message", "답이 올바르지 않습니다."));
        }
        DeptCall c = callRepository.findById(id).orElse(null);
        if (c == null) return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("message", "호출을 찾을 수 없습니다."));
        if (!DeptCall.PENDING.equals(c.getStatus())) {
            // 다른 태블릿이 먼저 답했거나 취소됨 — 화면만 닫으면 되게 그대로 돌려줌
            return ResponseEntity.ok(view(c, null));
        }
        c.setStatus(DeptCall.ANSWERED);
        c.setAnswer(answer);
        c.setAnsweredBy(by);
        c.setAnsweredAt(LocalDateTime.now());
        c = callRepository.save(c);
        Order order = orderRepository.findById(c.getOrderId()).orElse(null);
        log.info("부서 호출 답 [{}] {} → {} ({})", c.getOrderNumber(), c.getDeptLabel(), answer, by);
        // 아직이면(5·15·30분 뒤·아직) 물어본 사람 앞으로 '완료 알림' 자동 신청 — 끝나면 또 알려 줌
        if (!"DONE".equals(answer)) autoWatch(c);
        pushToRequester(c, order);
        return ResponseEntity.ok(view(c, null));
    }

    /**
     * QR 기계로 찍음 = 그 부서로 온 같은 지시서 호출에 '다 됐어요'(2026-12-24 사용자) — 태블릿을 또 누르지 않게.
     * @return 답이 간 휴대폰 주소(완료 알림까지 보내면 두 번 울려서 뺄 때 씀), 없으면 null
     */
    String answerByQr(Order order, String machine) {
        if (machine == null || !machine.startsWith("QR")) return null;
        String told = null;
        try {
            for (DeptCall c : callRepository.findByOrderIdAndStatus(order.getId(), DeptCall.PENDING)) {
                if (tooOld(c) || c.getMatchNames() == null
                        || Arrays.stream(c.getMatchNames().split(",")).map(String::trim).noneMatch(machine::equals)) continue;
                answer(c.getId(), Map.of("answer", "DONE", "by", machine));
                if (c.getRequesterEndpoint() != null) told = c.getRequesterEndpoint();
            }
        } catch (Exception e) {
            log.warn("QR → 호출 자동 답 실패 [{}] {}: {}", order.getOrderNumber(), machine, e.getMessage()); // 완료 처리는 계속
        }
        return told;
    }

    // ── 내부 ─────────────────────────────────────────────────────────

    private void autoWatch(DeptCall c) {
        try {
            String ep = c.getRequesterEndpoint();
            if (ep == null || c.getMatchNames() == null || c.getMatchNames().isBlank()) return;
            if (watchRepository.findFirstByOrderIdAndDeptKeyAndEndpoint(c.getOrderId(), c.getDeptKey(), ep).isPresent()) return;
            watchRepository.save(CompletionWatch.builder()
                    .orderId(c.getOrderId())
                    .orderNumber(c.getOrderNumber())
                    .deptKey(c.getDeptKey())
                    .deptLabel(c.getDeptLabel())
                    .matchNames(c.getMatchNames())
                    .endpoint(ep)
                    .createdAt(LocalDateTime.now())
                    .build());
        } catch (Exception e) {
            log.warn("호출 → 완료 알림 자동 신청 실패 [{}]: {}", c.getOrderNumber(), e.getMessage());
        }
    }

    private void pushToTablets(DeptCall c, Order order) {
        if (!webPushService.isEnabled()) return;
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("title", c.getRequester() + "에서 " + c.getDeptLabel() + " 호출");
        data.put("body", orderText(c, order));
        data.put("url", "/m/worksheets");
        data.put("tag", "call-" + c.getId());
        data.put("renotify", true); // [다시 울리기]도 소리 나게
        String payload = json(data);
        for (String t : tabletsOf(c)) {
            unlessSeen(() -> {
                Device d = devices.get(t);
                return d == null ? null : d.lastSeen();
            }, () -> {
                Device d = devices.get(t);
                if (d == null || d.endpoint() == null) return;
                // 기다리는 사이 답했거나 취소됐으면 안 보냄
                boolean pending = callRepository.findById(c.getId())
                        .map(x -> DeptCall.PENDING.equals(x.getStatus())).orElse(false);
                if (!pending) return;
                pushSubscriptionRepository.findByEndpoint(d.endpoint())
                        .ifPresent(sub -> webPushService.sendAsync(sub, payload, true));
            });
        }
    }

    private void pushToRequester(DeptCall c, Order order) {
        String ep = c.getRequesterEndpoint();
        if (ep == null || CompletionWatch.OFFICE.equals(ep) || !webPushService.isEnabled()) return;
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("title", c.getDeptLabel() + " · "
                + (DeptCall.ANSWERED.equals(c.getStatus()) ? answerText(c.getAnswer()) : "답장 없이 호출창이 닫혔어요"));
        data.put("body", orderText(c, order));
        data.put("url", "/m/worksheets/" + c.getOrderNumber());
        data.put("orderNumber", c.getOrderNumber());
        data.put("tag", "call-answer-" + c.getId());
        String payload = json(data);
        unlessSeen(() -> requesterSeen.get(c.getId()),
                () -> pushSubscriptionRepository.findByEndpoint(ep)
                        .ifPresent(sub -> webPushService.sendAsync(sub, payload, true)));
    }

    public static String answerText(String a) {
        if (a == null) return "";
        return switch (a) {
            case "DONE" -> "다 됐어요";
            case "MIN5" -> "5분 뒤 완료";
            case "MIN15" -> "15분 뒤 완료";
            case "MIN30" -> "30분 뒤 완료";
            case "NOT_YET" -> "아직 안 됐어요";
            default -> a;
        };
    }

    private boolean isOnline(DeptCall c) {
        LocalDateTime cut = LocalDateTime.now().minus(ONLINE_WINDOW);
        return tabletsOf(c).stream().map(devices::get).anyMatch(d -> d != null && d.lastSeen().isAfter(cut));
    }

    private static LocalDateTime cutoff() {
        LocalDateTime ttl = LocalDateTime.now().minus(CALL_TTL);
        return ttl.isBefore(KEEP_FROM) ? KEEP_FROM : ttl;
    }

    private static boolean tooOld(DeptCall c) {
        return !c.getCreatedAt().isAfter(cutoff());
    }

    private void expireIfOld(DeptCall c) {
        if (DeptCall.PENDING.equals(c.getStatus()) && tooOld(c)) {
            c.setStatus(DeptCall.EXPIRED);
            callRepository.save(c);
        }
    }

    private static List<String> tabletsOf(DeptCall c) {
        return Arrays.stream(c.getTablets().split(",")).map(String::trim).filter(s -> !s.isEmpty()).toList();
    }

    private static String orderText(DeptCall c, Order order) {
        if (order == null) return c.getOrderNumber();
        String company = order.getClient() != null ? order.getClient().getCompanyName() : null;
        String what = company == null || company.isBlank() ? order.getOrderNumber() : company;
        if (order.getTitle() != null && !order.getTitle().isBlank()) what += " · " + order.getTitle();
        return what;
    }

    private Map<String, Object> view(DeptCall c, Order order) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", c.getId());
        m.put("orderNumber", c.getOrderNumber());
        m.put("deptKey", c.getDeptKey());
        m.put("deptLabel", c.getDeptLabel());
        m.put("requester", c.getRequester());
        m.put("status", c.getStatus());
        m.put("answer", c.getAnswer());
        m.put("answeredBy", c.getAnsweredBy());
        m.put("createdAt", c.getCreatedAt().toString());
        m.put("ringAt", c.getRingAt().toString());
        // 기기 시계가 틀려도 'n분 전'이 맞게 서버가 셈
        m.put("askedSecondsAgo", Math.max(0, Duration.between(c.getRingAt(), LocalDateTime.now()).getSeconds()));
        m.put("lostAt", c.getLostAt() == null ? null : c.getLostAt().toString());
        m.put("answeredAt", c.getAnsweredAt() == null ? null : c.getAnsweredAt().toString());
        if (order != null) {
            m.put("orderText", orderText(c, order));
            m.put("thumbnailUrl", order.getWorksheetThumbnailUrl());
        }
        return m;
    }

    private String json(Map<String, Object> data) {
        try {
            return objectMapper.writeValueAsString(data);
        } catch (Exception e) {
            return "{\"title\":\"부서 호출\",\"body\":\"\"}";
        }
    }

    private static String str(Object o, int max) {
        if (!(o instanceof String s) || s.isBlank()) return null;
        String t = s.trim();
        return t.length() > max ? null : t;
    }

    private static Set<String> names(Object o, int max) {
        Set<String> out = new LinkedHashSet<>();
        if (o instanceof List<?> list) {
            for (Object x : list) {
                String n = str(x, 64);
                if (n != null && !n.contains(",")) out.add(n);
                if (out.size() >= max) break;
            }
        }
        return out;
    }

    // 30일 지난 호출 기록 정리
    @Scheduled(cron = "0 40 4 * * SUN", zone = "Asia/Seoul")
    public void cleanupOld() {
        try {
            requesterSeen.values().removeIf(t -> t.isBefore(LocalDateTime.now().minusDays(1)));
            callRepository.deleteByCreatedAtBefore(LocalDateTime.now().minusDays(30));
        } catch (Exception e) {
            log.warn("부서 호출 정리 실패: {}", e.getMessage());
        }
    }
}
