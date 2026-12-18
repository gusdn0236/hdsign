import { useEffect, useState } from 'react';
import { ANSWER_LABEL, cancelDeptCall, ringAgain, subscribeDeptCalls } from '../../utils/deptCall.js';
import './DeptCall.css';

/**
 * 물어본 쪽 — 부서 호출 진행/답 카드(2026-12-18 사용자). 관리자 웹·모바일 공용(App 에 한 번).
 * 보내면 '부르는 중', 답 오면 답 카드, 3분 답 없으면 [다시 울리기]/[그만].
 */
export default function DeptCallReplies({ mobile = false }) {
    const [cards, setCards] = useState([]); // { id, kind: 'waiting'|'answered'|'noanswer'|'expired', call }

    useEffect(() => subscribeDeptCalls(({ type, call }) => {
        setCards((prev) => {
            const rest = prev.filter((c) => c.id !== call.id);
            if (type === 'canceled') return rest;
            const kind = type === 'sent' || type === 'ring' ? 'waiting' : type;
            return [...rest, { id: call.id, kind, call }].slice(-4);
        });
        if (type === 'answered') {
            try { navigator.vibrate?.(150); } catch { /* 무시 */ }
        }
    }), []);

    // 답 카드는 1분 뒤 저절로 닫힘('부르는 중'·'답 없음'은 그대로)
    useEffect(() => {
        const ids = cards.filter((c) => c.kind === 'answered' || c.kind === 'expired').map((c) => c.id);
        if (ids.length === 0) return undefined;
        const t = setTimeout(() => setCards((prev) => prev.filter((c) => !(ids.includes(c.id) && (c.kind === 'answered' || c.kind === 'expired')))), 60000);
        return () => clearTimeout(t);
    }, [cards]);

    if (cards.length === 0) return null;
    const close = (id) => setCards((prev) => prev.filter((c) => c.id !== id));

    return (
        <div className={`dcr-stack${mobile ? ' is-mobile' : ''}`} role="status" aria-live="polite">
            {cards.map(({ id, kind, call }) => (
                <div key={id} className={`dcr-card is-${kind}${call.answer ? ` ans-${call.answer}` : ''}`}>
                    <div className="dcr-head">
                        <span>📢 {call.deptLabel} 호출</span>
                        {kind !== 'waiting' && (
                            <button type="button" className="dcr-x" onClick={() => close(id)} aria-label="닫기">✕</button>
                        )}
                    </div>
                    {kind === 'waiting' && (
                        <>
                            <div className="dcr-title"><span className="dcr-dots" aria-hidden="true" />답을 기다리는 중…</div>
                            <div className="dcr-sub">{call.orderText}</div>
                            <div className="dcr-btns">
                                <button type="button" className="dcr-btn" onClick={() => cancelDeptCall(id)}>호출 취소</button>
                            </div>
                        </>
                    )}
                    {kind === 'answered' && (
                        <>
                            <div className="dcr-title">{call.answer === 'DONE' ? '✅ ' : '⏱ '}{ANSWER_LABEL[call.answer] || call.answer}</div>
                            <div className="dcr-sub">{call.orderText}</div>
                            {call.answer !== 'DONE' && <div className="dcr-note">🔔 끝나면 완료 알림이 또 와요</div>}
                        </>
                    )}
                    {kind === 'noanswer' && (
                        <>
                            <div className="dcr-title">아직 답이 없어요</div>
                            <div className="dcr-sub">{call.orderText}</div>
                            <div className="dcr-btns">
                                <button type="button" className="dcr-btn is-main" onClick={() => ringAgain(id)}>다시 울리기</button>
                                <button type="button" className="dcr-btn" onClick={() => cancelDeptCall(id)}>그만</button>
                            </div>
                        </>
                    )}
                    {kind === 'expired' && (
                        <>
                            <div className="dcr-title">답 없이 끝났어요</div>
                            <div className="dcr-sub">{call.orderText}</div>
                        </>
                    )}
                </div>
            ))}
        </div>
    );
}
