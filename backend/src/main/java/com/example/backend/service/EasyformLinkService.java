package com.example.backend.service;

import com.example.backend.entity.AutoQuoteEstimate;
import com.example.backend.entity.EasyformPendingLink;
import com.example.backend.entity.Order;
import com.example.backend.repository.AutoQuoteEstimateRepository;
import com.example.backend.repository.EasyformPendingLinkRepository;
import com.example.backend.repository.OrderRepository;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import lombok.RequiredArgsConstructor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 이지폼 명세서 ↔ 지시서 연동 **해제**(사용자 2026-12-24: 이지폼에서 다시 저장하면 고른 지시서 그대로 — 뺀 지시서는
 * 홈페이지 연동도 풀려야 한다). 연동을 푼 지시서는 '명세서 전'으로 돌아간다.
 * 합친 명세서의 대표를 빼면 본문은 남은 지시서로 옮긴다. 발행일이 다른 명세서·손으로 쓴 임시저장은 건드리지 않는다.
 */
@Service
@RequiredArgsConstructor
public class EasyformLinkService {

    private static final ObjectMapper OM = new ObjectMapper();

    private final AutoQuoteEstimateRepository estimates;
    private final OrderRepository orders;
    private final EasyformPendingLinkRepository pendings;
    private final JdbcTemplate jdbc;

    /** 이 이지폼 명세서에 전에 연동돼 있던 지시서. inRemark = 그때 비고에 번호가 적혀 있었음(지금 없으면 직원이 지운 것). */
    public record Previous(Long orderId, boolean inRemark) {
    }

    /** released = 푼 주문, kept = 다른 명세서라 그대로 둔 주문, photos = 본문이 없어진 명세서(주문 id)의 참고사진. */
    public record Released(List<Long> released, List<Long> kept, Map<Long, List<String>> photos) {
    }

    /**
     * 지금 비고 번호(noIds)와 같은 묶음이던 지시서. 비고에 번호가 하나도 없으면 발행일·합계가 같은 홈페이지 명세서로 찾는다
     * (이지폼·거래처가 다르거나 줄이 절반 넘게 다르면 다른 명세서).
     */
    @Transactional(readOnly = true)
    public List<Previous> previous(Collection<Long> noIds, boolean hasNos, String date, String total,
                                   String biz, String client, JsonNode grid) {
        Map<Long, Previous> out = new LinkedHashMap<>();
        for (Long id : noIds) {
            AutoQuoteEstimate head = headOf(id);
            if (head != null && date.equals(keyPart(head, 1))) addMembers(out, head, noIds);
        }
        String t = digits(total);
        if (!hasNos && date.matches("[0-9.]+") && !t.isEmpty()) {
            List<Long> heads = jdbc.queryForList(
                    "SELECT order_id FROM autoquote_estimate WHERE grid_json LIKE ?", Long.class,
                    "%\"efKey\":\"%|" + date + "|" + t + "\"%");
            for (Long id : heads) {
                AutoQuoteEstimate head = headOf(id);
                if (head == null) continue;
                JsonNode doc = read(head);
                JsonNode sync = doc.path("easyformSync");
                if (differs(sync.path("efBiz").asText(""), biz) || differs(sync.path("efClient").asText(""), client)) continue;
                if (grid != null && grid.isArray() && !grid.isEmpty() && !mostlySame(doc.path("grid"), grid)) continue;
                addMembers(out, head, noIds);
            }
        }
        return new ArrayList<>(out.values());
    }

