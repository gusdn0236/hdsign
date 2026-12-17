package com.example.backend.security;

import com.example.backend.entity.ClientUser;
import com.example.backend.entity.Order;

import java.util.Map;
import java.util.regex.Pattern;

/**
 * 데모(둘러보기) 계정이 볼 수 있는 범위(2026-12-17 사용자: 데모는 실제 데이터 말고 예시 데이터만).
 *
 * - 통과(컨트롤러가 데모면 예시 데이터만 돌려줌): 지시서 목록·상세, 거래처 목록
 * - 빈 값(화면 뒤에서 자동으로 부르는 조회): 휴지통·완료 알림·폴더 비교 등
 * - 나머지 관리자 조회(단가·명세서·매출·사진 등): 403
 *
 * 예시 데이터 표식: 지시서 = 주문번호 '데모-' 로 시작, 거래처 = username 이 'demo' 로 시작
 * (거래처 로그인은 폐기돼 username 은 이제 예시 거래처 표식으로만 쓰임). DemoDataSeeder 가 만든다.
 */
public final class DemoAccess {
    private DemoAccess() {}

    public static final String DEMO_ORDER_PREFIX = "데모-";
    public static final String DEMO_CLIENT_USERNAME_PREFIX = "demo";

    private static final Pattern ORDER_DETAIL = Pattern.compile("^/api/admin/orders/\\d+$");

    /** 데모 토큰이 그대로 컨트롤러까지 가도 되는 경로(컨트롤러가 예시 데이터로 거름). */
    public static boolean allowed(String path) {
        return "/api/admin/orders".equals(path)
                || ORDER_DETAIL.matcher(path).matches()
                || "/api/admin/clients".equals(path);
    }

    /** 데모일 때 바로 돌려줄 빈 응답(없으면 null). 화면이 깨지지 않게 원래 응답 모양만 맞춘다. */
    private static final Map<String, String> STUBS = Map.of(
            "/api/admin/orders/trash", "[]",
            "/api/admin/orders/worker-completions/recent", "{\"lastId\":0,\"items\":[]}",
            "/api/admin/orders/worker-completion-events/recent", "{\"lastId\":0,\"items\":[]}",
            "/api/admin/clients/folder-diff", "{\"hasData\":false,\"newFolders\":[],\"missingClients\":[],\"renameSuggestions\":[]}",
            "/api/admin/completion-watches", "[]",
            "/api/admin/completion-watches/fired", "{\"lastEventId\":0,\"items\":[]}",
            "/api/admin/print-requests", "{\"lastId\":0,\"pending\":[],\"items\":[]}"
    );

    public static String stubFor(String path) {
        return STUBS.get(path);
    }

    public static boolean isDemoOrder(Order o) {
        return o != null && o.getOrderNumber() != null && o.getOrderNumber().startsWith(DEMO_ORDER_PREFIX);
    }

    public static boolean isDemoClient(ClientUser c) {
        return c != null && c.getUsername() != null && c.getUsername().startsWith(DEMO_CLIENT_USERNAME_PREFIX);
    }
}
