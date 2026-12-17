package com.example.backend.config;

import com.example.backend.entity.Admin;
import com.example.backend.entity.ClientUser;
import com.example.backend.entity.Order;
import com.example.backend.entity.Order.DeliveryMethod;
import com.example.backend.entity.Order.OrderStatus;
import com.example.backend.entity.Order.RequestType;
import com.example.backend.repository.AdminRepository;
import com.example.backend.repository.ClientUserRepository;
import com.example.backend.repository.OrderRepository;
import com.example.backend.repository.WorkerCompletionRepository;
import com.example.backend.entity.WorkerCompletion;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.CommandLineRunner;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;

import java.time.LocalDate;

/**
 * 데모(둘러보기) 계정 시더.
 *
 * 부팅 시 다음을 보장한다 — 모두 idempotent(이미 있으면 갱신만):
 *   - 데모 관리자 계정 (admins)        → /admin/login 에서 둘러보기용
 *   - 데모 거래처 기록 (client_users)  → 예시 발주가 연결될 거래처(로그인 없음 — 거래처 로그인 폐기 2026-12-17)
 *   - 데모 거래처용 예시 발주 3건
 *
 * 데모 관리자는 로그인 시 demo=true 토큰을 받아, JwtFilter 가 GET 외 모든 요청을
 * 403 으로 막는다(둘러보기 전용). 비밀번호는 application.properties 의
 * demo.* 값(환경변수 DEMO_*_PASSWORD 로 교체 가능)을 매 부팅마다 다시 반영한다.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class DemoDataSeeder implements CommandLineRunner {

    private static final String DEMO_ORDER_PREFIX = "데모-";

    private final AdminRepository adminRepository;
    private final ClientUserRepository clientUserRepository;
    private final OrderRepository orderRepository;
    private final PasswordEncoder passwordEncoder;
    private final WorkerCompletionRepository workerCompletionRepository;

    // 예시 지시서 그림(홈페이지 public/demo/)이 올라가 있는 주소.
    @Value("${demo.asset-base-url:https://hdsigncraft.com}") private String demoAssetBaseUrl;

    @Value("${demo.admin.username:demo}")  private String demoAdminUsername;
    @Value("${demo.admin.password:1234}")  private String demoAdminPassword;
    @Value("${demo.client.username:demo}") private String demoClientUsername;

    @Override
    public void run(String... args) {
        try {
            seedDemoAdmin();
            java.util.List<ClientUser> demoClients = seedDemoClients();
            seedDemoOrders(demoClients);
        } catch (Exception e) {
            // 시드 실패가 앱 기동을 막지 않도록 방어 — 데모만 못 쓰고 본 기능은 정상.
            log.warn("데모 계정 시드 실패 (앱 동작에는 영향 없음): {}", e.getMessage());
        }
    }

    /** 데모 관리자 — 없으면 생성, 있으면 비밀번호/이름 동기화. */
    private void seedDemoAdmin() {
        Admin admin = adminRepository.findByUsername(demoAdminUsername).orElseGet(Admin::new);
        admin.setUsername(demoAdminUsername);
        admin.setName("데모 관리자");
        admin.setPassword(passwordEncoder.encode(demoAdminPassword));
        adminRepository.save(admin);
        log.info("데모 관리자 계정 준비 완료 — username={}", demoAdminUsername);
    }

    // ── 예시 거래처·지시서(2026-12-17 사용자: 데모는 실제 데이터 말고 예시 데이터만) ──
    // 거래처 표식 = username 'demo…'(DemoAccess.isDemoClient), 지시서 표식 = 주문번호 '데모-'.
    // 실제 상호와 겹치지 않게 이름 끝에 '(예시)'. 로그인은 폐기돼 비번 없음.
    private static final String[][] DEMO_CLIENTS = {
            // username, 업체명, 폴더명, 담당자
            {"demo",   "한빛애드 (예시)",     "한빛애드(예시)",   "김예시"},
            {"demo-2", "서울사인몰 (예시)",   "서울사인몰(예시)", "이예시"},
            {"demo-3", "카페 모먼트 (예시)",  "카페모먼트(예시)", "박예시"},
            {"demo-4", "그린약국 (예시)",     "그린약국(예시)",   "최예시"},
    };

    private java.util.List<ClientUser> seedDemoClients() {
        java.util.List<ClientUser> out = new java.util.ArrayList<>();
        for (String[] d : DEMO_CLIENTS) {
            ClientUser c = clientUserRepository.findByUsername(d[0]).orElseGet(ClientUser::new);
            c.setUsername(d[0]);
            c.setPassword("");
            c.setPasswordPlaintext(null);
            c.setCompanyName(d[1]);
            c.setNetworkFolderName(d[2]);
            c.setContactName(d[3]);
            c.setPhone("010-0000-0000");
            c.setEmail(null);
            c.setStatus("ACTIVE");
            c.setIsActive(true);
            out.add(clientUserRepository.save(c));
        }
        log.info("데모 예시 거래처 {}곳 준비 완료", out.size());
        return out;
    }

    /** 예시 지시서 한 건 정의. dueInDays = 오늘 기준 납기(부팅마다 다시 맞춰 늘 '요즘' 날짜로 보이게). */
    private record DemoOrder(String no, int client, String title, OrderStatus status, Integer dueInDays,
                             String dueTime, DeliveryMethod delivery, String slots, String[] done, int image) {}

    private static final DemoOrder[] DEMO_ORDERS = {
            new DemoOrder("001", 0, "LED 채널간판 '한빛애드' 1식", OrderStatus.IN_PROGRESS, 0, "17:00",
                    DeliveryMethod.QUICK, "시트/도안실,LED조립,조립부,배송1팀", new String[]{"QR 시트커팅실"}, 1),
            new DemoOrder("002", 2, "카페 모먼트 돌출간판 + 아크릴 실내사인", OrderStatus.IN_PROGRESS, 1, null,
                    DeliveryMethod.CARGO, "아크릴부(레이져),시트/도안실,도장실", new String[]{"QR 아크릴부(레이져)", "QR 시트커팅실"}, 2),
            new DemoOrder("003", 3, "그린약국 후레임 간판 교체", OrderStatus.IN_PROGRESS, 2, "14:00",
                    DeliveryMethod.DIRECT, "후레임실,시트/도안실,도장실,조립부", new String[]{}, 3),
            new DemoOrder("004", 1, "스카시 문자 '서울사인몰' 30자", OrderStatus.IN_PROGRESS, 3, null,
                    DeliveryMethod.CARGO, "고무스카시(CNC),도장실", new String[]{"QR 도장실"}, 4),
            new DemoOrder("005", 0, "에폭시 채널 소형 3종", OrderStatus.IN_PROGRESS, 5, null,
                    DeliveryMethod.PICKUP, "에폭시실,LED조립", new String[]{}, 5),
            new DemoOrder("006", 2, "아크릴 네온 사인 'moment'", OrderStatus.RECEIVED, 7, null,
                    DeliveryMethod.QUICK, "아크릴/실리콘네온", new String[]{}, 6),
            new DemoOrder("007", 3, "약국 실내 안내판 5개", OrderStatus.COMPLETED, -2, null,
                    DeliveryMethod.DIRECT, "시트/도안실,조립부", new String[]{"QR 시트커팅실", "QR 배송1팀"}, 7),
            new DemoOrder("008", 1, "현수막 거치대 + 시트 출력", OrderStatus.COMPLETED, -4, null,
                    DeliveryMethod.CARGO, "시트/도안실", new String[]{"QR 시트커팅실"}, 8),
    };

    /** 예시 지시서 upsert — 주문번호로 찾아 매 부팅 갱신(납기는 오늘 기준), 완료 점은 없을 때만 추가. */
    private void seedDemoOrders(java.util.List<ClientUser> clients) {
        LocalDate today = LocalDate.now();
        String base = demoAssetBaseUrl.endsWith("/") ? demoAssetBaseUrl.substring(0, demoAssetBaseUrl.length() - 1) : demoAssetBaseUrl;
        for (DemoOrder d : DEMO_ORDERS) {
            String orderNumber = DEMO_ORDER_PREFIX + d.no();
            Order o = orderRepository.findByOrderNumber(orderNumber).orElseGet(() -> Order.builder()
                    .orderNumber(orderNumber).requestType(RequestType.ORDER).build());
            String img = String.format("%s/demo/ws-%02d", base, d.image());
            o.setRequestType(RequestType.ORDER);
            o.setClient(clients.get(d.client()));
            o.setTitle(d.title());
            o.setStatus(d.status());
            o.setDueDate(d.dueInDays() == null ? null : today.plusDays(d.dueInDays()));
            o.setDueTime(d.dueTime());
            o.setDeliveryMethod(d.delivery());
            o.setNote("둘러보기용 예시 지시서입니다. 실제 주문이 아닙니다.");
            o.setDepartmentSlots(d.slots());
            o.setWorksheetThumbnailUrl(img + ".png");
            o.setWorksheetPdfUrl(img + ".pdf");
            o.setDeletedAt(null);
            Order saved = orderRepository.save(o);
            for (String w : d.done()) {
                if (workerCompletionRepository.findByOrder_IdAndWorker(saved.getId(), w).isEmpty()) {
                    WorkerCompletion wc = new WorkerCompletion();
                    wc.setOrder(saved);
                    wc.setWorker(w);
                    workerCompletionRepository.save(wc);
                }
            }
        }
        log.info("데모 예시 지시서 {}건 준비 완료", DEMO_ORDERS.length);
    }
}
