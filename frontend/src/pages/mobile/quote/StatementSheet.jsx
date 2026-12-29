import { useEffect, useMemo, useState } from 'react';
import { FailCopyButton } from '../../../components/common/FailCopy';
import { useBackClose } from '../../../hooks/useBackClose.js';
import { useScreenOrientation } from '../../../utils/kioskFullscreen.js';
import { getEstimate } from '../../admin/autoquote/annot/api';
import { tap } from './tap.js';
import WorksheetPane from './WorksheetPane.jsx';
import './StatementSheet.css';

const HEAD = 56; // 위 막대 높이(StatementSheet.css .stv-top 과 같게)

const toNum = (v) => Number(String(v ?? '').replace(/[^0-9.-]/g, '')) || 0;
const won = (v) => (String(v ?? '').trim() ? toNum(v).toLocaleString() : '');

/** 화면에 뿌릴 줄·합계 — 합계는 발주관리 명세서 화면과 같이 공급가액 합(단가×수량). */
function statementRows(estimate) {
    const rows = (Array.isArray(estimate?.grid) ? estimate.grid : []).map((g) => {
        const price = String(g['단가'] ?? '').trim();
        const supply = price ? Math.round(toNum(price) * (toNum(g['수량']) || 1)) : null;
        return {
            code: g['품목코드'] || '', item: g['품목'] || '', spec: g['규격'] || '', qty: g['수량'] || '',
            price: won(price), supply, note: g['비고'] || '',
        };
    });
    return { rows, total: rows.reduce((s, r) => s + (r.supply || 0), 0) };
}

/**
 * 홈페이지 명세서 보기 전용(사용자 2026-12-29) — 발주관리처럼 왼쪽에 지시서(크게), 오른쪽에 명세서.
 * 세로로 들고 있으면 화면을 옆으로 눕힌다. [세로로 보기]는 위 지시서·아래 명세서.
 * 지시서는 눕힌 상자 안이 아니라 화면에 바로 놓고 그림만 90도 돌린다 — 그래야 손가락 확대·이동 방향이 맞다.
 */
