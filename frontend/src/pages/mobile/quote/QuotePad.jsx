import { useEffect, useRef, useState } from 'react';
import { FailCopyButton } from '../../../components/common/FailCopy';
import CompletionConfirmModal from '../../../components/common/CompletionConfirmModal.jsx';
import { FAIL_COPY_GUIDE } from '../../../utils/failReport';
import { useBackClose } from '../../../hooks/useBackClose.js';
import { PadEngine, exportPages } from './padEngine.js';
import './QuotePad.css';

const COLORS = [
    { value: '#111827', name: '검정' },
    { value: '#dc2626', name: '빨강' },
    { value: '#1d4ed8', name: '파랑' },
];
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
export default function QuotePad({ pdfDoc, orderNumber, company, savedDrawing, savedAt, startRot = 0, canRotate, onSave, onClose }) {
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
    const [wide, setWide] = useState(false);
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
            const vp = page.getViewport({ scale: 1 });
            const isWide = vp.width > vp.height;
            setWide(isWide);
            e.onChange = (strokes) => {
                pages.current = { ...pages.current, [pageNo]: strokes };
                setDirty(true);
                setCanUndo(e.history.length > 0);
                setHasInk(Object.values(pages.current).some((s) => s.length));
                clearTimeout(draftTimer.current);
                draftTimer.current = setTimeout(() => { draftTimer.current = 0; saveDraft.current(); }, 700);
            };
            e.open(page, pages.current[pageNo] || [], isWide ? rotNow.current : 0);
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
            const images = await exportPages(pdfDoc, inked);
            await onSave({ images, drawing: { v: 1, pages: inked } });
            clearDraft();
            close();
        } catch (err) {
            saveDraft.current();
            setError(err?.message || '견적서를 저장하지 못했어요.');
            setSaving(false);
        }
    };

    const turn = () => {
        const next = rot ? 0 : 90;
        setRot(next);
        engine.current?.turn(next);
    };

    const dot = Math.max(2, Math.min(40, pen.width * k));

    return (
        <div className="qpad" role="dialog" aria-modal="true" aria-label="견적서 쓰기">
            <header className="qpad-top">
                <button type="button" className="qpad-btn" disabled={saving} onClick={() => (dirty ? setAsking(true) : close())}>닫기</button>
                <div className="qpad-title"><b>{company}</b><span>견적서</span></div>
                <button type="button" className="qpad-btn qpad-save" disabled={saving || !dirty || !hasInk} onClick={save}>
                    {saving ? '저장 중…' : '저장'}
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
                    <button type="button" className="qpad-btn" onClick={() => setError('')}>계속 쓰기</button>
                </div>
            )}

            <footer className="qpad-tools">
                {(pdfDoc.numPages > 1 || (canRotate && wide)) && (
                    <div className="qpad-row qpad-row--page">
                        {pdfDoc.numPages > 1 && (
                            <>
                                <button type="button" className="qpad-btn" disabled={pageNo <= 1} onClick={() => setPageNo(pageNo - 1)}>이전 쪽</button>
                                <span className="qpad-page">{pageNo} / {pdfDoc.numPages}</span>
                                <button type="button" className="qpad-btn" disabled={pageNo >= pdfDoc.numPages} onClick={() => setPageNo(pageNo + 1)}>다음 쪽</button>
                            </>
                        )}
                        {canRotate && wide && (
                            <button type="button" className="qpad-btn" aria-pressed={!!rot} onClick={turn}>지시서 돌리기</button>
                        )}
                    </div>
                )}
                <div className="qpad-row">
                    {COLORS.map((c) => (
                        <button
                            key={c.value}
                            type="button"
                            className="qpad-color"
                            style={{ '--c': c.value }}
                            aria-label={c.name}
                            aria-pressed={!erase && pen.color === c.value}
                            onClick={() => { setPen({ ...pen, color: c.value }); setErase(false); }}
                        />
                    ))}
                    <button type="button" className="qpad-btn" aria-pressed={erase} onClick={() => setErase(!erase)}>지우개</button>
                    <button type="button" className="qpad-btn" disabled={!canUndo} onClick={() => engine.current?.undo()}>되돌리기</button>
                </div>
                <label className="qpad-row qpad-width">
                    <span>굵기</span>
                    <input
                        type="range"
                        min={WIDTH.min}
                        max={WIDTH.max}
                        value={pen.width}
                        onChange={(e) => { setPen({ ...pen, width: Number(e.target.value) }); setErase(false); }}
                    />
                    <span className="qpad-dot" aria-hidden="true"><i style={{ width: dot, height: dot, background: pen.color }} /></span>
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
