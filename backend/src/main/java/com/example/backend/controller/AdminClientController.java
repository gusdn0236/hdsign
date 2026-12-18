package com.example.backend.controller;

import com.example.backend.dto.ClientUserDto;
import com.example.backend.entity.ClientUser;
import com.example.backend.repository.ClientUserRepository;
import com.example.backend.repository.OrderRepository;
import com.example.backend.entity.Order;
import com.example.backend.security.DemoContext;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

import java.text.Normalizer;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

@RestController
@RequestMapping("/api/admin/clients")
@RequiredArgsConstructor
public class AdminClientController {

    private final ClientUserRepository clientUserRepository;
    private final OrderRepository orderRepository;

    @GetMapping
    public ResponseEntity<List<ClientUserDto.Response>> listClients() {
        Set<String> folderKeys = currentFolderKeys();
        return ResponseEntity.ok(
                clientUserRepository.findAllByOrderByCreatedAtDesc()
                        .stream()
                        // 데모(둘러보기) = 예시 거래처만, 실제 관리자 = 예시 거래처 숨김(2026-12-18).
                        .filter(c -> DemoContext.isDemo() == com.example.backend.security.DemoAccess.isDemoClient(c))
                        .map(c -> toResponse(c, folderKeys))
                        .toList()
        );
    }

    @PostMapping
    public ResponseEntity<ClientUserDto.Response> createClient(@RequestBody ClientUserDto.CreateRequest req) {
        if (req.getCompanyName() == null || req.getCompanyName().isBlank())
            throw new IllegalArgumentException("업체명을 입력해주세요.");

        ClientUser.ClientUserBuilder builder = ClientUser.builder()
                .companyName(req.getCompanyName().trim())
                .networkFolderName(req.getNetworkFolderName() != null ? req.getNetworkFolderName().trim() : "")
                .contactName(req.getContactName() != null ? req.getContactName().trim() : "")
                .phone(req.getPhone() != null ? req.getPhone().trim() : "")
                .email(req.getEmail() != null && !req.getEmail().isBlank() ? req.getEmail().trim().toLowerCase() : null)
                .aliases(normalizeAliases(req.getAliases()));

        // 거래처 로그인 폐기(2026-12-17): 거래처는 폴더·지시서 관리용 기록만. 아이디·비번 없음.
        builder.username(null).password("").isActive(true).status("ACTIVE");

        ClientUser user = clientUserRepository.save(builder.build());
        return ResponseEntity.ok(toResponse(user));
    }

    // (2026-12-17) 거래처 로그인 폐기 — 가입 승인/거부·비번 재발급·평문 비번 조회 엔드포인트 제거.

    @PutMapping("/{id}")
    public ResponseEntity<ClientUserDto.Response> updateClient(
            @PathVariable Long id,
            @RequestBody ClientUserDto.UpdateRequest req
    ) {
        ClientUser user = clientUserRepository.findById(id)
                .orElseThrow(() -> new RuntimeException("계정을 찾을 수 없습니다."));

        if (req.getCompanyName() != null && !req.getCompanyName().isBlank())
            user.setCompanyName(req.getCompanyName().trim());
        if (req.getNetworkFolderName() != null)
            user.setNetworkFolderName(req.getNetworkFolderName().trim());
        if (req.getContactName() != null)
            user.setContactName(req.getContactName().trim());
        if (req.getPhone() != null)
            user.setPhone(req.getPhone().trim());
        if (req.getIsActive() != null) {
            // 사용 여부 = isActive, status 도 맞춰 둠(DISABLED ↔ ACTIVE). 로그인은 없어졌지만
            // 대리발주 거래처 목록 등이 status 로 '안 쓰는 거래처'를 거른다.
            user.setIsActive(req.getIsActive());
            if (!req.getIsActive()) user.setStatus("DISABLED");
            else if ("DISABLED".equals(user.getStatus())) user.setStatus("ACTIVE");
        }
        if (req.getEmail() != null && !req.getEmail().isBlank()) {
            String normalizedEmail = req.getEmail().trim().toLowerCase();
            clientUserRepository.findByEmail(normalizedEmail).ifPresent(existing -> {
                if (!existing.getId().equals(id))
                    throw new IllegalArgumentException("이미 등록된 이메일입니다.");
            });
            user.setEmail(normalizedEmail);
        }
        if (req.getAliases() != null) {
            user.setAliases(normalizeAliases(req.getAliases()));
        }

        return ResponseEntity.ok(toResponse(clientUserRepository.save(user)));
    }

