import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import './CompletionWatchToaster.css';

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:8080';
const POLL_MS = 30000;

/**
 * 웹 '완료되면 알려드릴까요?' 팝업(2026-12-16 사용자) — 작업현황에서 신청한 부서가 완료되면
 * 관리자 화면 어디서든 오른쪽 위에 카드가 뜬다(닫거나 누를 때까지). 누르면 작업현황 그 지시서로.
 * 서버: GET /api/admin/completion-watches/fired?afterEventId= (사무실 공용 — 어느 PC 에서 신청했든).
 * 비용: 화면이 보일 때만 30초마다 작은 조회 1번. 탭이 뒤에 있으면 쉼.
 */
export default function CompletionWatchToaster({ token }) {
    const [toasts, setToasts] = useState([]);
    const lastRef = useRef(null); // null = 아직 기준점 없음(켜자마자 옛 알림이 쏟아지지 않게)
    const navigate = useNavigate();

    useEffect(() => {
        if (!token) return undefined;
        let alive = true;
        let timer = null;
        const poll = async () => {
            if (document.visibilityState !== 'visible') return;
            try {
                const q = lastRef.current == null ? '' : `?afterEventId=${lastRef.current}`;
                const res = await fetch(`${BASE_URL}/api/admin/completion-watches/fired${q}`, {
                    headers: { Authorization: `Bearer ${token}` },
                });
                if (!res.ok || !alive) return;
                const body = await res.json();
                const first = lastRef.current == null;
                lastRef.current = Number(body?.lastEventId || 0);
                const items = Array.isArray(body?.items) ? body.items : [];
                if (!first && items.length) {
                    setToasts((prev) => [...prev, ...items.map((it) => ({ ...it, key: `${it.eventId}-${it.deptKey}` }))].slice(-5));
                    window.dispatchEvent(new Event('hd-watch-fired'));
                }
            } catch { /* 다음 차례에 */ }
        };
        poll();
        timer = setInterval(poll, POLL_MS);
        const onVis = () => { if (document.visibilityState === 'visible') poll(); };
        document.addEventListener('visibilitychange', onVis);
        return () => {
            alive = false;
            clearInterval(timer);
            document.removeEventListener('visibilitychange', onVis);
        };
    }, [token]);

    if (toasts.length === 0) return null;
    const close = (key) => setToasts((prev) => prev.filter((t) => t.key !== key));
    return (
        <div className="cwt-stack" role="status" aria-live="polite">
            {toasts.map((t) => {
                const by = t.worker && t.worker.startsWith('QR ') ? 'QR 기계' : t.worker;
                return (
                    <div
                        key={t.key}
                        className="cwt-card"
                        onClick={() => { close(t.key); navigate(`/admin/work-status?order=${t.orderId}`); }}
                        role="button"
                        tabIndex={0}
                    >
                        <div className="cwt-head">
                            <span>🔔 요청하신 완료 알림</span>
                            <button
                                type="button"
                                className="cwt-x"
                                onClick={(e) => { e.stopPropagation(); close(t.key); }}
                                aria-label="닫기"
                            >✕</button>
                        </div>
                        <div className="cwt-title">'{t.deptLabel}' 완료됐어요</div>
                        <div className="cwt-sub">
                            {t.clientCompanyName || t.orderNumber}{t.title ? ` · ${t.title}` : ''}
                            {by ? ` (${by})` : ''}
                        </div>
                        <div className="cwt-go">작업현황에서 보기 ›</div>
                    </div>
                );
            })}
        </div>
    );
}
