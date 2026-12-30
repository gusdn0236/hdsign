package com.example.backend.repository;

import com.example.backend.entity.DailyJobRun;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.time.LocalDate;

public interface DailyJobRunRepository extends JpaRepository<DailyJobRun, String> {
    /** 오늘 몫을 가져간다 — 1이면 내가 할 차례, 0이면 오늘 이미 돌았음. 배포 중 서버 두 대가 겹쳐도 한 대만 1. */
    @Modifying(clearAutomatically = true)
    @Query("update DailyJobRun j set j.lastRun = :today where j.jobName = :name and j.lastRun < :today")
    int claim(@Param("name") String name, @Param("today") LocalDate today);
}
