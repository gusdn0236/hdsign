package com.example.backend.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import lombok.AllArgsConstructor;
import lombok.Getter;
import lombok.NoArgsConstructor;

import java.time.LocalDate;

/** 하루 한 번 도는 작업이 마지막으로 돈 날(한국시간). 행은 마이그레이션이 만들어 둔다. */
@Entity
@Table(name = "daily_job_run")
@Getter
@NoArgsConstructor
@AllArgsConstructor
public class DailyJobRun {
    @Id
    @Column(name = "job_name", length = 50)
    private String jobName;

    @Column(name = "last_run", nullable = false)
    private LocalDate lastRun;
}
