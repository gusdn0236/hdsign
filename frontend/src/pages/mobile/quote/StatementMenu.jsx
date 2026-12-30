import { useEffect, useRef, useState } from 'react';
import { tap } from './tap.js';
import './StatementMenu.css';

const ICONS = {
    view: <><path d="M5 3h8l4 4v12H5z" /><path d="M8 11h6M8 14.5h6" /></>,
    ask: <><path d="M4 5h14v10H10l-4 3.5V15H4z" /><path d="M11 7.5v3.2M11 12.7v.1" /></>,
    photo: <><path d="M4 7h3l1.5-2h5l1.5 2h3v11H4z" /><circle cx="11" cy="12.2" r="3" /></>,
    write: <><path d="M4 18l1-4L15 4l3 3L8 17z" /><path d="M13 6l3 3" /></>,
};

/** 지시서 화면 아래 [명세서] — 관리자모드에서 [작업완료] 자리(사용자 2026-12-29). note 가 null 이면 로그인 전. */
export default function StatementMenu({ note, busy, dismissRef, onView, onRequest, onWrite, onPhotos }) {
    const [open, setOpen] = useState(false);
    const wrap = useRef(null);

    useEffect(() => {
        if (!open) return undefined;
        const onDown = (e) => {
            if (wrap.current?.contains(e.target)) return;
            setOpen(false);
            dismissRef.current = true; // 닫으려고 누른 탭이 위아래 바까지 숨기지 않게
            setTimeout(() => { dismissRef.current = false; }, 700);
        };
        document.addEventListener('pointerdown', onDown, true);
        return () => document.removeEventListener('pointerdown', onDown, true);
    }, [open, dismissRef]);

    const noStatement = !!note && (note.state === 'none' || note.state === 'pending');
    const hasQuote = !!note?.images?.length;
    const asked = !!note?.quoteRequested;
    const items = [
        {
            icon: 'view', label: '명세서 보기', run: onView, off: noStatement && !hasQuote,
            sub: noStatement && hasQuote ? '명세서는 아직 없고, 견적서를 볼 수 있어요' : noStatement ? (note.state === 'pending' ? '이지폼에만 있어요 (연결 대기)' : '아직 명세서가 없어요') : '',
        },
        {
            icon: 'ask', label: asked ? '견적 요청 취소' : note?.quoteWrittenAt ? '견적 다시 요청하기' : '견적 요청하기', run: onRequest,
            sub: asked && note.quoteRequestedBy ? `${note.quoteRequestedBy}님이 요청했어요` : '',
        },
        {
            icon: 'write', label: note?.drawing ? '견적서 수정하기' : '견적서 작성하기', run: onWrite,
        },
        {
            icon: 'photo', label: note?.photos?.length ? '견적서 사진 수정하기' : '견적서 사진 올리기', run: onPhotos,
            sub: note?.photos?.length ? `${note.photos.length}장 올라가 있어요` : '',
        },
    ];

    return (
        <div className="wsv-photo-menu-wrap wsv-stmt-wrap" ref={wrap}>
            {open && (
                <div className="wsv-photo-menu" role="menu">
                    {items.map((it) => {
                        const off = it.off || busy;
                        return (
                            <button
                                key={it.icon}
                                type="button"
                                role="menuitem"
                                className="wsv-photo-menu-item wsv-stmt-item"
                                disabled={off}
                                {...tap(() => { if (off) return; setOpen(false); it.run(); })}
                            >
                                <svg viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[it.icon]}</svg>
                                <span>{it.label}{it.sub && <small>{it.sub}</small>}</span>
                            </button>
                        );
                    })}
                </div>
            )}
            <button
                type="button"
                className={`wsv-action-btn wsv-action-complete wsv-stmt-btn${open ? ' is-open' : ''}`}
                aria-haspopup="menu"
                aria-expanded={open}
                {...tap(() => setOpen((v) => !v))}
            >
                <span className="wsv-action-row">
                    <svg viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS.view}</svg>
                    <span className="wsv-action-text">명세서</span>
                    {asked && <span className="wsv-stmt-alert" aria-label="견적 요청됨">!</span>}
                    <svg className="wsv-caret" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 7.5L6 4.5l3 3" /></svg>
                </span>
            </button>
        </div>
    );
}
