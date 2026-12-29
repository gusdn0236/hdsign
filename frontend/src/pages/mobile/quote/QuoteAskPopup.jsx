import { useEffect, useState } from 'react';
import { fetchAskedNos, toldAsks } from '../../../utils/quoteNotes.js';

const WATCHERS = ['김길수', '김종임']; // 견적요청 알림창을 띄울 담당자(사용자 2026-12-29)
const HIDE_KEY = 'hdsign_quote_ask_hide_until';
const DAY = 24 * 60 * 60 * 1000;

const hidden = () => {
    try { return Number(localStorage.getItem(HIDE_KEY)) > Date.now(); } catch { return false; }
};

/** 목록을 새로 받을 때(syncedAt) 견적요청이 있으면 알려 주는 창. */
export default function QuoteAskPopup({ worker, syncedAt }) {
    const [nos, setNos] = useState([]);
    const [mute, setMute] = useState(false);
    const watching = WATCHERS.includes(worker);

    useEffect(() => {
        if (!watching || !syncedAt || hidden()) return undefined;
        let alive = true;
        fetchAskedNos().then((next) => {
            if (alive && next.some((n) => !toldAsks.has(n))) setNos(next);
        }).catch(() => { /* 알림만 못 띄움 — 다음 새로고침 때 다시 */ });
        return () => { alive = false; };
    }, [watching, syncedAt]);

    if (!watching || !nos.length) return null;
    const close = () => {
        nos.forEach((n) => toldAsks.add(n));
        if (mute) {
            try { localStorage.setItem(HIDE_KEY, String(Date.now() + DAY)); } catch { /* 저장 못 하면 다음에 또 뜸 */ }
        }
        setNos([]);
        setMute(false);
    };
    return (
        <div className="ws-dept-modal-backdrop">
            <div className="ws-dept-modal" role="alertdialog" aria-modal="true" aria-label="견적요청 알림">
                <h2>새로운 견적요청이 {nos.length}건 있어요</h2>
                <p className="ws-dept-modal-desc">관리자모드에서 빨간 느낌표가 붙은 지시서예요.</p>
                <label className="ws-ask-mute">
                    <input type="checkbox" checked={mute} onChange={(e) => setMute(e.target.checked)} />
                    하루 동안 알림창 띄우지 않기
                </label>
                <div className="ws-dept-modal-actions">
                    <button type="button" className="ws-dept-modal-confirm" onClick={close}>확인</button>
                </div>
            </div>
        </div>
    );
}