    /** 워처 캐시 폴더 ∖ (이미 등록된 networkFolderName ∪ companyName).
     *  거래처관리에서 일괄 등록 화면을 띄울 때 후보 목록으로 사용. */
    @GetMapping("/unregistered-folders")
    public ResponseEntity<Map<String, Object>> unregisteredFolders() {
        List<String> all = NetworkFolderController.currentFolders();
        Set<String> taken = new HashSet<>();
        for (ClientUser c : clientUserRepository.findAll()) {
            String folder = c.getNetworkFolderName();
            if (folder != null && !folder.isBlank()) taken.add(normalizeKey(folder));
            String company = c.getCompanyName();
            if (company != null && !company.isBlank()) taken.add(normalizeKey(company));
        }
        List<String> remaining = new ArrayList<>();
        for (String name : all) {
            if (!taken.contains(normalizeKey(name))) remaining.add(name);
        }
        Instant syncedAt = NetworkFolderController.currentSyncedAt();
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("folders", remaining);
        body.put("totalFolders", all.size());
        body.put("syncedAt", syncedAt != null ? syncedAt.toString() : null);
        return ResponseEntity.ok(body);
    }

    /** 워처가 푸시한 네트워크 거래처 폴더와 등록된 거래처를 비교해 "바뀐 것"을 정리해서 돌려준다.
     *  관리자 페이지 진입 시 안내 모달을 띄우는 용도.
     *   - newFolders: 폴더는 있는데 매칭되는 거래처가 없음 → 신규 등록 대상
     *   - missingClients: 거래처에 networkFolderName 이 있는데 그 폴더가 더 이상 없음 → 폴더명 수정/삭제 대상
     *   - renameSuggestions: missingClient 의 옛 폴더명과 비슷한 newFolder 가 있으면 "이름변경 아닌가요?" 후보
     *  hasData: 워처가 한 번이라도 푸시했는지 — false 면 모달을 띄우면 안 된다(서버 재시작 직후 등). */
    @GetMapping("/folder-diff")
    public ResponseEntity<Map<String, Object>> folderDiff() {
        List<String> folders = NetworkFolderController.currentFolders();
        Instant syncedAt = NetworkFolderController.currentSyncedAt();
        // 예시(데모) 거래처는 폴더가 없으니 비교에서 뺀다 — '폴더가 사라진 거래처'로 뜨지 않게.
        List<ClientUser> clients = clientUserRepository.findAll().stream()
                .filter(c -> !com.example.backend.security.DemoAccess.isDemoClient(c))
                .toList();

        Set<String> folderKeys = new HashSet<>();
        for (String f : folders) folderKeys.add(normalizeKey(f));

        Set<String> takenKeys = new HashSet<>();
        for (ClientUser c : clients) {
            if (c.getNetworkFolderName() != null && !c.getNetworkFolderName().isBlank())
                takenKeys.add(normalizeKey(c.getNetworkFolderName()));
            if (c.getCompanyName() != null && !c.getCompanyName().isBlank())
                takenKeys.add(normalizeKey(c.getCompanyName()));
        }

        List<String> newFolders = new ArrayList<>();
        for (String f : folders) {
            if (!takenKeys.contains(normalizeKey(f))) newFolders.add(f);
        }

        List<Map<String, Object>> missingClients = new ArrayList<>();
        for (ClientUser c : clients) {
            // 이미 정리한 거래처('안 씀' = 삭제했지만 지시서가 있어 남긴 것, 또는 수정에서 끈 것)는
            // 폴더가 없어도 다시 띄우지 않는다(2026-12-17 사용자: 아직 정리 안 된 것만 보이게).
            if ("DISABLED".equals(c.getStatus())
                    || ("ACTIVE".equals(c.getStatus()) && Boolean.FALSE.equals(c.getIsActive()))) continue;
            String nf = c.getNetworkFolderName();
            if (nf == null || nf.isBlank()) continue;
            if (folderKeys.contains(normalizeKey(nf))) continue;
            if (c.getCompanyName() != null && folderKeys.contains(normalizeKey(c.getCompanyName()))) continue;
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("id", c.getId());
            m.put("companyName", c.getCompanyName());
            m.put("networkFolderName", nf);
            m.put("orderCount", orderRepository.countByClient(c));
            missingClients.add(m);
        }

        List<Map<String, Object>> renameSuggestions = new ArrayList<>();
        for (Map<String, Object> mc : missingClients) {
            String oldF = (String) mc.get("networkFolderName");
            String oldK = normalizeKey(oldF);
            if (oldK.isEmpty()) continue;
            for (String nf : newFolders) {
                String nk = normalizeKey(nf);
                if (nk.isEmpty() || nk.equals(oldK)) continue;
                if (oldK.contains(nk) || nk.contains(oldK)) {
                    Map<String, Object> r = new LinkedHashMap<>();
                    r.put("clientId", mc.get("id"));
                    r.put("companyName", mc.get("companyName"));
                    r.put("oldFolder", oldF);
                    r.put("newFolder", nf);
                    renameSuggestions.add(r);
                }
            }
        }

        boolean hasData = syncedAt != null && !folders.isEmpty();
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("hasData", hasData);
        body.put("syncedAt", syncedAt != null ? syncedAt.toString() : null);
        body.put("totalFolders", folders.size());
        body.put("newFolders", newFolders);
        body.put("missingClients", missingClients);
        body.put("renameSuggestions", renameSuggestions);
        body.put("hasChanges", hasData && (!newFolders.isEmpty() || !missingClients.isEmpty()));
        return ResponseEntity.ok(body);
    }

