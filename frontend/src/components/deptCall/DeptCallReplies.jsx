import { useEffect, useState } from 'react';
import { ANSWER_LABEL, cancelDeptCall, clearCallNotification, ringAgain, subscribeDeptCalls } from '../../utils/deptCall.js';
import CallIcon from './CallIcon.jsx';
import WorksheetPicture from './WorksheetPicture.jsx';
import './DeptCall.css';

// 여러 건이면 급한 것부터 하나씩
const ORDER = { answered: 0, noanswer: 1, expired: 2, waiting: 3 };

/**
 * 물어본 쪽 — 부서 호출 진행/답 창(화면 가운데, 2026-12-24 사용자). 관리자 웹·모바일 공용(App 에 한 번).
 * '답 기다리는 중'은 ✕ 로 숨겨도 계속 기다리다가 답이 오면 다시 뜬다. 답 창은 [확인] 누를 때까지 그대로.
 */
export default function DeptCallReplies() {
    const [cards, setCards] = useState([]); // { id, kind: 'waiting'|'answered'|'noanswer'|'expired', call }
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');

    useEffect(() => subscribeDeptCalls(({ type, call }) => {
        setErr('');
        setCards((prev) => {
            const rest = prev.filter((c) => c.id !== call.id);
            if (type === 'canceled') return rest;
            const kind = type === 'sent' || type === 'ring' ? 'waiting' : type;
            return [...rest, { id: call.id, kind, call }];
        });
        if (type === 'answered') {
            clearCallNotification(`call-answer-${call.id}`);
            try { navigator.vibrate?.(150); } catch { /* 무시 */ }
        }
    }), []);

    if (cards.length === 0) return null;
    const { id, kind, call } = [...cards].sort((a, b) => ORDER[a.kind] - ORDER[b.kind])[0];
    const close = () => { setErr(''); setCards((prev) => prev.filter((c) => c.id !== id)); };
    const ring = async () => {
        setBusy(true);
        setErr('');
        const ok = await ringAgain(id);
        setBusy(false);
        if (!ok) setErr('다시 물어보지 못했어요. 한 번 더 눌러 주세요.');
    };

    const tone = kind === 'waiting' ? 'is-call' : call.answer === 'DONE' ? 'is-done' : 'is-later';
    const icon = kind === 'waiting' ? 'call' : call.answer === 'DONE' ? 'check' : 'clock';
    const title = {
        waiting: '답 기다리는 중',
        answered: ANSWER_LABEL[call.answer] || call.answer,
        noanswer: '아직 답이 없어요',
        expired: '답 없이 끝났어요',
    }[kind];

    return (
        <div className="dc-backdrop" role="dialog" aria-modal="true" aria-labelledby="dcr-title">
            <div className="dc-card dcr-card" key={id}>
                <div className={`dc-panel ${tone}`}>
                    <div className="dc-from"><CallIcon name={icon} />{call.deptLabel}</div>
                    <div className="dc-big" id="dcr-title" aria-live="polite">{title}</div>
                    {kind === 'waiting' && <span className="dcr-wait" aria-hidden="true" />}
                    {cards.length > 1 && <span className="dc-count">+{cards.length - 1}건</span>}
                    {(kind === 'waiting' || kind === 'noanswer') && (
                        <button type="button" className="dc-x" onClick={close} aria-label="창 숨기기"><CallIcon name="close" /></button>
                    )}
                </div>
                <WorksheetPicture key={id} orderNumber={call.orderNumber} thumbnailUrl={call.thumbnailUrl} />
                <div className="dc-body">
                    <div className="dcr-order">{call.orderText}</div>
                    <div className="dcr-btns">
                        {kind === 'noanswer' && (
                            <button type="button" className="dc-btn is-call" disabled={busy} onClick={ring}>다시 물어보기</button>
                        )}
                        {(kind === 'waiting' || kind === 'noanswer') && (
                            <button type="button" className="dc-btn is-plain" disabled={busy} onClick={() => cancelDeptCall(id)}>그만 묻기</button>
                        )}
                        {(kind === 'answered' || kind === 'expired') && (
                            <button type="button" className="dc-btn is-plain" onClick={close}>확인</button>
                        )}
                    </div>
                    {err && <div className="dc-err" role="alert">{err}</div>}
                </div>
            </div>
        </div>
    );
}
