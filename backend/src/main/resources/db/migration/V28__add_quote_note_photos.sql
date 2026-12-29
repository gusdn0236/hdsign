-- 종이에 쓴 견적서를 사진으로 찍어 올린 것(사용자 2026-12-29) — 지시서 위에 그린 견적서(image_urls)와 따로 둔다.
ALTER TABLE quote_note ADD COLUMN photo_urls TEXT NULL;
