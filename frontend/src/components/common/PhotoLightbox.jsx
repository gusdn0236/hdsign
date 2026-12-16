import { useEffect } from 'react';
import KakaoShareButton from './KakaoShareButton.jsx';
import { safeFileName } from '../../utils/shareImage.js';
import './PhotoLightbox.css';

const DOW = ['일', '월', '화', '수', '목', '금', '토'];
function bigDate(iso) {
    if (!iso) return '';
    const d = new Date(`${String(iso).slice(0, 10)}T00:00:00`);
    if (Number.isNaN(d.getTime())) return String(iso);
    return `${d.getMonth() + 1}월 ${d.getDate()}일 (${DOW[d.getDay()]})`;
}

/**
 * 사진 확대 보기 오버레이.
 * photos: [{ src, alt, dept, time }]
 * context: { company, title, dueDate, dueTime } — 있으면 사진 왼쪽에 크게(어디 사진인지 바로 알게, 사용자 2026-12-15)
 * index: 현재 보고 있는 인덱스 (null/undefined면 닫힘)
 * onClose: () => void
 * onIndexChange: (nextIndex) => void
 */
export default function PhotoLightbox({ photos, index, onClose, onIndexChange, context }) {
    const open = index != null && photos && photos[index];

    useEffect(() => {
        if (!open) return undefined;
        const onKey = (e) => {
            if (e.key === 'Escape') onClose?.();
            else if (e.key === 'ArrowLeft' && index > 0) onIndexChange?.(index - 1);
            else if (e.key === 'ArrowRight' && index < photos.length - 1) onIndexChange?.(index + 1);
        };
        document.addEventListener('keydown', onKey);
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            document.removeEventListener('keydown', onKey);
            document.body.style.overflow = prevOverflow;
        };
    }, [open, index, photos, onClose, onIndexChange]);

    if (!open) return null;

    const photo = photos[index];
    const total = photos.length;

    return (
        <div
            className={`photo-lightbox-backdrop${context ? ' has-context' : ''}`}
            onClick={onClose}
            role="dialog"
            aria-modal="true"
        >
            <figure className="photo-lightbox-fig" onClick={(e) => e.stopPropagation()}>
                <img src={photo.src} alt={photo.alt || ''} className="photo-lightbox-img" />
                {/* 거래처 정보 — 사진 바로 왼쪽 위(화면 끝은 스크랩 서랍에 가려서, 2026-12-16) */}
                {context && (
                    <aside className="photo-lightbox-context" onClick={(e) => e.stopPropagation()}>
                        <div className="plc-label">거래처</div>
                        <div className="plc-company">{context.company || '거래처 미상'}</div>
                        {context.title && <div className="plc-title">{context.title}</div>}
                        {context.dueDate && (
                            <>
                                <div className="plc-label">납기</div>
                                <div className="plc-date">
                                    {bigDate(context.dueDate)}
                                    {context.dueTime ? <span className="plc-time"> {context.dueTime}</span> : null}
                                </div>
                            </>
                        )}
                        {photo.time && (
                            <>
                                <div className="plc-label">사진 올린 때</div>
                                <div className="plc-sub">{photo.time}{photo.dept ? ` · ${photo.dept}` : ''}</div>
                            </>
                        )}
                    </aside>
                )}
                {/* 닫기 — 사진 오른쪽 위 바로 옆 */}
                <button
                    type="button"
                    className="photo-lightbox-close"
                    onClick={(e) => {
                        e.stopPropagation();
                        onClose?.();
                    }}
                    aria-label="닫기"
                >
                    ×
                </button>
            </figure>

            {/* 아래 고정 막대 — 좌우 넘기기 버튼을 이름 정보 양옆에 둠(화면 끝은 누르기 멀어서).
                정보칸 폭이 고정이라 버튼 자리는 사진마다 안 바뀜. */}
            <div className="photo-lightbox-bar" onClick={(e) => e.stopPropagation()}>
                <button
                    type="button"
                    className="photo-lightbox-nav"
                    onClick={() => onIndexChange?.(index - 1)}
                    disabled={index <= 0}
                    style={total > 1 ? undefined : { visibility: 'hidden' }}
                    aria-label="이전 사진"
                >
                    ‹
                </button>
                <div className="photo-lightbox-meta">
                    {photo.dept && <span className="photo-lightbox-dept">{photo.dept}</span>}
                    {photo.time && <span className="photo-lightbox-time">{photo.time}</span>}
                    <span className="photo-lightbox-counter">{index + 1} / {total}</span>
                </div>
                <button
                    type="button"
                    className="photo-lightbox-nav"
                    onClick={() => onIndexChange?.(index + 1)}
                    disabled={index >= total - 1}
                    style={total > 1 ? undefined : { visibility: 'hidden' }}
                    aria-label="다음 사진"
                >
                    ›
                </button>
                {/* 카톡공유 — 넘기기 버튼 바로 옆(막대 가운데 정렬엔 영향 없게 막대 밖에 붙임) */}
                <KakaoShareButton
                    className="photo-lightbox-share"
                    getSource={() => ({ type: 'url', url: photo.src })}
                    fileName={() => safeFileName(photo.alt || `작업사진_${index + 1}`)}
                />
            </div>
        </div>
    );
}
