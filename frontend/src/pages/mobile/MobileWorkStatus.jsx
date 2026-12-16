import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { stepsOf, deliveryOf, dueYmd } from '../../data/workProgress.js';
import { loadAllWatches, unwatchDept, watchDept, watchKey } from '../../utils/completionWatch.js';
import CompletionConfirmModal from '../../components/common/CompletionConfirmModal.jsx';
import './MobileWorkStatus.css';

// 모바일 '작업현황' 탭(2026-12-16 사용자) — 관리자 작업현황(WorkBuilding)과 같은 내용을 세로 화면에 맞게.
// 날짜별 한 화면, 그 날 나갈 지시서만. 카드 = 지시서(눌러서 열기) + 아래 부서 칩(줄바꿈으로 쌓임).
// 점 계산은 웹과 같은 data/workProgress.js stepsOf.
// 아직 안 된 부서 칩을 누르면 "'도장실' 완료되면 알려드릴까요?" → 그 부서 완료 때 푸시 1번.
// 서버 요청: 탭 열 때 '내 알림 목록' 1번뿐(지시서 목록은 목록 화면이 이미 받아 둔 것을 그대로 씀).

const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
const pad = (n) => String(n).padStart(2, '0');
const ymdOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayYmd = () => ymdOf(new Date());
const shiftYmd = (ymd, days) => {
    const [y, m, d] = ymd.split('-').map(Number);
    return ymdOf(new Date(y, m - 1, d + days));
};
const dayDiff = (ymd) => {
    const [y, m, d] = ymd.split('-').map(Number);
    const t = new Date();
    t.setHours(0, 0, 0, 0);
    return Math.round((new Date(y, m - 1, d).getTime() - t.getTime()) / 86400000);
};
const dayName = (ymd) => {
    const [y, m, d] = ymd.split('-').map(Number);
    return WEEK[new Date(y, m - 1, d).getDay()];
};
const shortDay = (ymd) => {
    const diff = dayDiff(ymd);
    if (diff === 0) return '오늘';
    if (diff === 1) return '내일';
    if (diff === -1) return '어제';
    const [, m, d] = ymd.split('-').map(Number);
    return `${m}/${d}(${dayName(ymd)})`;
};
function hhmm(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// 마지막으로 보던 날짜 — 지시서 열었다 돌아와도 그 날짜 그대로
let lastDay = null;

export default function MobileWorkStatus({ items, onOpenCard }) {
    const [day, setDayRaw] = useState(() => lastDay || todayYmd());
    const setDay = (v) => { lastDay = v; setDayRaw(v); };
    const [watches, setWatches] = useState(() => new Set());
    const [ask, setAsk] = useState(null); // { order, step, kind }
    const [busy, setBusy] = useState(false);
    const [toast, setToast] = useState(null); // { text, error }
    const stripRef = useRef(null);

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

    // 납기 날짜별 건수 — 위쪽 날짜 띠
    const dates = useMemo(() => {
        const counts = new Map();
        for (const o of items) {
            const d = dueYmd(o);
            if (d) counts.set(d, (counts.get(d) || 0) + 1);
        }
        return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([d, n]) => ({ d, n }));
    }, [items]);

    // 그 날 지시서 — 덜 끝난 것 먼저, 같으면 배송방법 순(퀵→화물/택배→납품…)·거래처명
    const rows = useMemo(() => {
        return items
            .filter((o) => dueYmd(o) === day)
            .map((o) => {
                const steps = stepsOf(o);
                return { order: o, steps, allDone: steps.length > 0 && steps.every((s) => s.doneAt) };
            })
            .sort((a, b) =>
                (a.allDone - b.allDone)
                || (deliveryOf(a.order).rank - deliveryOf(b.order).rank)
                || String(a.order.companyName || '').localeCompare(String(b.order.companyName || ''), 'ko'));
    }, [items, day]);
    const siblings = useMemo(() => rows.map((r) => r.order.orderNumber), [rows]);
    const doneCount = rows.filter((r) => r.allDone).length;

    // 날짜 띠에서 지금 날짜가 보이게
    useEffect(() => {
        const el = stripRef.current?.querySelector('.is-active');
        el?.scrollIntoView({ block: 'nearest', inline: 'center' });
    }, [day, dates.length]);

    const onChip = (order, st) => {
        if (st.doneAt || st.added) return;
        const kind = watches.has(watchKey(order.orderNumber, st.key)) ? 'unwatch' : 'watch';
        setAsk({ order, step: st, kind });
    };

    const confirm = async () => {
        if (!ask) return;
        const { order, step, kind } = ask;
        const key = watchKey(order.orderNumber, step.key);
        setBusy(true);
        try {
            const r = kind === 'watch'
                ? await watchDept(order.orderNumber, step)
                : await unwatchDept(order.orderNumber, step.key);
            if (!r.ok) {
                setToast({ text: r.message, error: true });
                return;
            }
            setWatches((prev) => {
                const next = new Set(prev);
                if (kind === 'watch') next.add(key); else next.delete(key);
                return next;
            });
            setToast({ text: kind === 'watch' ? `'${step.label}' 완료되면 알려드릴게요` : `'${step.label}' 알림을 취소했어요` });
        } finally {
            setBusy(false);
            setAsk(null);
        }
    };

    const diff = dayDiff(day);

    return (
        <div className="mws">
            <div className="mws-daynav">
                <button type="button" className="mws-nav-btn" onClick={() => setDay(shiftYmd(day, -1))} aria-label="전날">‹</button>
                <div className="mws-day">
                    <strong>{Number(day.slice(5, 7))}월 {Number(day.slice(8, 10))}일</strong>
                    <span>{dayName(day)}요일</span>
                    {diff === 0
                        ? <em className="mws-today">오늘</em>
                        : <button type="button" className="mws-gotoday" onClick={() => setDay(todayYmd())}>오늘로</button>}
                </div>
                <button type="button" className="mws-nav-btn" onClick={() => setDay(shiftYmd(day, 1))} aria-label="다음날">›</button>
            </div>

            {dates.length > 0 && (
                <div className="mws-strip" ref={stripRef}>
                    {dates.map(({ d, n }) => (
                        <button
                            key={d}
                            type="button"
                            className={`mws-strip-chip${d === day ? ' is-active' : ''}${dayDiff(d) < 0 ? ' is-past' : ''}`}
                            onClick={() => setDay(d)}
                        >
                            {shortDay(d)} <b>{n}</b>
                        </button>
                    ))}
                </div>
            )}

            {rows.length === 0 ? (
                <div className="mws-empty">이 날 나가는 지시서가 없어요</div>
            ) : (
                <>
                    <p className="mws-summary">
                        지시서 <b>{rows.length}</b>건 · 다 끝난 것 <b className="ok">{doneCount}</b>
                        <span>회색 부서를 누르면 완료 알림을 받아요</span>
                    </p>
                    <ul className="mws-list">
                        {rows.map(({ order, steps, allDone }) => {
                            const done = steps.filter((s) => s.doneAt).length;
                            const dlv = deliveryOf(order);
                            return (
                                <li key={order.orderNumber} className={`mws-card${allDone ? ' is-alldone' : ''}`}>
                                    <Link
                                        to={`/m/worksheets/${encodeURIComponent(order.orderNumber)}`}
                                        state={{ siblings }}
                                        className="mws-card-top"
                                        onPointerDown={() => onOpenCard?.(true)}
                                        onClick={() => onOpenCard?.(false)}
                                    >
                                        <span className="mws-thumb">
                                            {order.worksheetThumbnailUrl
                                                ? <img src={order.worksheetThumbnailUrl} alt="" loading="lazy" />
                                                : <span className="mws-thumb-none">지시서</span>}
                                        </span>
                                        <span className="mws-info">
                                            <span className="mws-co">{order.companyName || '거래처 미상'}</span>
                                            {order.title && <span className="mws-title">{order.title}</span>}
                                            <span className="mws-meta">
                                                <span className={`mws-dlv${dlv.rank === 1 ? ' is-quick' : ''}`}>{dlv.label}</span>
                                                {steps.length > 0 && (
                                                    <span className={`mws-count${allDone ? ' ok' : ''}`}>
                                                        {allDone ? '모두 완료' : `${done}/${steps.length} 완료`}
                                                    </span>
                                                )}
                                            </span>
                                        </span>
                                    </Link>
                                    {steps.length > 0 && (
                                        <div className="mws-bar" aria-hidden="true">
                                            <span style={{ width: `${(done / steps.length) * 100}%` }} />
                                        </div>
                                    )}
                                    <div className="mws-chips">
                                        {steps.length === 0 && <span className="mws-nodept">배정된 부서가 없어요</span>}
                                        {steps.map((st) => {
                                            const watched = watches.has(watchKey(order.orderNumber, st.key));
                                            const cls = st.doneAt ? 'is-done' : watched ? 'is-watched' : 'is-todo';
                                            return (
                                                <button
                                                    key={st.key}
                                                    type="button"
                                                    className={`mws-chip ${cls}${st.added ? ' is-added' : ''}`}
                                                    onClick={() => onChip(order, st)}
                                                    disabled={!!st.doneAt || st.added}
                                                >
                                                    {st.doneAt ? (
                                                        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" /></svg>
                                                    ) : watched ? (
                                                        <span aria-hidden="true">🔔</span>
                                                    ) : null}
                                                    <span className="mws-chip-name">{st.added ? `+ ${st.label}` : st.label}</span>
                                                    {st.doneAt && <span className="mws-chip-time">{hhmm(st.doneAt)}</span>}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </li>
                            );
                        })}
                    </ul>
                </>
            )}

            {toast && <div className={`mws-toast${toast.error ? ' error' : ''}`} onClick={() => setToast(null)}>{toast.text}</div>}

            <CompletionConfirmModal
                open={!!ask}
                icon={ask?.kind === 'unwatch' ? '🔕' : '🔔'}
                title={ask ? (ask.kind === 'watch' ? `'${ask.step.label}' 완료되면 알려드릴까요?` : `'${ask.step.label}' 알림을 취소할까요?`) : ''}
                description={ask
                    ? `${ask.order.companyName || ask.order.orderNumber}${ask.order.title ? ` · ${ask.order.title}` : ''}\n${ask.kind === 'watch' ? '그 부서가 완료하면 휴대폰 알림이 한 번 와요.' : '이 부서가 완료돼도 알림이 오지 않아요.'}`
                    : ''}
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