    /** 행 배열을 받아 각각 거래처 계정으로 등록. 행 단위 결과 리포트 반환 —
     *  실패한 행이 있어도 다른 행은 영향 없이 처리한다(트랜잭션 묶지 않음). */
    @PostMapping("/bulk")
    public ResponseEntity<Map<String, Object>> bulkCreate(@RequestBody ClientUserDto.BulkCreateRequest req) {
        List<Map<String, Object>> results = new ArrayList<>();
        int success = 0;
        int failed = 0;
        if (req != null && req.getRows() != null) {
            for (ClientUserDto.BulkCreateRow row : req.getRows()) {
                Map<String, Object> r = new LinkedHashMap<>();
                r.put("networkFolderName", row.getNetworkFolderName());
                try {
                    if (row.getCompanyName() == null || row.getCompanyName().isBlank())
                        throw new IllegalArgumentException("업체명을 입력해주세요.");
                    ClientUser.ClientUserBuilder b = ClientUser.builder()
                            .companyName(row.getCompanyName().trim())
                            .networkFolderName(row.getNetworkFolderName() != null ? row.getNetworkFolderName().trim() : "")
                            .contactName(row.getContactName() != null ? row.getContactName().trim() : "")
                            .phone(row.getPhone() != null ? row.getPhone().trim() : "")
                            .email(row.getEmail() != null && !row.getEmail().isBlank() ? row.getEmail().trim().toLowerCase() : null)
                            .aliases(normalizeAliases(row.getAliases()));

                    b.username(null).password("").isActive(true).status("ACTIVE");

                    clientUserRepository.save(b.build());
                    r.put("ok", true);
                    success++;
                } catch (Exception e) {
                    r.put("ok", false);
                    r.put("error", e.getMessage());
                    failed++;
                }
                results.add(r);
            }
        }
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("success", success);
        body.put("failed", failed);
        body.put("results", results);
        return ResponseEntity.ok(body);
    }

    /** 별칭 입력 정규화 — 콤마/세미콜론/줄바꿈 구분, 토큰 trim, 빈토큰 제거, 중복 제거.
     *  결과는 ", " 로 다시 합쳐 보관 (사람이 읽기 쉬움). */
    private static String normalizeAliases(String raw) {
        if (raw == null || raw.isBlank()) return null;
        String[] tokens = raw.split("[,;\\n]+");
        java.util.LinkedHashSet<String> uniq = new java.util.LinkedHashSet<>();
        for (String t : tokens) {
            String s = t.trim();
            if (!s.isEmpty()) uniq.add(s);
        }
        if (uniq.isEmpty()) return null;
        return String.join(", ", uniq);
    }

