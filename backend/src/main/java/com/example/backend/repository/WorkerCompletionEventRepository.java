package com.example.backend.repository;

import com.example.backend.entity.WorkerCompletionEvent;
import org.springframework.data.jpa.repository.JpaRepository;

public interface WorkerCompletionEventRepository extends JpaRepository<WorkerCompletionEvent, Long> {
}
