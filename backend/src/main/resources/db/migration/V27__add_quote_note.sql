-- 휴대폰 관리자모드 '견적 요청 → 손글씨 견적서'(사용자 2026-12-29). 주문당 1건.
-- 누가 견적을 요청하면 카드가 빨간 느낌표로 바뀌고, 지시서 위에 손으로 써서 저장하면 요청이 풀린다.
-- image_urls   : 지시서+글씨를 합친 사진(R2) 주소 JSON 배열
-- drawing_json : 다시 열어 고칠 수 있게 남기는 획 좌표
CREATE TABLE quote_note (
    id            BIGINT       NOT NULL AUTO_INCREMENT,
    order_id      BIGINT       NOT NULL,
    requested     BOOLEAN      NOT NULL DEFAULT FALSE,
    requested_by  VARCHAR(50)  NULL,
    requested_at  DATETIME     NULL,
    written_by    VARCHAR(50)  NULL,
    written_at    DATETIME     NULL,
    image_urls    TEXT         NULL,
    drawing_json  LONGTEXT     NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_quote_note_order_id (order_id)
);
