package com.example.backend.repository;

import com.example.backend.entity.EasyformPendingLink;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface EasyformPendingLinkRepository extends JpaRepository<EasyformPendingLink, Long> {
    List<EasyformPendingLink> findAllByOrderByCreatedAtAsc();

    List<EasyformPendingLink> findByEfBizAndEfDateAndEfTotal(String efBiz, String efDate, String efTotal);
}