    /** unlink 지시서들의 연동을 풀고, keep(이번에 고른 지시서)이 전에 들어 있던 다른 묶음에서도 빼낸다. */
    @Transactional
    public Released release(List<Long> keep, List<Long> unlink, String date, String total) {
        Set<Long> rel = new LinkedHashSet<>();
        List<Long> kept = new ArrayList<>();
        for (Long id : unlink) {
            if (keep.contains(id)) continue;
            AutoQuoteEstimate own = estimates.findByOrderId(id).orElse(null);
            if (own == null) continue;
            AutoQuoteEstimate head = headOf(id);
            String d = head == null ? "" : keyPart(head, 1);
            boolean other = !d.isEmpty() && !date.isBlank() && !d.equals(date);
            boolean draft = head != null && d.isEmpty() && head.getEasyformUploadedAt() == null;
            if (other || draft) kept.add(id);
            else rel.add(id);
        }
        Set<Long> moving = new LinkedHashSet<>();
        for (Long id : keep) {
            AutoQuoteEstimate head = headOf(id);
            if (head == null) continue;
            List<Long> others = members(head).stream().filter(x -> !keep.contains(x) && !rel.contains(x)).toList();
            if (others.isEmpty()) continue;
            if (!digits(total).isEmpty() && date.equals(keyPart(head, 1)) && digits(total).equals(keyPart(head, 2))) {
                rel.addAll(others); // 똑같은 명세서 — 고른 지시서만 남긴다
            } else {
                moving.add(id); // 다른 명세서에 있던 지시서를 데려옴 — 그 명세서는 남은 지시서에 그대로
            }
        }
        Map<Long, Set<Long>> leaving = new LinkedHashMap<>();
        for (Set<Long> s : List.of(rel, moving)) {
            for (Long id : s) {
                AutoQuoteEstimate head = headOf(id);
                if (head != null) leaving.computeIfAbsent(head.getOrderId(), k -> new LinkedHashSet<>()).add(id);
            }
        }
        Map<Long, List<String>> photos = new LinkedHashMap<>();
        leaving.forEach((headId, out) -> split(headId, out, photos));
        for (Long id : rel) estimates.findByOrderId(id).ifPresent(estimates::delete);
        for (Long id : moving) {
            estimates.findByOrderId(id).ifPresent(e -> {
                e.setGridJson("{}"); // 곧 이번 명세서 내용으로 채워진다
                estimates.save(e);
            });
        }
        dropPending(unlink.stream().filter(x -> !keep.contains(x) && !kept.contains(x)).toList(), date);
        dropPending(keep, null); // 지금 저장한 게 최종 — 예전 '연결 대기'가 나중에 덮어쓰지 않게(사용자 2026-12-24)
        return new Released(new ArrayList<>(rel), kept, photos);
    }

    /** 묶음에서 out 을 뺀다. 대표가 빠지면 본문을 남은 첫 지시서로 옮기고, 아무도 안 남으면 참고사진만 돌려준다. */
    private void split(Long headId, Set<Long> out, Map<Long, List<String>> photos) {
        AutoQuoteEstimate head = estimates.findByOrderId(headId).orElse(null);
        if (head == null) return;
        JsonNode raw = read(head);
        List<Order> stay = new ArrayList<>();
        for (Long id : members(head)) if (!out.contains(id)) orders.findById(id).ifPresent(stay::add);
        if (stay.isEmpty()) {
            List<String> urls = new ArrayList<>();
            raw.path("refPhotos").forEach(u -> urls.add(u.asText("")));
            if (!urls.isEmpty()) photos.put(headId, urls);
            return;
        }
        Order top = stay.stream().filter(o -> o.getId().equals(headId)).findFirst().orElse(stay.get(0));
        stay.remove(top);
        stay.add(0, top);
        ArrayNode linked = OM.createArrayNode();
        for (Order o : stay) linked.addObject().put("id", o.getId()).put("orderNumber", o.getOrderNumber());
        for (Order o : stay) {
            ObjectNode doc;
            if (o == top) {
                doc = raw.isObject() ? ((ObjectNode) raw).deepCopy() : OM.createObjectNode();
                if (stay.size() > 1) doc.set("linkedOrders", linked);
                else doc.remove("linkedOrders");
            } else {
                doc = OM.createObjectNode();
                doc.put("sharedWith", top.getId());
                doc.put("sharedWithNumber", top.getOrderNumber());
                doc.set("linkedOrders", linked);
                doc.set("grid", OM.createArrayNode());
            }
            AutoQuoteEstimate e = estimates.findByOrderId(o.getId())
                    .orElseGet(() -> AutoQuoteEstimate.builder().orderId(o.getId()).build());
            e.setGridJson(doc.toString());
            e.setSavedAt(head.getSavedAt());
            e.setEasyformUploadedAt(head.getEasyformUploadedAt());
            e.setEditorName(head.getEditorName());
            e.setReviewRequested(head.getReviewRequested());
            estimates.save(e);
        }
    }

