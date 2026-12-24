import { useEffect, useRef, useState } from 'react';
import CallIcon from './CallIcon.jsx';

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:8080';
const RENDER_WIDTH = 2000;
const ZOOM = 2.5;

/**
 * 호출 창의 지시서 — 작은 미리보기를 먼저 깔고, 원본 PDF 를 크게 그려 바꿔 낀다(글자까지 읽히게).
 * 누르면 전체 화면, 거기서 한 번 더 누르면 그 자리를 확대하고 손으로 밀어 본다.
 */
export default function WorksheetPicture({ orderNumber, thumbnailUrl }) {
    const [sharp, setSharp] = useState(null);
    const [open, setOpen] = useState(false);
    const [zoomed, setZoomed] = useState(false);
    const scrollRef = useRef(null);
    const spot = useRef({ x: 0.5, y: 0.5 });

    useEffect(() => {
        let alive = true;
        let blobUrl = null;
        setSharp(null);
        setOpen(false);
        // PDF 엔진은 무거워서 호출이 왔을 때만 불러온다
        import('../../utils/renderPdfPage.js')
            .then((m) => m.renderPdfPageToCanvas(
                `${BASE_URL}/api/public/worksheets/${encodeURIComponent(orderNumber)}/pdf`, { targetWidth: RENDER_WIDTH }))
            .then((canvas) => new Promise((ok) => { canvas.toBlob(ok, 'image/jpeg', 0.92); }))
            .then((blob) => {
                if (!alive || !blob) return;
                blobUrl = URL.createObjectURL(blob);
                setSharp(blobUrl);
            })
            .catch(() => { /* 못 그리면 미리보기 그대로 */ });
        return () => {
            alive = false;
            if (blobUrl) URL.revokeObjectURL(blobUrl);
        };
    }, [orderNumber]);

    // 확대하면 누른 자리가 가운데 오게
    useEffect(() => {
        const el = scrollRef.current;
        if (!el || !zoomed) return;
        el.scrollLeft = el.scrollWidth * spot.current.x - el.clientWidth / 2;
        el.scrollTop = el.scrollHeight * spot.current.y - el.clientHeight / 2;
    }, [zoomed]);

    const src = sharp || thumbnailUrl;
    if (!src) return <div className="dc-sheet is-empty">지시서 불러오는 중</div>;

    const toggleZoom = (e) => {
        const r = e.currentTarget.getBoundingClientRect();
        spot.current = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
        setZoomed((z) => !z);
    };

    return (
        <>
            <button type="button" className="dc-sheet" onClick={() => { setZoomed(false); setOpen(true); }} aria-label="지시서 크게 보기">
                <img src={src} alt="지시서" />
            </button>
            {open && (
                <div className="dc-full" role="dialog" aria-modal="true" aria-label="지시서">
                    <div className="dc-full-scroll" ref={scrollRef}>
                        <div className="dc-full-page" style={zoomed ? { width: `${ZOOM * 100}%`, height: `${ZOOM * 100}%` } : undefined} onClick={toggleZoom}>
                            <img src={src} alt="지시서" />
                        </div>
                    </div>
                    <button type="button" className="dc-full-x" onClick={() => setOpen(false)} aria-label="닫기"><CallIcon name="close" /></button>
                </div>
            )}
        </>
    );
}
