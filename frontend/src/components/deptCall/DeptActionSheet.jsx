import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { loadOnlineTablets, tabletsForDept } from '../../utils/deptCall.js';
import CallIcon from './CallIcon.jsx';
import './DeptCall.css';

/**
 * 진행도 점을 눌렀을 때 — [호출] / [완료 알림] 고르기(2026-12-18 사용자).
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

    const tabletNote = tablets.length === 0 ? '태블릿 없음'
        : online === null ? '' : online ? '태블릿 켜짐' : '태블릿 꺼짐';

    return createPortal(
        <div className={`dca-backdrop${center ? ' is-center' : ''}`} onClick={() => !busy && onClose()} role="dialog" aria-modal="true">
            <div className="dca-sheet" onClick={(e) => e.stopPropagation()}>
                <div className="dca-title">{step.label}</div>
                {orderText && <div className="dca-sub">{orderText}</div>}
                <div className="dca-opts">
                    <button type="button" className="dca-opt is-call" disabled={!!busy || tablets.length === 0} onClick={() => run('call', onCall)}>
                        <CallIcon name="call" />
                        <b>{busy === 'call' ? '부르는 중' : '호출'}</b>
                        <small className={online ? 'is-on' : ''}>{tabletNote}</small>
                    </button>
                    <button type="button" className="dca-opt" disabled={!!busy} onClick={() => run('watch', onWatch)}>
                        <CallIcon name="bell" />
                        <b>{busy === 'watch' ? '처리 중' : watched ? '완료 알림 끄기' : '완료 알림'}</b>
                        <small>{watched ? '켜짐' : ''}</small>
                    </button>
                </div>
                {err && <div className="dca-err">{err}</div>}
                <button type="button" className="dca-cancel" onClick={onClose} disabled={!!busy}>닫기</button>
            </div>
        </div>,
        document.body,
    );
}
