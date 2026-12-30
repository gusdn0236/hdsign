import { useEffect, useMemo, useState } from 'react';
import { useBackClose } from '../../../hooks/useBackClose.js';
import { useScreenOrientation } from '../../../utils/kioskFullscreen.js';
import { tap } from './tap.js';
import { imageDoc } from './imageDoc.js';
import WorksheetPane from './WorksheetPane.jsx';
import './QuoteSheet.css';

const HEAD = 56; // 위 막대 높이(QuoteSheet.css .stv-top 과 같게)
const BAR = 72; // 태블릿 아래 버튼 줄 높이(.stv-bar 와 같게)

/**
 * 명세서가 아직 없고 견적서(손글씨·사진)만 있을 때 — 견적서를 화면 가득(사용자 2026-12-30).
 * 든 방향대로 먼저 보여주고, 세로로 들었을 때만 [가로로 보기]로 눕힌다.
 * 그림은 눕힌 상자 안이 아니라 화면에 바로 놓고 90도만 돌린다 — 그래야 손가락 확대·이동 방향이 맞다.
 * 태블릿은 버튼을 아래 한 줄에, 휴대폰은 위 막대에.
 */
export default function QuoteSheet({ company, quoteImages, tablet = false, onClose }) {
    const [lay, setLay] = useState(false);
    const [pageNo, setPageNo] = useState(1);
    const { landscape } = useScreenOrientation();
    const [box, setBox] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
    const close = useBackClose(onClose);
    useEffect(() => {
        const on = () => setBox({ w: window.innerWidth, h: window.innerHeight });
        window.addEventListener('resize', on);
        return () => window.removeEventListener('resize', on);
    }, []);

    const doc = useMemo(() => imageDoc(quoteImages), [quoteImages]);
    const isUpright = !landscape && box.h > box.w;
    useEffect(() => { if (!isUpright) setLay(false); }, [isUpright]);
    const turned = isUpright && lay;
    const bottom = tablet ? `calc(${BAR}px + env(safe-area-inset-bottom))` : 0;
    const paneStyle = turned
        ? { inset: `0 ${HEAD}px 0 ${tablet ? BAR : 0}px`, paddingTop: 'env(safe-area-inset-top)' }
        : { inset: `calc(${HEAD}px + env(safe-area-inset-top)) 0 ${bottom} 0` };

    const controls = (
        <>
            {doc.numPages > 1 && (
                <div className="stv-pages">
                    <button type="button" className="stv-btn" aria-label="견적서 이전 쪽" disabled={pageNo <= 1} {...tap(() => setPageNo(pageNo - 1))}>‹</button>
                    <span>{pageNo} / {doc.numPages}</span>
                    <button type="button" className="stv-btn" aria-label="견적서 다음 쪽" disabled={pageNo >= doc.numPages} {...tap(() => setPageNo(pageNo + 1))}>›</button>
                </div>
            )}
            {isUpright && (
                <button type="button" className="stv-btn" {...tap(() => setLay(!lay))}>{lay ? '세로로' : '가로로'}<span className="stv-long"> 보기</span></button>
            )}
        </>
    );

    return (
        <div className="stv" role="dialog" aria-modal="true" aria-label="견적서 보기">
            <div className={`stv-in${turned ? ' is-turned' : ' is-stacked'}`} style={turned ? { width: box.h, height: box.w } : undefined}>
                <header className="stv-top">
                    {!tablet && <button type="button" className="stv-btn" {...tap(close)}>닫기</button>}
                    <div className="stv-title">
                        <b>{company}</b>
                        <span>견적서 · 명세서는 아직 없어요</span>
                    </div>
                    {!tablet && controls}
                </header>
                {tablet && (
                    <div className="stv-bar">
                        <button type="button" className="stv-btn stv-back" {...tap(close)}>
                            <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M16.5 10H3.5M8.5 4.5L3 10l5.5 5.5" />
                            </svg>
                            닫기
                        </button>
                        {controls}
                    </div>
                )}
            </div>
            <div className="stv-ws" style={paneStyle}><WorksheetPane pdfDoc={doc} pageNo={pageNo} rot={turned ? 90 : 0} name="견적서" /></div>
        </div>
    );
}
