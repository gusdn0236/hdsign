package com.example.backend.controller;

import com.example.backend.entity.EasyformPendingLink;
import com.example.backend.repository.EasyformPendingLinkRepository;
import com.fasterxml.jackson.databind.JsonNode;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 이지폼 저장 → '지시서만 연결'(반영 대기) — 사용자 2026-12-14.
 * 급할 땐 이지폼에서 [저장] → [아니오] → 지시서만 골라 여기 남겨 두고, 퇴근 전에 다른 직원이 명세서 탭
 * [반영 대기 한꺼번에 반영]으로 이지폼에서 찾아 읽고·비고 적고·홈페이지에 반영한 뒤 지운다.
 */
@RestController
@RequestMapping("/api/admin/orders/estimate/easyform-pending")
@RequiredArgsConstructor
public class EasyformPendingController {

    private static final Pattern ORDER_NO = Pattern.compile("(?<!\\d)(\\d{6}-\\d{1,4})(?!\\d)");

    private final EasyformPendingLinkRepository repository;

    @GetMapping
    public ResponseEntity<?> list() {
        List<Map<String, Object>> items = new ArrayList<>();
        for (EasyformPendingLink p : repository.findAllByOrderByCreatedAtAsc()) items.add(toMap(p));
        return ResponseEntity.ok(Map.of("items", items));
    }

    /** 연결 저장. 같은 이지폼 명세서(사업자·발행일·합계)나 같은 지시서가 든 대기 건은 이걸로 바꿔 끼운다(다시 저장·다시 고름). */
    @PostMapping
    @Transactional
    public ResponseEntity<?> create(@RequestParam(required = false) String editorName, @RequestBody JsonNode body) {
        String biz = text(body, "efBiz", 16);
        String date = text(body, "efDate", 16);
        String total = digits(text(body, "efTotal", 32));
        List<String> nos = new ArrayList<>();
        for (JsonNode n : body.path("orderNumbers")) {
            Matcher m = ORDER_NO.matcher(n.asText(""));
            while (m.find()) if (!nos.contains(m.group(1))) nos.add(m.group(1));
        }
        if (biz.isEmpty() || date.isEmpty() || total.isEmpty() || nos.isEmpty()) {
            return ResponseEntity.badRequest().body(Map.of("message", "이지폼 명세서 정보나 지시서 번호가 없어요."));
        }
        for (EasyformPendingLink old : repository.findAll()) {
            boolean sameStmt = biz.equals(old.getEfBiz()) && date.equals(old.getEfDate()) && total.equals(digits(old.getEfTotal()));
            boolean sameOrder = splitNos(old.getOrderNumbers()).stream().anyMatch(nos::contains);
            if (sameStmt || sameOrder) repository.delete(old);
        }
        String who = editorName == null ? null : editorName.trim();
        EasyformPendingLink saved = repository.save(EasyformPendingLink.builder()
                .efBiz(biz)
                .efBizName(blankToNull(text(body, "efBizName", 100)))
                .efDate(date)
                .efTotal(total)
                .efClient(blankToNull(text(body, "efClient", 200)))
                .efBizNo(blankToNull(text(body, "efBizNo", 32)))
                .firstItem(blankToNull(text(body, "firstItem", 200)))
                .orderNumbers(String.join(",", nos))
                .editorName(who == null || who.isEmpty() ? null : (who.length() > 100 ? who.substring(0, 100) : who))
                .build());
        return ResponseEntity.ok(toMap(saved));
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<?> delete(@PathVariable Long id) {
        if (repository.existsById(id)) repository.deleteById(id);
        return ResponseEntity.ok(Map.of("ok", true));
    }

    private static Map<String, Object> toMap(EasyformPendingLink p) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", p.getId());
        m.put("efBiz", p.getEfBiz());
        m.put("efBizName", p.getEfBizName());
        m.put("efDate", p.getEfDate());
        m.put("efTotal", p.getEfTotal());
        m.put("efClient", p.getEfClient());
        m.put("efBizNo", p.getEfBizNo());
        m.put("firstItem", p.getFirstItem());
        m.put("orderNumbers", splitNos(p.getOrderNumbers()));
        m.put("editorName", p.getEditorName());
        m.put("createdAt", p.getCreatedAt() == null ? null : p.getCreatedAt().toString());
        return m;
    }

    private static List<String> splitNos(String s) {
        if (s == null || s.isBlank()) return List.of();
        return Arrays.stream(s.split(",")).map(String::trim).filter(x -> !x.isEmpty()).toList();
    }

    private static String text(JsonNode body, String key, int max) {
        String t = body == null ? "" : body.path(key).asText("").trim();
        return t.length() > max ? t.substring(0, max) : t;
    }

    private static String digits(String s) {
        return s == null ? "" : s.replaceAll("[^0-9-]", "");
    }

    private static String blankToNull(String s) {
        return s == null || s.isEmpty() ? null : s;
    }
}
