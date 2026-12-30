package com.example.backend.scheduler;

import com.example.backend.entity.ClientUser;
import com.example.backend.entity.DailyJobRun;
import com.example.backend.entity.Order;
import com.example.backend.repository.ClientUserRepository;
import com.example.backend.repository.DailyJobRunRepository;
import com.example.backend.repository.OrderRepository;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;

import java.time.LocalDate;
import java.time.ZoneId;

import static org.assertj.core.api.Assertions.assertThat;

/** 납기 지난 작업중 건 자동 완료 — 놓친 날은 따라잡고, 같은 날 두 번은 안 돈다. */
@SpringBootTest
@ActiveProfiles("autoquote-it")
class OverdueAutoCompleteSchedulerTest {
    @Autowired OverdueAutoCompleteScheduler scheduler;
    @Autowired DailyJobRunRepository runs;
    @Autowired OrderRepository orders;
    @Autowired ClientUserRepository clients;

    @Test
    void catchesUpOnceADay() {
        LocalDate today = LocalDate.now(ZoneId.of("Asia/Seoul"));
        ClientUser cl = clients.save(ClientUser.builder().companyName("지연상사" + System.nanoTime()).build());
        Long late = order(cl, "L1", today.minusDays(1), Order.OrderStatus.IN_PROGRESS);
        Long dueToday = order(cl, "L2", today, Order.OrderStatus.IN_PROGRESS);
        Long received = order(cl, "L3", today.minusDays(1), Order.OrderStatus.RECEIVED);
        runs.save(new DailyJobRun(OverdueAutoCompleteScheduler.JOB, today.minusDays(1)));

        scheduler.autoCompleteOverdue();
        assertThat(orders.findById(late).orElseThrow().getStatus()).isEqualTo(Order.OrderStatus.COMPLETED);
        assertThat(orders.findById(late).orElseThrow().getDeletedAt()).isNotNull();
        assertThat(orders.findById(dueToday).orElseThrow().getDeletedAt()).isNull();
        assertThat(orders.findById(received).orElseThrow().getDeletedAt()).isNull();

        // 되돌린 건은 같은 날 다시 완료시키지 않는다
        Order back = orders.findById(late).orElseThrow();
        back.setStatus(Order.OrderStatus.IN_PROGRESS);
        back.setDeletedAt(null);
        orders.save(back);
        scheduler.autoCompleteOverdue();
        assertThat(orders.findById(late).orElseThrow().getDeletedAt()).isNull();
    }

    private Long order(ClientUser cl, String no, LocalDate due, Order.OrderStatus status) {
        return orders.save(Order.builder().orderNumber(no + System.nanoTime()).client(cl).title("간판")
                .dueDate(due).status(status).build()).getId();
    }
}