    /** 폴더명 ↔ 거래처명 매칭용 정규화: NFC + 공백 제거 + 소문자.
     *  워처의 _normalize_company_key 와 동일 규칙. NetworkFolderController 자동 등록도 같이 쓴다. */
    static String normalizeKey(String s) {
        if (s == null) return "";
        String n = Normalizer.normalize(s, Normalizer.Form.NFC);
        StringBuilder sb = new StringBuilder(n.length());
        for (int i = 0; i < n.length(); i++) {
            char c = n.charAt(i);
            if (!Character.isWhitespace(c)) sb.append(c);
        }
        return sb.toString().toLowerCase();
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<Map<String, Object>> deleteClient(@PathVariable Long id) {
        ClientUser user = clientUserRepository.findById(id)
                .orElseThrow(() -> new RuntimeException("계정을 찾을 수 없습니다."));
        long orderCount = orderRepository.countByClient(user);
        if (orderCount > 0) {
            // 주문(작업지시서) 이력이 있으면 orders.client_id FK 제약으로 hard delete 불가 —
            // soft-delete 된 주문도 FK 가 살아있다. 삭제 대신 비활성화로 대체한다.
            user.setIsActive(false);
            user.setStatus("DISABLED");
            clientUserRepository.save(user);
            return ResponseEntity.ok(Map.of(
                    "deactivated", true,
                    "orderCount", orderCount,
                    "message", "지시서 " + orderCount + "건이 있어 삭제 대신 '안 씀'으로 남겨 두었습니다."
            ));
        }
        clientUserRepository.delete(user);
        return ResponseEntity.ok(Map.of(
                "deactivated", false,
                "message", "거래처 계정이 삭제되었습니다."
        ));
    }

    /** 거래처 통합 — {id} 거래처의 모든 지시서(주문)를 {targetId} 거래처로 옮긴 뒤 {id} 계정을 삭제한다.
     *  업체 폴더명 변경 등으로 한 거래처가 둘로 갈라졌을 때 합치는 용도.
     *  옮긴 지시서의 거래처명 표시는 join 이라 자동으로 대상 거래처명으로 바뀐다. */
    @PostMapping("/{id}/merge-into/{targetId}")
    @Transactional
    public ResponseEntity<Map<String, Object>> mergeInto(@PathVariable Long id, @PathVariable Long targetId) {
        if (id.equals(targetId))
            throw new IllegalArgumentException("같은 거래처로는 통합할 수 없습니다.");
        ClientUser from = clientUserRepository.findById(id)
                .orElseThrow(() -> new RuntimeException("옮길 거래처를 찾을 수 없습니다."));
        ClientUser to = clientUserRepository.findById(targetId)
                .orElseThrow(() -> new RuntimeException("대상 거래처를 찾을 수 없습니다."));
        List<Order> orders = orderRepository.findByClient(from);
        for (Order o : orders) o.setClient(to);
        orderRepository.saveAll(orders);
        clientUserRepository.delete(from);
        return ResponseEntity.ok(Map.of(
                "movedOrders", orders.size(),
                "fromName", from.getCompanyName(),
                "toName", to.getCompanyName(),
                "message", "'" + from.getCompanyName() + "' 의 지시서 " + orders.size()
                        + "건을 '" + to.getCompanyName() + "' 로 옮기고 '" + from.getCompanyName() + "' 계정을 삭제했습니다."
        ));
    }

    private ClientUserDto.Response toResponse(ClientUser user) {
        return toResponse(user, currentFolderKeys());
    }

    /** 워처가 올린 네트워크 거래처 폴더 키 집합. 아직 한 번도 안 올라왔으면 null(=일치 판단 안 함). */
    private static Set<String> currentFolderKeys() {
        List<String> folders = NetworkFolderController.currentFolders();
        if (NetworkFolderController.currentSyncedAt() == null || folders == null || folders.isEmpty()) return null;
        Set<String> keys = new HashSet<>();
        for (String f : folders) keys.add(normalizeKey(f));
        return keys;
    }

    /** 폴더명 또는 업체명이 지금 네트워크 폴더에 있으면 일치(2026-12-18: 삭제·이름 바뀐 폴더 거래처를 골라 통합하려고). */
    private static Boolean folderMatched(ClientUser c, Set<String> folderKeys) {
        if (folderKeys == null) return null;
        String nf = c.getNetworkFolderName();
        if (nf != null && !nf.isBlank() && folderKeys.contains(normalizeKey(nf))) return true;
        String cn = c.getCompanyName();
        return cn != null && !cn.isBlank() && folderKeys.contains(normalizeKey(cn));
    }

    private ClientUserDto.Response toResponse(ClientUser user, Set<String> folderKeys) {
        // 데모(둘러보기) 계정에는 거래처 로그인 아이디·전화번호·이메일을 그대로 보여주지 않는다.
        // 값이 없는 항목(가입대기 행의 username 등)은 가릴 게 없으므로 그대로 둔다.
        boolean demo = DemoContext.isDemo();
        return new ClientUserDto.Response(
                user.getId(),
                maskIfDemo(demo, user.getUsername()),
                user.getCompanyName(),
                user.getNetworkFolderName(),
                user.getContactName(),
                maskIfDemo(demo, user.getPhone()),
                maskIfDemo(demo, user.getEmail()),
                user.getAliases(),
                user.getIsActive(),
                user.getStatus(),
                user.getSignupRequestedAt() != null ? user.getSignupRequestedAt().toString() : null,
                user.getCreatedAt() != null ? user.getCreatedAt().toString() : null,
                folderMatched(user, folderKeys)
        );
    }

    /** 데모 계정이면 값이 있는 항목을 마스킹값으로 치환. 빈 값은 그대로 둔다. */
    private static String maskIfDemo(boolean demo, String value) {
        return (demo && value != null && !value.isBlank()) ? DemoContext.MASK : value;
    }
}
