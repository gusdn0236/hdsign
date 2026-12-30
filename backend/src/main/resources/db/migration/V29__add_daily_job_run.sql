-- 하루 한 번 도는 작업이 오늘 돌았는지 기록 — 그 시각에 서버가 재시작돼 놓쳐도 나중에 따라잡고, 두 번은 안 돈다.
-- (2026-12-30: 10:00 정각에 배포가 겹쳐 납기 지난 지시서 자동 작업완료를 건너뜀)
CREATE TABLE daily_job_run (
    job_name VARCHAR(50) NOT NULL,
    last_run DATE        NOT NULL,
    PRIMARY KEY (job_name)
);
INSERT INTO daily_job_run (job_name, last_run) VALUES ('overdue-auto-complete', '2000-01-01');