    /** '명세서 연결 대기중'에서 이 지시서들을 뺀다(나중에 [연결하기]로 되살아나지 않게). date = 그 발행일 건만, null 이면 전부. */
    private void dropPending(List<Long> ids, String date) {
        Set<String> nos = new LinkedHashSet<>();
        for (Long id : ids) orders.findById(id).ifPresent(o -> nos.add(core(o.getOrderNumber())));
        if (nos.isEmpty()) return;
        for (EasyformPendingLink p : pendings.findAll()) {
            if (p.getOrderNumbers() == null || (date != null && !date.equals(p.getEfDate()))) continue;
            List<String> had = List.of(p.getOrderNumbers().split(","));
            List<String> left = had.stream().filter(n -> !nos.contains(n.trim())).toList();
            if (left.size() == had.size()) continue;
            if (left.isEmpty()) {
                pendings.delete(p);
            } else {
                p.setOrderNumbers(String.join(",", left));
                pendings.save(p);
            }
        }
    }

    private void addMembers(Map<Long, Previous> out, AutoQuoteEstimate head, Collection<Long> skip) {
        StringBuilder remarks = new StringBuilder();
        for (JsonNode r : read(head).path("grid")) remarks.append(r.path("비고").asText("")).append(' ');
        for (Long id : members(head)) {
            if (skip.contains(id)) continue;
            orders.findById(id).ifPresent(o -> out.putIfAbsent(id,
                    new Previous(id, (" " + remarks).matches("(?s).*(?<!\\d)" + java.util.regex.Pattern.quote(core(o.getOrderNumber())) + "(?!\\d).*"))));
        }
    }

    private AutoQuoteEstimate headOf(Long orderId) {
        AutoQuoteEstimate own = estimates.findByOrderId(orderId).orElse(null);
        if (own == null) return null;
        JsonNode t = read(own).path("sharedWith");
        return t.canConvertToLong() ? estimates.findByOrderId(t.asLong()).orElse(null) : own;
    }

    private static List<Long> members(AutoQuoteEstimate head) {
        List<Long> out = new ArrayList<>();
        for (JsonNode l : read(head).path("linkedOrders")) if (l.path("id").canConvertToLong()) out.add(l.path("id").asLong());
        if (!out.contains(head.getOrderId())) out.add(0, head.getOrderId());
        return out;
    }

    private static JsonNode read(AutoQuoteEstimate e) {
        try {
            return OM.readTree(e.getGridJson() == null ? "{}" : e.getGridJson());
        } catch (Exception ex) {
            return OM.createObjectNode();
        }
    }

    /** 지문 '거래처id|발행일|합계' 의 i 번째. 없으면 ''. */
    private static String keyPart(AutoQuoteEstimate head, int i) {
        String[] p = read(head).path("easyformSync").path("efKey").asText("").split("\\|");
        return p.length == 3 ? p[i] : "";
    }

    private static boolean differs(String a, String b) {
        return !a.isBlank() && b != null && !b.isBlank() && !a.trim().equals(b.trim());
    }

    private static boolean mostlySame(JsonNode a, JsonNode b) {
        Map<String, Integer> left = new HashMap<>();
        int n = 0;
        for (JsonNode r : a) {
            left.merge(sig(r), 1, Integer::sum);
            n++;
        }
        int hit = 0;
        for (JsonNode r : b) {
            int c = left.getOrDefault(sig(r), 0);
            if (c > 0) {
                left.put(sig(r), c - 1);
                hit++;
            }
        }
        return n > 0 && hit * 2 >= Math.max(n, b.size());
    }

    private static String sig(JsonNode r) {
        return r.path("품목").asText("").trim() + "|" + r.path("규격").asText("").trim() + "|" + digits(r.path("단가").asText(""));
    }

    private static String digits(String s) {
        return s == null ? "" : s.replaceAll("[^0-9-]", "");
    }

    private static String core(String orderNumber) {
        return orderNumber == null ? "" : orderNumber.replaceFirst("^(주문|견적)-", "");
    }
}
