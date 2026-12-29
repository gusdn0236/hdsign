package com.example.backend.repository;

import com.example.backend.entity.QuoteNote;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;

public interface QuoteNoteRepository extends JpaRepository<QuoteNote, Long> {
    Optional<QuoteNote> findByOrderId(Long orderId);

    void deleteByOrderId(Long orderId);
}
