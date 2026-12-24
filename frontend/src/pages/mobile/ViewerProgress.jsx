import { useEffect, useMemo, useState } from 'react';
import { stepsOf } from '../../data/workProgress.js';
import { loadAllWatches, unwatchDept, watchDept, watchKey } from '../../utils/completionWatch.js';
import { sendDeptCall } from '../../utils/deptCall.js';
import { getStoredWorker } from '../../data/workerStorage.js';
import { completionLabel } from '../../data/workers.js';
import DeptActionSheet from '../../components/deptCall/DeptActionSheet.jsx';

/**
 * 지시서 화면 안 진행도(2026-12-16 사용자 — 터치해서 들어가도 진행도 확인).
 * 지시서와 하단 버튼(사진·작업완료) 사이 로드맵 — 웹 작업현황과 같은 점·선 모양, 손으로 가로 스크롤.
 * 아직 안 된 부서 점을 누르면 [🔔 완료 알림](휴대폰 푸시 한 번) / [📢 호출](그 부서 책상 태블릿 띵동) 고르기.
 */
export default function ViewerProgress({ order }) {
    const steps = useMemo(() => (order ? stepsOf(order) : []), [order]);
    const [watches, setWatches] = useState(() => new Set());
    const [ask, setAsk] = useState(null); // 누른 점(step)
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

    const orderText = `${order.companyName || order.clientCompanyName || order.orderNumber}${order.title ? ` · ${order.title}` : ''}`;
    const onChip = (st) => {
        if (st.doneAt || st.added) return;
        setAsk(st);
    };
    const toggleWatch = async () => {
        const step = ask;
        const kind = watches.has(watchKey(order.orderNumber, step.key)) ? 'unwatch' : 'watch';
        const r = kind === 'watch'
            ? await watchDept(order.orderNumber, step)
            : await unwatchDept(order.orderNumber, step.key);
        if (!r.ok) return r;
        setWatches((prev) => {
            const next = new Set(prev);
            const k = watchKey(order.orderNumber, step.key);
            if (kind === 'watch') next.add(k); else next.delete(k);
            return next;
        });
        setToast({ text: kind === 'watch' ? `'${step.label}' 완료되면 알려드릴게요` : `'${step.label}' 알림을 취소했어요` });
        return r;
    };
    const callDept = async () => {
        const me = getStoredWorker();
        return sendDeptCall(order.orderNumber, ask, { requester: me ? completionLabel(me) : '', orderText });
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
            {/* 하단 바(transform) 안에 두면 fixed 가 바 안에 갇혀서 — 시트는 body 로 portal */}
            {ask && (
                <DeptActionSheet
                    step={ask}
                    orderNumber={order.orderNumber}
                    orderText={orderText}
                    watched={watches.has(watchKey(order.orderNumber, ask.key))}
                    onWatch={toggleWatch}
                    onCall={callDept}
                    onClose={() => setAsk(null)}
                />
            )}
        </div>
    );
}
