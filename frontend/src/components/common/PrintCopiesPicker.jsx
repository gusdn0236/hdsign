import { useEffect, useState } from 'react';
import './PrintCopiesPicker.css';

// 사무실 인쇄 요청 — 몇 장? (사용자 2026-12-15). 현장 프로그램·모바일 지시서 공용.
// pendingCopies 가 있으면 '이미 n장 요청돼 있어요' — 고쳐 보내면 장수만 바뀜.
export default function PrintCopiesPicker({ open, label, pendingCopies, onCancel, onConfirm, onCancelRequest }) {
    const [n, setN] = useState(1);
    useEffect(() => {
        if (open) setN(pendingCopies || 1);
    }, [open, pendingCopies]);
    useEffect(() => {
        if (!open) return undefined;
        // 먼저 가로채서 막음 — 현장 프로그램의 Enter(=FS에서 열기)·화살표가 같이 돌지 않게
        const onKey = (e) => {
            let handled = true;
            if (e.key === 'Escape') onCancel?.();
            else if (e.key === 'Enter') onConfirm?.(n);
            else if (e.key === 'ArrowUp' || e.key === 'ArrowRight' || e.key === '+') setN((v) => Math.min(10, v + 1));
            else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === '-') setN((v) => Math.max(1, v - 1));
            else handled = false;
            if (handled) {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation?.();
            }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [open, n, onCancel, onConfirm]);
    if (!open) return null;
    return (
        <div className="pcp-backdrop" onClick={onCancel}>
            <div className="pcp-card" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
                <div className="pcp-title">🖨 사무실에 인쇄 요청</div>
                <div className="pcp-label">{label}</div>
                {pendingCopies ? (
                    <div className="pcp-note">이미 {pendingCopies}장 요청돼 있어요 · 장수를 바꿔 보내면 바뀌어요</div>
                ) : null}
                <div className="pcp-stepper">
                    <button type="button" onClick={() => setN((v) => Math.max(1, v - 1))} disabled={n <= 1} aria-label="한 장 빼기">−</button>
                    <span className="pcp-count">{n}<small>장</small></span>
                    <button type="button" onClick={() => setN((v) => Math.min(10, v + 1))} disabled={n >= 10} aria-label="한 장 더">+</button>
                </div>
                <div className="pcp-actions">
                    {pendingCopies && onCancelRequest ? (
                        <button type="button" className="pcp-btn pcp-danger" onClick={onCancelRequest}>요청 취소</button>
                    ) : (
                        <button type="button" className="pcp-btn" onClick={onCancel}>닫기</button>
                    )}
                    <button type="button" className="pcp-btn pcp-primary" onClick={() => onConfirm?.(n)}>
                        {pendingCopies ? `${n}장으로 바꾸기` : `${n}장 요청 보내기`}
                    </button>
                </div>
            </div>
        </div>
    );
}
