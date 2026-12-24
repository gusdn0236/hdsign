import { useEffect, useState } from 'react';
import { ANSWER_LABEL, ackDeptCall, askedAgo, clearCallNotification, deptCallNotices, subscribeDeptCalls } from '../../utils/deptCall.js';
import CallIcon from './CallIcon.jsx';
import WorksheetPicture from './WorksheetPicture.jsx';
import './DeptCall.css';

/**
 * 물어본 쪽(2026-12-24 사용자) — 메시지처럼 보내면 끝(잠깐 '물어봤어요'만), 답이 오거나
 * 태블릿이 답장 없이 창을 닫으면 화면 가운데에 뜬다. [확인] 누를 때까지 그대로. App 에 한 번.
 */
export default function DeptCallReplies() {
    const [notices, setNotices] = useState(() => deptCallNotices());
    const [sent, setSent] = useState(null);
    const [, tick] = useState(0);

    useEffect(() => {
        const off = subscribeDeptCalls(({ type, call }) => {
            setNotices(deptCallNotices());
            if (type === 'sent') setSent({ label: call.deptLabel, at: Date.now() });
            if (type === 'answered' || type === 'closed') {
                clearCallNotification(`call-answer-${call.id}`);
                try { navigator.vibrate?.(150); } catch { /* 무시 */ }
            }
        });
        return off;
    }, []);

    useEffect(() => {
        if (!sent) return undefined;
        const t = setTimeout(() => setSent(null), 2500);
        return () => clearTimeout(t);
    }, [sent]);

    // 'n분 전' 갱신
    const open = notices.length > 0;
    useEffect(() => {
        if (!open) return undefined;
        const t = setInterval(() => tick((n) => n + 1), 30000);
        return () => clearInterval(t);
    }, [open]);

    const call = notices[0];
    const closed = call?.notice === 'closed';
    const done = !closed && call?.answer === 'DONE';

    return (
        <>
            {sent && <div className="dcr-sent" role="status"><CallIcon name="check" />{sent.label}에 물어봤어요</div>}
            {call && (
                <div className="dc-backdrop" role="dialog" aria-modal="true" aria-labelledby="dcr-title">
                    <div className="dc-card dcr-card" key={call.id}>
                        <div className={`dc-panel ${closed ? 'is-closed' : done ? 'is-done' : 'is-later'}`}>
                            <div className="dc-from"><CallIcon name={closed ? 'close' : done ? 'check' : 'clock'} />{call.deptLabel}</div>
                            <div className="dc-big" id="dcr-title">
                                {closed ? '답장 없이 호출창이 닫혔어요' : ANSWER_LABEL[call.answer] || call.answer}
                            </div>
                            <div className="dc-ago">{askedAgo((Date.now() - call.ringAt) / 1000)}</div>
                            {notices.length > 1 && <span className="dc-count">+{notices.length - 1}건</span>}
                        </div>
                        <WorksheetPicture key={call.id} orderNumber={call.orderNumber} thumbnailUrl={call.thumbnailUrl} />
                        <div className="dc-body">
                            <div className="dcr-order">{call.orderText}</div>
                            <button type="button" className="dc-btn is-plain" onClick={() => ackDeptCall(call.id)}>확인</button>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}
