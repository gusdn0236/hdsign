package com.example.backend.service;

import com.example.backend.entity.Order;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;

/**
 * QR 기계로 방금 찍은 것들(2026-12-24 사용자) — 같은 부서 책상 태블릿이 '완료 처리됐어요' 창을 띄우는 데만 쓴다.
 * 완료 기록 자체는 WorkerCompletion 이고 이건 잠깐 보여 주는 소식이라 메모리에만 1분 둔다.
 */
@Component
public class QrScanFeed {

    public static final String DONE = "DONE";           // 이번에 완료 처리됨
    public static final String AGAIN = "AGAIN";         // 이 기계로 이미 찍었던 것
    public static final String CLOSED = "CLOSED";       // 사무실에서 이미 마감한 지시서
    public static final String NOT_FOUND = "NOT_FOUND"; // 없는(지운) 지시서

    private static final Duration KEEP = Duration.ofSeconds(60);
    private static final int MAX_PER_MACHINE = 20;
    private static final int MAX_MACHINES = 50; // 인증 없는 주소라 아무 이름이나 쌓이지 않게

    public record Scan(long id, String result, String orderNumber, String client, String title,
                       String thumbnailUrl, Instant at) {
    }

    private final Map<String, Deque<Scan>> byMachine = new ConcurrentHashMap<>();
    // 서버가 재시작돼도 태블릿이 들고 있던 번호보다 커지게 현재 시각에서 시작
    private final AtomicLong seq = new AtomicLong(System.currentTimeMillis());

    /** 기계 이름은 전부 'QR' 로 시작한다(펌웨어 SEATS). 사람·태블릿이 누른 완료는 무시. */
    public void record(String machine, String result, String orderNumber, Order order) {
        if (machine == null || !machine.startsWith("QR") || machine.length() > 64) return;
        if (!byMachine.containsKey(machine) && byMachine.size() >= MAX_MACHINES) return;
        String no = orderNumber.length() > 64 ? orderNumber.substring(0, 64) : orderNumber;
        String client = order == null || order.getClient() == null ? null : order.getClient().getCompanyName();
        Deque<Scan> q = byMachine.computeIfAbsent(machine, k -> new ArrayDeque<>());
        synchronized (q) {
            q.addLast(new Scan(seq.incrementAndGet(), result, no, client,
                    order == null ? null : order.getTitle(),
                    order == null ? null : order.getWorksheetThumbnailUrl(), Instant.now()));
            while (q.size() > MAX_PER_MACHINE) q.removeFirst();
        }
    }

    public long cursor() {
        return seq.get();
    }

    /** after 번호 뒤에 찍힌 것 중 1분 안의 것(오래된 순). */
    public List<Scan> since(String machine, long after) {
        Deque<Scan> q = byMachine.get(machine);
        if (q == null) return List.of();
        Instant cut = Instant.now().minus(KEEP);
        synchronized (q) {
            return q.stream().filter(s -> s.id() > after && s.at().isAfter(cut)).toList();
        }
    }
}
