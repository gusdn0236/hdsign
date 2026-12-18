import { useEffect, useRef, useState } from 'react';
import { getStoredWorker } from '../../data/workerStorage.js';
import { isDeptTablet } from '../../data/workers.js';
import { getPushEndpoint, ensurePrintPushEndpoint, isPushSupported } from '../../utils/push.js';
import { answerDeptCall, fetchInbox, playDingDong, unlockDingAudio } from '../../utils/deptCall.js';
import './DeptCall.css';

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:8080';
const POLL_MS = 5000;
const DING_EVERY_MS = 8000;

const ANSWERS = [
    { key: 'DONE', label: '✅ 다 됐어요', sub: '작업완료도 같이 처리돼요', cls: 'is-done' },
    { key: 'MIN5', label: '5분 뒤', cls: 'is-min' },
    { key: 'MIN15', label: '15분 뒤', cls: 'is-min' },
    { key: 'MIN30', label: '30분 뒤', cls: 'is-min' },
    { key: 'NOT_YET', label: '⏳ 아직 안 됐어요', cls: 'is-notyet' },
];

/**
 * 책상 태블릿 — 부서 호출 받기(2026-12-18 사용자). 담당이 '태블릿 도장실' 같은 부서 태블릿일 때만 동작.
 * 화면이 보이는 동안 5초마다 서버에 물어 호출이 오면 띵동 + 큰 카드, 답할 때까지 8초마다 다시 띵동.
 * 화면 꺼짐 방지(Wake Lock)도 여기서 — 꺼지면 호출을 못 받으니까.
 */
export default function DeptCallInbox() {
    const [tablet, setTablet] = useState(() => {
        const w = getStoredWorker();
        return isDeptTablet(w) ? w : null;
    });
    const [calls, setCalls] = useState([]);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    const [notifPerm, setNotifPerm] = useState(() => (isPushSupported() ? Notification.permission : 'unsupported'));
    const ringSeen = useRef(new Map()); // id → ringAt (다시 울리기 감지)

    // 담당이 바뀔 수 있으니(목록에서 설정) 가끔 다시 읽음
    useEffect(() => {
        const t = setInterval(() => {
            const w = getStoredWorker();
            setTablet(isDeptTablet(w) ? w : null);
        }, 3000);
        return () => clearInterval(t);
    }, []);

    // 첫 터치에 소리 잠금 풀기(브라우저 규칙)
    useEffect(() => {
        if (!tablet) return undefined;
        const on = () => unlockDingAudio();
        window.addEventListener('pointerdown', on, { passive: true });
        return () => window.removeEventListener('pointerdown', on);
    }, [tablet]);

    // 화면 꺼짐 방지
    useEffect(() => {
        if (!tablet || !('wakeLock' in navigator)) return undefined;
        let lock = null;
        let alive = true;
        const take = async () => {
            if (!alive || document.visibilityState !== 'visible') return;
            try { lock = await navigator.wakeLock.request('screen'); } catch { /* 저전력 모드 등 — 무시 */ }
        };
        take();
        const onVis = () => { if (document.visibilityState === 'visible') take(); };
        document.addEventListener('visibilitychange', onVis);
        return () => {
            alive = false;
            document.removeEventListener('visibilitychange', onVis);
            try { lock?.release(); } catch { /* 무시 */ }
        };
    }, [tablet]);

    // 받은 호출 조회
    useEffect(() => {
        if (!tablet) { setCalls([]); return undefined; }
        let alive = true;
        const poll = async () => {
            if (document.visibilityState !== 'visible') return;
            try {
                const endpoint = await getPushEndpoint();
                const list = await fetchInbox(tablet, endpoint);
                if (!alive) return;
                let fresh = false;
                list.forEach((c) => {
                    if (ringSeen.current.get(c.id) !== c.ringAt) {
                        ringSeen.current.set(c.id, c.ringAt);
                        fresh = true;
                    }
                });
                if (fresh) playDingDong();
                setCalls(list);
            } catch { /* 다음 차례에 */ }
        };
        poll();
        const t = setInterval(poll, POLL_MS);
        const onVis = () => { if (document.visibilityState === 'visible') poll(); };
        document.addEventListener('visibilitychange', onVis);
        return () => {
            alive = false;
            clearInterval(t);
            document.removeEventListener('visibilitychange', onVis);
        };
    }, [tablet]);

    // 답할 때까지 계속 띵동
    useEffect(() => {
        if (calls.length === 0) return undefined;
        const t = setInterval(() => playDingDong(), DING_EVERY_MS);
        return () => clearInterval(t);
    }, [calls.length]);

    if (!tablet) return null;

    const call = calls[0];
    const answer = async (key) => {
        if (!call || busy) return;
        setBusy(true);
        setErr('');
        try {
            if (key === 'DONE') {
                // 다 됐으면 작업완료도 같이(태블릿 [작업완료]와 같은 기록)
                const res = await fetch(
                    `${BASE_URL}/api/public/worksheets/${encodeURIComponent(call.orderNumber)}/worker-complete`,
                    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ worker: tablet }) },
                );
                if (!res.ok && res.status !== 400) throw new Error('작업완료 처리에 실패했어요.');
            }
            await answerDeptCall(call.id, key, tablet);
            setCalls((prev) => prev.filter((c) => c.id !== call.id));
            if (key === 'DONE') window.dispatchEvent(new Event('hd-dept-call-done'));
        } catch (e) {
            setErr(e.message || '답을 보내지 못했어요. 다시 눌러 주세요.');
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            {notifPerm === 'default' && !call && (
                <button
                    type="button"
                    className="dci-perm"
                    onClick={async () => {
                        await ensurePrintPushEndpoint();
                        setNotifPerm(Notification.permission);
                    }}
                >
                    🔔 호출 알림 켜기 <span>화면이 꺼져 있어도 호출이 와요</span>
                </button>
            )}
            {call && (
                <div className="dci-backdrop" role="alertdialog" aria-modal="true">
                    <div className="dci-card">
                        <div className="dci-ring" aria-hidden="true">📢</div>
                        <div className="dci-from"><b>{call.requester}</b>에서 호출했어요</div>
                        <div className="dci-q">'{call.deptLabel}' 작업 다 됐나요?</div>
                        <div className="dci-order">
                            {call.thumbnailUrl && <img src={call.thumbnailUrl} alt="" />}
                            <span>{call.orderText || call.orderNumber}</span>
                        </div>
                        <div className="dci-answers">
                            {ANSWERS.map((a) => (
                                <button
                                    key={a.key}
                                    type="button"
                                    className={`dci-ans ${a.cls}`}
                                    disabled={busy}
                                    onClick={() => answer(a.key)}
                                >
                                    {a.label}
                                    {a.sub && <small>{a.sub}</small>}
                                </button>
                            ))}
                        </div>
                        {err && <div className="dci-err">{err}</div>}
                        {calls.length > 1 && <div className="dci-more">호출 {calls.length - 1}건 더 있어요</div>}
                    </div>
                </div>
            )}
        </>
    );
}
