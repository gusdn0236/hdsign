package com.example.backend.repository;

import com.example.backend.entity.PrintRequest;
import org.springframework.data.jpa.repository.JpaRepository;

import java.time.LocalDateTime;
import java.util.Optional;

public interface PrintRequestRepository extends JpaRepository<PrintRequest, Long> {
    Optional<PrintRequest> findFirstByOrderIdAndStatusAndCreatedAtAfterOrderByIdDesc(
            Long orderId, String status, LocalDateTime after);
}
