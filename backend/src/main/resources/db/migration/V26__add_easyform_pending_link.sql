-- 이지폼 저장 → '지시서만 연결' (사용자 2026-12-14).
-- 이지폼에서 명세서를 저장하고 [아니오]를 누르면 표를 읽거나 비고를 적지 않고 '이 이지폼 명세서 = 이 지시서들'만 남긴다.
-- 나중에 다른 직원이 명세서 탭 [반영 대기 한꺼번에 반영]으로 이지폼에서 찾아 읽고·비고 적고·홈페이지에 반영하면 지운다.
CREATE TABLE easyform_pending_link (
    id            BIGINT       NOT NULL AUTO_INCREMENT,
    ef_biz        VARCHAR(16)  NOT NULL,
    ef_biz_name   VARCHAR(100) NULL,
    ef_date       VARCHAR(16)  NOT NULL,
    ef_total      VARCHAR(32)  NOT NULL,
    ef_client     VARCHAR(200) NULL,
    ef_biz_no     VARCHAR(32)  NULL,
    first_item    VARCHAR(200) NULL,
    order_numbers VARCHAR(500) NOT NULL,
    editor_name   VARCHAR(100) NULL,
    created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id)
);
