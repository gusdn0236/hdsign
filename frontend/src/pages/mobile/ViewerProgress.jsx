import { useEffect, useMemo, useState } from 'react';
import { stepsOf } from '../../data/workProgress.js';
import { loadAllWatches, unwatchDept, watchDept, watchKey } from '../../utils/completionWatch.js';
import CompletionConfirmModal from '../../components/common/CompletionConfirmModal.jsx';

/**
 * 지시서 화면 안 진행도(2026-12-16 사용자 — 터치해서 들어가도 진행도 확인).
 * 하단 버튼 위 한 줄: "진행 2/5" + 부서 칩(옆으로 밀어 보기). 흰 칩 누르면 작업현황 탭처럼 완료 알림 신청.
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

    return (
        <div className="wvp" onClick={(e) => e.stopPropagation()}>
            <span className={`wvp-count${allDone ? ' ok' : ''}`}>{allDone ? '모두 완료' : `진행 ${done}/${steps.length}`}</span>
            <div className="wvp-chips">
                {steps.map((st) => {
                    const watched = !st.doneAt && watches.has(watchKey(order.orderNumber, st.key));
                    const cls = st.doneAt ? 'is-done' : watched ? 'is-watched' : 'is-todo';
                    return (
                        <button
                            key={st.key}
                            type="button"
                            className={`wvp-chip ${cls}${st.added ? ' is-added' : ''}`}
                            onClick={() => onChip(st)}
                            disabled={!!st.doneAt || st.added}
                        >
                            {st.doneAt ? '✓ ' : watched ? '🔔 ' : ''}{st.added ? `+ ${st.label}` : st.label}
                        </button>
                    );
                })}
            </div>
            {toast && <div className={`wvp-toast${toast.error ? ' error' : ''}`} onClick={() => setToast(null)}>{toast.text}</div>}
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
            />
        </div>
    );
}
