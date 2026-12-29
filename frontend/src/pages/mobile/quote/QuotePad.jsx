import { useEffect, useRef, useState } from 'react';
import { FailCopyButton } from '../../../components/common/FailCopy';
import CompletionConfirmModal from '../../../components/common/CompletionConfirmModal.jsx';
import { FAIL_COPY_GUIDE } from '../../../utils/failReport';
import { useBackClose } from '../../../hooks/useBackClose.js';
import { PadEngine, exportPages } from './padEngine.js';
import { tap } from './tap.js';
import './QuotePad.css';

const COLORS = [
    { value: '#111827', name: '검정' },
    { value: '#dc2626', name: '빨강' },
    { value: '#1d4ed8', name: '파랑' },
];
const LINE = { fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' };

/** 펜꽂이에 꽂힌 마커 — 고른 펜이 쑥 올라온다(CSS). */
const Marker = ({ color }) => (
    <svg viewBox="0 0 40 92" aria-hidden="true">
        <path d="M20 2c2 0 3 1.6 3.4 4L26 19H14l2.6-13C17 3.6 18 2 20 2z" fill={color} />
        <path d="M13 18h14l4 13H9z" fill="#dfe5e3" />
        <path d="M8 31h24v61H8z" fill={color} />
        <path d="M12 31h4v61h-4z" fill="#fff" opacity="0.28" />
        <path d="M8 40h24v3H8z" fill="#fff" opacity="0.5" />
    </svg>
);
const Eraser = () => (
    <svg viewBox="0 0 40 92" aria-hidden="true">
        <path d="M8 31V12a7 7 0 0 1 7-7h10a7 7 0 0 1 7 7v19z" fill="#f2a097" />
        <path d="M8 28h24v64H8z" fill="#3f5d57" />
        <path d="M8 36h24v4H8zM8 44h24v4H8z" fill="#fff" opacity="0.75" />
    </svg>
);
const WIDTH = { min: 2, max: 24, start: 6 };
const TOOL_KEY = 'hdsign_quote_pen';
const draftKey = (no) => `hdsign_quote_draft_${no}`;

function readJson(key) {
    try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; }
}
function writeJson(key, value) {
    try {
        if (value) localStorage.setItem(key, JSON.stringify(value));
        else localStorage.removeItem(key);
    } catch { /* 저장 공간 없음 — 그리기는 계속 */ }
}

/**
 * 지시서 위에 손으로 쓰는 견적서(사용자 2026-12-29 — 김길수 사장님이 펜·손가락으로).
 * 저장 안 한 글씨는 이 기기에 남겨 두어 앱이 꺼져도 다시 열면 이어진다.
 */
