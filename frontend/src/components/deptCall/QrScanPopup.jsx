import { useEffect, useState } from 'react';
import { qrMachineForTablet } from '../../data/workers.js';
import CallIcon from './CallIcon.jsx';
import WorksheetPicture from './WorksheetPicture.jsx';

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:8080';
const POLL_MS = 2000;
const SHOW_MS = 8000;

const RESULT = {
    DONE: { text: '완료 처리됐어요', tone: 'is-done', icon: 'check' },
    AGAIN: { text: '이미 완료 처리된 지시서예요', tone: 'is-again', icon: 'check' },
    CLOSED: { text: '사무실에서 이미 마감한 지시서예요', tone: 'is-again', icon: 'check' },
    NOT_FOUND: { text: '지시서를 찾을 수 없어요', tone: 'is-fail', icon: 'close' },
};

/**
 * 책상 태블릿 + QR 기계 한 세트(2026-12-24 사용자) — 같은 부서 기계로 찍으면 이 화면에 결과가 뜬다.
 * 기계와 태블릿은 직접 연결하지 않고 둘 다 서버만 본다. 8초 뒤 저절로 닫히고, 연달아 찍으면 새 것으로 바뀐다.
 */
export default function QrScanPopup({ tablet }) {
    const machine = qrMachineForTablet(tablet);
    const [scan, setScan] = useState(null);

    useEffect(() => {
        if (!machine) return undefined;
        let alive = true;
        let busy = false;
        let cursor = null;
        const poll = async () => {
            if (busy || document.visibilityState !== 'visible') return;
            busy = true;
            try {
                const q = `machine=${encodeURIComponent(machine)}${cursor == null ? '' : `&after=${cursor}`}`;
                const res = await fetch(`${BASE_URL}/api/public/qr-scans?${q}`, { cache: 'no-store' });
                if (!res.ok) return;
                const body = await res.json();
                if (!alive) return;
                cursor = body.cursor;
                const last = body.scans[body.scans.length - 1];
                if (!last) return;
                setScan(last);
                window.dispatchEvent(new Event('hd-qr-scan'));
            } catch { /* 다음 차례에 */ } finally {
                busy = false;
            }
        };
        poll();
        const t = setInterval(poll, POLL_MS);
        document.addEventListener('visibilitychange', poll);
        return () => {
            alive = false;
            clearInterval(t);
            document.removeEventListener('visibilitychange', poll);
        };
    }, [machine]);

    useEffect(() => {
        if (!scan) return undefined;
        const t = setTimeout(() => setScan(null), SHOW_MS);
        return () => clearTimeout(t);
    }, [scan]);

    if (!scan) return null;
    const r = RESULT[scan.result] || RESULT.DONE;
    const found = scan.result !== 'NOT_FOUND';

    return (
        <div className="dc-backdrop dcq" role="dialog" aria-modal="true" aria-labelledby="dcq-title">
            <div className="dc-card dcr-card" key={scan.id}>
                <div className={`dc-panel ${r.tone}`}>
                    <div className="dc-from"><CallIcon name={r.icon} />QR</div>
                    <div className="dc-big" id="dcq-title">{r.text}</div>
                </div>
                {found && <WorksheetPicture key={scan.orderNumber} orderNumber={scan.orderNumber} thumbnailUrl={scan.thumbnailUrl} />}
                <div className="dc-body">
                    <div className="dcr-order">
                        <b>{scan.client || scan.orderNumber}</b>
                        {scan.title}
                    </div>
                    <button type="button" className="dc-btn is-plain" onClick={() => setScan(null)}>확인</button>
                </div>
            </div>
        </div>
    );
}
