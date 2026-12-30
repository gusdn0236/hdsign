import { useEffect, useRef, useState } from 'react';
import { FailCopyButton } from '../../../components/common/FailCopy';
import { PadEngine } from './padEngine.js';
import './QuotePad.css';

/** 명세서 옆에 놓는 지시서·견적서(name) — 보기만(한 손가락 이동, 두 손가락 확대). rot = 화면을 눕혀 볼 때 90 */
export default function WorksheetPane({ pdfDoc, pageNo, rot, name = '지시서' }) {
    const stage = useRef(null);
    const paper = useRef(null);
    const detail = useRef(null);
    const ink = useRef(null);
    const engine = useRef(null);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        const e = new PadEngine({
            stage: stage.current, paper: paper.current, detail: detail.current, ink: ink.current, readOnly: true,
            onError: (err) => setError(err?.message || '지시서를 그리지 못했어요.'),
        });
        engine.current = e;
        return () => { e.destroy(); engine.current = null; };
    }, []);

    useEffect(() => {
        let alive = true;
        setError('');
        setLoading(true);
        pdfDoc.getPage(pageNo)
            .then((page) => { if (alive) engine.current?.open(page, [], rot); })
            .catch((err) => { if (alive) setError(err?.message || `${name}를 불러오지 못했어요.`); })
            .finally(() => { if (alive) setLoading(false); });
        return () => { alive = false; };
    }, [pdfDoc, pageNo, rot, name]);

    return (
        <div className="qpad-stage stv-stage" ref={stage}>
            <div className="qpad-paper" ref={paper} />
            <div className="qpad-layer" ref={detail} />
            <canvas className="qpad-layer" ref={ink} />
            {loading && <div className="qpad-loading stv-ws-loading">{name} 불러오는 중…</div>}
            {error && (
                <div className="stv-ws-error" role="alert" onPointerDown={(e) => e.stopPropagation()}>
                    <p>{name}를 불러오지 못했어요.</p>
                    <FailCopyButton title={`모바일 명세서 보기 — ${name} 실패`} msg={error} />
                </div>
            )}
        </div>
    );
}
