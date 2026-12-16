import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { stepsOf } from '../../data/workProgress.js';
import { loadAllWatches, unwatchDept, watchDept, watchKey } from '../../utils/completionWatch.js';
import CompletionConfirmModal from '../../components/common/CompletionConfirmModal.jsx';

/**
 * 지시서 화면 안 진행도(2026-12-16 사용자 — 터치해서 들어가도 진행도 확인).
 * 지시서와 하단 버튼(사진·작업완료) 사이 로드맵 — 웹 작업현황과 같은 점·선 모양, 손으로 가로 스크롤.
 * 아직 안 된 부서 점을 누르면 완료 알림 신청(휴대폰 푸시 한 번).
 */
export default function ViewerProgress({ order }) {
    const steps = useMemo(() => (order ? stepsOf(order) : []), [order]);
    const [watches, setWatches] = useState(() => new Set());
    const [ask, setAsk] = useState(null);
    const [busy, setBusy] = useState(false);
    const [toast, setToast] = useState(null);

    useEffect(() => {
        let alive = true;
        loadAllWatches().then((s) => { if (alive) setWatches(s); });
        return () => { alive = false; };
    }, []);
    useEffect(() => {
        if (!toast) return undefined;
        const t = setTimeout(() => setToast(null), toast.error ? 5000 : 2500);
        return () => clearTimeout(t);
    }, [toast]);

    if (!order || steps.length === 0) return null;
    const done = steps.filter((s) => s.doneAt).length;
    const allDone = done === steps.length;

    const onChip = (st) => {
        if (st.doneAt || st.added) return;
        setAsk({ step: st, kind: watches.has(watchKey(order.orderNumber, st.key)) ? 'unwatch' : 'watch' });
    };
    const confirm = async () => {
        if (!ask) return;
        const { step, kind } = ask;
        setBusy(true);
        try {
            const r = kind === 'watch'
                ? await watchDept(order.orderNumber, step)
                : await unwatchDept(order.orderNumber, step.key);
            if (!r.ok) { setToast({ text: r.message, error: true }); return; }
            setWatches((prev) => {
                const next = new Set(prev);
                const k = watchKey(order.orderNumber, step.key);
                if (kind === 'watch') next.add(k); else next.delete(k);
                return next;
            });
            setToast({ text: kind === 'watch' ? `'${step.label}' 완료되면 알려드릴게요` : `'${step.label}' 알림을 취소했어요` });
        } finally {
            setBusy(false);
            setAsk(null);
        }
    };

    const hhmm = (iso) => {
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return '';
        return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    };

    // 웹 작업현황과 같은 로드맵 — 점·잇는 선·부서 이름·완료 시각. 손으로 가로 스크롤.
    return (
        <div className="wvp" onClick={(e) => e.stopPropagation()}>
            <span className={`wvp-count${allDone ? ' ok' : ''}`}>{allDone ? '모두\n완료' : `${done}/${steps.length}`}</span>
            <ol className="wvp-track">
                {steps.map((st) => {
                    const watched = !st.doneAt && watches.has(watchKey(order.orderNumber, st.key));
                    return (
                        <li
                            key={st.key}
                            className={`wvp-step${st.doneAt ? ' is-done' : ''}${watched ? ' is-watched' : ''}${st.added ? ' is-added' : ''}`}
                            onClick={() => onChip(st)}
                        >
                            <span className="wvp-dot" aria-hidden="true">
                                {st.doneAt ? (
                                    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M3.5 8.5l3 3 6-7" /></svg>
                                ) : watched ? '🔔' : null}
                            </span>
                            <span className="wvp-name">{st.label}{st.added && <em>추가</em>}</span>
                            <span className="wvp-time">{st.doneAt ? hhmm(st.doneAt) : ''}</span>
                        </li>
                    );
                })}
            </ol>
            {toast && <div className={`wvp-toast${toast.error ? ' error' : ''}`} onClick={() => setToast(null)}>{toast.text}</div>}
            {/* 하단 바(transform) 안에 두면 fixed 가 바 안에 갇혀 카드가 밑에 뜨고 바깥 터치로 안 닫힘 → body 로 */}
            {typeof document !== 'undefined' && createPortal(
                <CompletionConfirmModal
                open={!!ask}
                icon={ask?.kind === 'unwatch' ? '🔕' : '🔔'}
                title={ask ? (ask.kind === 'watch' ? `'${ask.step.label}' 완료되면 알려드릴까요?` : `'${ask.step.label}' 알림을 취소할까요?`) : ''}
                description={ask ? (ask.kind === 'watch' ? '그 부서가 완료하면 휴대폰 알림이 한 번 와요.' : '이 부서가 완료돼도 알림이 오지 않아요.') : ''}
                yesLabel={ask?.kind === 'watch' ? '네, 알려주세요' : '네, 취소할게요'}
                noLabel="아니요"
                tone={ask?.kind === 'unwatch' ? 'undo' : ''}
                busy={busy}
                onYes={confirm}
                onNo={() => setAsk(null)}
                onClose={() => setAsk(null)}
                />,
                document.body,
            )}
        </div>
    );
}
