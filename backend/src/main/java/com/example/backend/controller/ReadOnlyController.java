package com.example.backend.controller;

import com.example.backend.service.ReadOnlyQueryService;
import lombok.RequiredArgsConstructor;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.LocalDate;
import java.util.Map;

/** 안경 코딩 모드(HD사인 조회) — 읽기 전용 열쇠로만 열린다(ReadOnlyKeyFilter). GET 만 둔다. */
@RestController
@RequestMapping("/api/readonly")
@RequiredArgsConstructor
public class ReadOnlyController {

    private final ReadOnlyQueryService queries;

    @GetMapping("/statements")
    public Map<String, Object> statements(
            @RequestParam(required = false) String client,
            @RequestParam(required = false) String order,
            @RequestParam(required = false) String text,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate from,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate to,
            @RequestParam(required = false, defaultValue = "10") int limit) {
        return queries.statements(client, order, text, from, to, limit);
    }

    @GetMapping("/sales")
    public Map<String, Object> sales(
            @RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate from,
            @RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate to,
            @RequestParam(required = false) String client) {
        return queries.sales(from, to, client);
    }

    @GetMapping("/clients")
    public Map<String, Object> clients(@RequestParam String q) {
        return queries.clients(q);
    }
}