export default function QuotePad({ pdfDoc, orderNumber, company, savedDrawing, savedAt, startRot = 0, onSave, onErase, onClose }) {
    const [start] = useState(() => {
        const draft = readJson(draftKey(orderNumber));
        const useDraft = !!draft?.pages && draft.base === (savedAt || null);
        return { pages: (useDraft ? draft.pages : savedDrawing?.pages) || {}, fromDraft: useDraft };
    });
    const pages = useRef(start.pages);
    const engine = useRef(null);
    const stage = useRef(null);
    const paper = useRef(null);
    const detail = useRef(null);
    const ink = useRef(null);
    const draftTimer = useRef(0);

    const [pen, setPen] = useState(() => {
        const p = readJson(TOOL_KEY);
        return {
            color: COLORS.some((c) => c.value === p?.color) ? p.color : COLORS[0].value,
            width: p?.width >= WIDTH.min && p?.width <= WIDTH.max ? p.width : WIDTH.start,
        };
    });
    const [erase, setErase] = useState(false);
    const [pageNo, setPageNo] = useState(1);
    const [rot, setRot] = useState(startRot);
    const [ready, setReady] = useState(false);
    const [k, setK] = useState(0.3);
    const [canUndo, setCanUndo] = useState(false);
    const [hasInk, setHasInk] = useState(() => Object.values(start.pages).some((s) => s.length));
    const [dirty, setDirty] = useState(start.fromDraft);
    const [saving, setSaving] = useState(false);
    const [asking, setAsking] = useState(false);
    const [error, setError] = useState('');
    const [tip, setTip] = useState(start.fromDraft ? '저장하지 않은 글씨를 다시 불러왔어요' : '한 손가락으로 쓰고, 두 손가락으로 확대·이동해요');

    const close = useBackClose(onClose, () => {
        if (saving) return false;
        if (dirty) setAsking(true);
        return !dirty;
    });

    useEffect(() => {
        if (!tip) return undefined;
        const t = setTimeout(() => setTip(''), 3500);
        return () => clearTimeout(t);
    }, [tip]);

    const saveDraft = useRef(null);
    saveDraft.current = () => writeJson(draftKey(orderNumber), { base: savedAt || null, pages: pages.current });
    useEffect(() => {
        const flush = () => {
            if (!draftTimer.current) return;
            clearTimeout(draftTimer.current);
            draftTimer.current = 0;
            saveDraft.current();
        };
        const onHide = () => { if (document.visibilityState === 'hidden') flush(); };
        document.addEventListener('visibilitychange', onHide);
        return () => {
            document.removeEventListener('visibilitychange', onHide);
            flush();
        };
    }, []);

    useEffect(() => {
        const e = new PadEngine({
            stage: stage.current,
            paper: paper.current,
            detail: detail.current,
            ink: ink.current,
            onView: setK,
            onPen: () => setTip('펜으로 쓰는 동안 손가락은 지시서를 움직여요'),
            onError: () => setError('지시서를 그리지 못했어요. 닫았다가 다시 열어 주세요.'),
        });
        engine.current = e;
        return () => { e.destroy(); engine.current = null; };
    }, []);

    useEffect(() => {
        engine.current.tool = { ...pen, erase };
        writeJson(TOOL_KEY, pen);
    }, [pen, erase]);

    // 쪽을 열 때 — 회전은 바꿔도 다시 열지 않으므로 지금 값만 쓴다
    const rotNow = useRef(rot);
    rotNow.current = rot;
    useEffect(() => {
        let alive = true;
        setReady(false);
        setCanUndo(false);
        pdfDoc.getPage(pageNo).then((page) => {
            const e = engine.current;
            if (!alive || !e) return;
            e.onChange = (strokes) => {
                pages.current = { ...pages.current, [pageNo]: strokes };
                setDirty(true);
                setCanUndo(e.history.length > 0);
                setHasInk(Object.values(pages.current).some((s) => s.length));
                clearTimeout(draftTimer.current);
                draftTimer.current = setTimeout(() => { draftTimer.current = 0; saveDraft.current(); }, 700);
            };
            e.open(page, pages.current[pageNo] || [], rotNow.current);
            setReady(true);
        }).catch(() => alive && setError('지시서를 불러오지 못했어요. 닫았다가 다시 열어 주세요.'));
        return () => { alive = false; };
    }, [pdfDoc, pageNo]);

    const clearDraft = () => {
        clearTimeout(draftTimer.current);
        draftTimer.current = 0;
        writeJson(draftKey(orderNumber), null);
    };

    const save = async () => {
        if (saving) return;
        setSaving(true);
        setError('');
        try {
            const inked = Object.fromEntries(Object.entries(pages.current).filter(([, s]) => s.length));
            if (!hasInk) await onErase(); // 다 지우고 저장 = 견적서를 없앤다
            else await onSave({ images: await exportPages(pdfDoc, inked), drawing: { v: 1, pages: inked } });
            clearDraft();
            close();
        } catch (err) {
            saveDraft.current();
            setError(err?.message || '견적서를 저장하지 못했어요.');
            setSaving(false);
        }
    };

    const turn = () => {
        const next = rot ? 0 : 90; // 가로 ↔ 세로 두 방향만
        setRot(next);
        engine.current?.turn(next);
    };

    const inkWidth = Math.max(1.5, Math.min(26, pen.width * k)); // 지금 배율에서 실제로 그어지는 굵기

    return (
        <div className="qpad" role="dialog" aria-modal="true" aria-label="견적서 쓰기">
            <header className="qpad-top">
                <button type="button" className="qpad-close" disabled={saving} {...tap(() => (dirty ? setAsking(true) : close()))}>
                    <svg viewBox="0 0 24 24" {...LINE} aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
                    닫기
                </button>
                <div className="qpad-title"><b>{company}</b><span>견적서</span></div>
                <button type="button" className="qpad-save" disabled={saving || !dirty || !(hasInk || savedDrawing)} {...tap(save)}>
                    {saving ? '저장 중…' : hasInk || !savedDrawing ? '저장' : '견적서 지우기'}
                </button>
            </header>

            <div className="qpad-stage" ref={stage}>
                <div className="qpad-paper" ref={paper} />
                <div className="qpad-layer" ref={detail} />
                <canvas className="qpad-layer" ref={ink} />
                {!ready && !error && <div className="qpad-loading">지시서 불러오는 중…</div>}
            </div>
            {tip && <div className="qpad-tip" role="status">{tip}</div>}
            {error && (
                <div className="qpad-error" role="alert">
                    <p>{error}{dirty && ' 쓴 글씨는 이 기기에 남아 있어요.'}</p>
                    <FailCopyButton title="모바일 견적서 저장 실패" msg={`${orderNumber} · ${error}`} />
                    <small>{FAIL_COPY_GUIDE}</small>
                    <button type="button" className="qpad-back" {...tap(() => setError(''))}>계속 쓰기</button>
                </div>
            )}

            <footer className="qpad-dock">
                {pdfDoc.numPages > 1 && (
                    <div className="qpad-pages">
                        <button type="button" aria-label="이전 쪽" disabled={pageNo <= 1} {...tap(() => setPageNo(pageNo - 1))}>
                            <svg viewBox="0 0 24 24" {...LINE} aria-hidden="true"><path d="M14 6l-6 6 6 6" /></svg>
                        </button>
                        <span>{pageNo} / {pdfDoc.numPages}</span>
                        <button type="button" aria-label="다음 쪽" disabled={pageNo >= pdfDoc.numPages} {...tap(() => setPageNo(pageNo + 1))}>
                            <svg viewBox="0 0 24 24" {...LINE} aria-hidden="true"><path d="M10 6l6 6-6 6" /></svg>
                        </button>
                    </div>
                )}
                <div className="qpad-pens">
                    {COLORS.map((c) => (
                        <button
                            key={c.value}
                            type="button"
                            className="qpad-pen"
                            aria-label={c.name}
                            aria-pressed={!erase && pen.color === c.value}
                            {...tap(() => { setPen({ ...pen, color: c.value }); setErase(false); })}
                        >
                            <Marker color={c.value} />
                        </button>
                    ))}
                    <button type="button" className="qpad-pen" aria-label="지우개" aria-pressed={erase} {...tap(() => setErase(!erase))}>
                        <Eraser />
                    </button>
                </div>
                <div className="qpad-acts">
                    <button type="button" className="qpad-act" disabled={!canUndo} {...tap(() => engine.current?.undo())}>
                        <svg viewBox="0 0 24 24" {...LINE} aria-hidden="true"><path d="M8 5L4 9l4 4" /><path d="M4 9h10a5.5 5.5 0 0 1 0 11h-4" /></svg>
                        되돌리기
                    </button>
                    <button type="button" className="qpad-act" {...tap(turn)}>
                        <svg viewBox="0 0 24 24" {...LINE} aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.5-5.8" /><path d="M20 3v4.500h-4.5" /></svg>
                        회전
                    </button>
                </div>
                <label className="qpad-width">
                    <span className="qpad-sr">굵기</span>
                    <span className="qpad-slide">
                        <input
                            type="range"
                            min={WIDTH.min}
                            max={WIDTH.max}
                            value={pen.width}
                            onChange={(e) => { setPen({ ...pen, width: Number(e.target.value) }); setErase(false); }}
                        />
                    </span>
                    <svg className="qpad-sample" viewBox="0 0 84 40" aria-hidden="true">
                        <path d="M16 24c8-14 15-14 21-4s13 9 31-5" fill="none" stroke={pen.color} strokeWidth={inkWidth} strokeLinecap="round" />
                    </svg>
                </label>
            </footer>

            <CompletionConfirmModal
                open={asking}
                title="저장하지 않고 나갈까요?"
                description="지금 쓴 글씨는 사라져요."
                yesLabel="네, 저장하지 않고 나갈게요"
                noLabel="아니요, 계속 쓸게요"
                icon="!"
                tone="undo"
                onYes={() => { clearDraft(); close(); }}
                onNo={() => setAsking(false)}
            />
        </div>
    );
}