export default function StatementSheet({ token, orderId, company, pdfDoc, onClose, onExpired }) {
    const [doc, setDoc] = useState(null);
    const [error, setError] = useState('');
    const [upright, setUpright] = useState(false); // 세로로 보기
    const { landscape } = useScreenOrientation();
    const [box, setBox] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
    const close = useBackClose(onClose);

    useEffect(() => {
        const on = () => setBox({ w: window.innerWidth, h: window.innerHeight });
        window.addEventListener('resize', on);
        return () => window.removeEventListener('resize', on);
    }, []);

    useEffect(() => {
        let alive = true;
        getEstimate(token, orderId).then((d) => {
            if (!alive) return;
            if (d) setDoc(d);
            else setError('명세서를 찾지 못했어요.');
        }).catch((err) => {
            if (!alive) return;
            if (/\(401\)/.test(err.message)) onExpired();
            else setError(err.message || '명세서를 불러오지 못했어요.');
        });
        return () => { alive = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [token, orderId]);

    const { rows, total } = useMemo(() => statementRows(doc?.estimate), [doc]);
    const linked = doc?.estimate?.linkedOrders?.length || 0;
    const isUpright = !landscape && box.h > box.w;
    const turned = isUpright && !upright;
    const stacked = isUpright && upright;
    const [pageNo, setPageNo] = useState(1);
    const wide = turned ? box.h : box.w; // 보는 방향의 가로 길이
    const side = Math.round(wide - Math.max(320, wide * 0.4)); // 왼쪽 지시서 폭
    const tall = Math.round((box.h - HEAD) * 0.42); // 세로로 볼 때 위 지시서 높이
    const compact = !!pdfDoc || stacked;
    let paneStyle;
    let mainStyle;
    if (pdfDoc && stacked) {
        paneStyle = { top: `calc(${HEAD}px + env(safe-area-inset-top))`, left: 0, right: 0, height: tall };
        mainStyle = { marginTop: tall };
    } else if (pdfDoc && turned) {
        paneStyle = { top: 0, left: 0, right: HEAD, height: side, paddingTop: 'env(safe-area-inset-top)' };
        mainStyle = { marginLeft: `calc(${side}px - env(safe-area-inset-top))` };
    } else if (pdfDoc) {
        paneStyle = { top: `calc(${HEAD}px + env(safe-area-inset-top))`, left: 0, bottom: 0, width: side, paddingLeft: 'env(safe-area-inset-left)' };
        mainStyle = { marginLeft: `calc(${side}px - env(safe-area-inset-left))` };
    }

    return (
        <div className="stv" role="dialog" aria-modal="true" aria-label="명세서 보기">
            <div className={`stv-in${turned ? ' is-turned' : ''}${compact ? ' is-compact' : ''}${stacked ? ' is-stacked' : ''}`} style={turned ? { width: box.h, height: box.w } : undefined}>
                <header className="stv-top">
                    <button type="button" className="stv-btn" {...tap(close)}>닫기</button>
                    <div className="stv-title">
                        <b>{company}</b>
                        {doc && <span>{doc.easyformUploadedAt ? '명세서 완료' : '임시저장'}{linked > 1 && ` · 지시서 ${linked}장 합친 명세서`}</span>}
                    </div>
                    {pdfDoc?.numPages > 1 && (
                        <div className="stv-pages">
                            <button type="button" className="stv-btn" aria-label="지시서 이전 쪽" disabled={pageNo <= 1} {...tap(() => setPageNo(pageNo - 1))}>‹</button>
                            <span>{pageNo} / {pdfDoc.numPages}</span>
                            <button type="button" className="stv-btn" aria-label="지시서 다음 쪽" disabled={pageNo >= pdfDoc.numPages} {...tap(() => setPageNo(pageNo + 1))}>›</button>
                        </div>
                    )}
                    {isUpright && (
                        <button type="button" className="stv-btn" {...tap(() => setUpright(!upright))}>{upright ? '가로로' : '세로로'}<span className="stv-long"> 보기</span></button>
                    )}
                </header>
                <div className="stv-main" style={mainStyle}>
                <div className="stv-scroll">
                    {error ? (
                        <div className="stv-msg" role="alert"><p>{error}</p><FailCopyButton title="모바일 명세서 보기 실패" msg={error} /></div>
                    ) : !doc ? (
                        <div className="stv-msg">명세서 불러오는 중…</div>
                    ) : rows.length === 0 ? (
                        <div className="stv-msg">명세서에 적힌 줄이 없어요.</div>
                    ) : (
                        <div className="stv-table" role="table" aria-label="명세서">
                            <div className="stv-row stv-head" role="row">
                                {['품목코드', '품목', '규격', '수량', '단가', '공급가액', '비고'].map((h) => <span key={h} role="columnheader">{h}</span>)}
                            </div>
                            {rows.map((r, i) => (
                                <div className="stv-row" role="row" key={i}>
                                    <span role="cell" className="stv-code">{r.code}</span>
                                    <span role="cell" className="stv-item">{r.item}</span>
                                    <span role="cell" className="stv-spec">{r.spec}</span>
                                    <span role="cell" className="stv-n stv-qty">{r.qty}</span>
                                    <span role="cell" className="stv-n stv-price">{r.price}</span>
                                    <span role="cell" className="stv-n stv-supply">{r.supply == null ? '' : r.supply.toLocaleString()}</span>
                                    <span role="cell" className="stv-note">{r.note}</span>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
                {doc && rows.length > 0 && (
                    <footer className="stv-foot"><span>{rows.length}줄</span><span>합계 <b>{total.toLocaleString()}원</b></span></footer>
                )}
                </div>
            </div>
            {pdfDoc && <div className="stv-ws" style={paneStyle}><WorksheetPane pdfDoc={pdfDoc} pageNo={pageNo} rot={turned ? 90 : 0} /></div>}
        </div>
    );
}
