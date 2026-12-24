import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { askedAgo, loadOnlineTablets, tabletsForDept, waitingCallFor } from '../../utils/deptCall.js';
import CallIcon from './CallIcon.jsx';
import './DeptCall.css';

/**
 * 진행도 점을 눌렀을 때 — [혹시 다 됐나요?](책상 태블릿 호출) / ☑ 다 되면 알림받기(완료 알림, 누르면 바로 저장)(2026-12-24 사용자).
 * 모바일 지시서 로드맵(ViewerProgress)·웹 작업현황(WorkBuilding) 공용.
 *
 * props: step {key,label}, orderText, watched(이미 완료 알림 걸림), onWatch(), onCall() — 둘 다 {ok,message} 반환
 */
export default function DeptActionSheet({ step, orderNumber, orderText, watched, onWatch, onCall, onClose, center = false }) {
    const [online, setOnline] = useState(null); // null = 확인 중
    const [busy, setBusy] = useState('');
    const [err, setErr] = useState('');
    const [confirming, setConfirming] = useState(false); // 호출 전 한 번 더 확인(2026-12-24 사용자)
    const tablets = step ? tabletsForDept(step.key) : [];

    useEffect(() => {
        if (!step) return undefined;
        let alive = true;
        setOnline(null);
        setErr('');
        setConfirming(false);
        loadOnlineTablets().then((s) => { if (alive) setOnline(tablets.some((t) => s.has(t))); });
        return () => { alive = false; };
    }, [step?.key]); // eslint-disable-line react-hooks/exhaustive-deps

    if (!step || typeof document === 'undefined') return null;

    const run = async (kind, fn, thenClose) => {
        if (busy) return;
        setBusy(kind);
        setErr('');
        try {
            const r = await fn();
            if (r && !r.ok) { setErr(r.message || '처리하지 못했어요.'); return; }
            if (thenClose) onClose();
        } finally {
            setBusy('');
        }
    };

    // 동그라미 초록 = 그 부서 태블릿 켜짐, 회색 = 꺼짐(확인 중 포함)
    const hasTablet = tablets.length > 0;

    const asked = waitingCallFor(orderNumber, step.key);

    if (confirming) {
        return createPortal(
            <div className="dca-backdrop is-center" onClick={() => !busy && setConfirming(false)} role="alertdialog" aria-modal="true" aria-labelledby="dca-confirm">
                <div className="dca-sheet dca-confirm" onClick={(e) => e.stopPropagation()}>
                    <div className="dca-confirm-q" id="dca-confirm"><b>{step.label}</b>에<br />작업 다 됐는지 호출해볼까요?</div>
                    {err && <div className="dca-err" role="alert">{err}</div>}
                    <div className="dca-confirm-btns">
                        <button type="button" className="is-yes" disabled={!!busy} onClick={() => run('call', onCall, true)}>
                            {busy === 'call' ? '호출 중' : '예'}
                        </button>
                        <button type="button" className="is-no" disabled={!!busy} onClick={() => setConfirming(false)}>취소</button>
                    </div>
                </div>
            </div>,
            document.body,
        );
    }

    return createPortal(
        <div className={`dca-backdrop${center ? ' is-center' : ''}`} onClick={() => !busy && onClose()} role="dialog" aria-modal="true">
            <div className="dca-sheet" onClick={(e) => e.stopPropagation()}>
                <div className="dca-title">
                    {hasTablet && (
                        <i className={`dca-dot${online ? ' is-on' : ''}`} role="img"
                            aria-label={online ? '태블릿 켜짐' : '태블릿 꺼짐'} title={online ? '태블릿 켜짐' : '태블릿 꺼짐'} />
                    )}
                    {step.label}
                    {!hasTablet && <small>태블릿 없음</small>}
                </div>
                {orderText && <div className="dca-sub">{orderText}</div>}
                {asked && <div className="dca-asked">{askedAgo((Date.now() - asked.ringAt) / 1000)}</div>}
                <button type="button" className="dca-ask" disabled={!!busy || tablets.length === 0} onClick={() => { setErr(''); setConfirming(true); }}>
                    <b>혹시 다 됐나요?</b>
                    <span>(호출하기)</span>
                    <CallIcon name="bell" />
                </button>
                <button type="button" role="checkbox" aria-checked={!!watched} className="dca-check" disabled={!!busy} onClick={() => run('watch', onWatch, false)}>
                    <span className="dca-box">{watched && <CallIcon name="check" />}</span>
                    다 되면 알림받기
                </button>
                {err && <div className="dca-err">{err}</div>}
                <button type="button" className="dca-cancel" onClick={onClose} disabled={!!busy}>닫기</button>
            </div>
        </div>,
        document.body,
    );
}
