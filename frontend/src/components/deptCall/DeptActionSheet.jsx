import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { loadOnlineTablets, tabletsForDept } from '../../utils/deptCall.js';
import './DeptCall.css';

/**
 * 진행도 점을 눌렀을 때 — [🔔 완료 알림] / [📢 호출] 고르기(2026-12-18 사용자).
 * 모바일 지시서 로드맵(ViewerProgress)·웹 작업현황(WorkBuilding) 공용.
 *
 * props: step {key,label}, orderText, watched(이미 완료 알림 걸림), onWatch(), onCall() — 둘 다 {ok,message} 반환
 */
export default function DeptActionSheet({ step, orderText, watched, onWatch, onCall, onClose, center = false }) {
    const [online, setOnline] = useState(null); // null = 확인 중
    const [busy, setBusy] = useState('');
    const [err, setErr] = useState('');
    const tablets = step ? tabletsForDept(step.key) : [];

    useEffect(() => {
        if (!step) return undefined;
        let alive = true;
        setOnline(null);
        setErr('');
        loadOnlineTablets().then((s) => { if (alive) setOnline(tablets.some((t) => s.has(t))); });
        return () => { alive = false; };
    }, [step?.key]); // eslint-disable-line react-hooks/exhaustive-deps

    if (!step || typeof document === 'undefined') return null;

    const run = async (kind, fn) => {
        if (busy) return;
        setBusy(kind);
        setErr('');
        try {
            const r = await fn();
            if (r && !r.ok) { setErr(r.message || '처리하지 못했어요.'); return; }
            onClose();
        } finally {
            setBusy('');
        }
    };

    const tabletNote = tablets.length === 0
        ? <small>이 부서엔 책상 태블릿이 없어요</small>
        : online === null
            ? <small>태블릿 확인 중…</small>
            : online
                ? <small className="dca-on">● 태블릿 켜져 있음 · 지금 띵동 울려요</small>
                : <small className="dca-off">● 태블릿이 꺼져 있는 것 같아요 (알림은 보내요)</small>;

    return createPortal(
        <div className={`dca-backdrop${center ? ' is-center' : ''}`} onClick={() => !busy && onClose()} role="dialog" aria-modal="true">
            <div className="dca-sheet" onClick={(e) => e.stopPropagation()}>
                <div className="dca-title">{step.label}</div>
                {orderText && <div className="dca-sub">{orderText}</div>}
                <div className="dca-opts">
                    <button
                        type="button"
                        className={`dca-opt ${watched ? 'is-unwatch' : 'is-watch'}`}
                        disabled={!!busy}
                        onClick={() => run('watch', onWatch)}
                    >
                        <span className="dca-ic" aria-hidden="true">{watched ? '🔕' : '🔔'}</span>
                        <span>
                            <b>{busy === 'watch' ? '처리 중…' : watched ? '완료 알림 취소' : '완료 알림'}</b>
                            <small>{watched ? '이미 걸어 둔 알림을 취소해요' : '끝나면 알려드려요'}</small>
                        </span>
                    </button>
                    <button
                        type="button"
                        className="dca-opt is-call"
                        disabled={!!busy || tablets.length === 0}
                        onClick={() => run('call', onCall)}
                    >
                        <span className="dca-ic" aria-hidden="true">📢</span>
                        <span>
                            <b>{busy === 'call' ? '부르는 중…' : `${step.label} 호출`}</b>
                            {tabletNote}
                        </span>
                    </button>
                </div>
                {err && <div className="dca-err">{err}</div>}
                <button type="button" className="dca-cancel" onClick={onClose} disabled={!!busy}>닫기</button>
            </div>
        </div>,
        document.body,
    );
}
