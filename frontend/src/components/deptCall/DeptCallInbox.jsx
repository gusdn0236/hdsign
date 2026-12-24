import { useEffect, useRef, useState } from 'react';
import { getStoredWorker } from '../../data/workerStorage.js';
import { isDeptTablet } from '../../data/workers.js';
import { getPushEndpoint, ensurePrintPushEndpoint, isPushSupported } from '../../utils/push.js';
import { answerDeptCall, askedAgo, clearCallNotification, closeDeptCall, fetchInbox, playDingDong, unlockDingAudio } from '../../utils/deptCall.js';
import CallIcon from './CallIcon.jsx';
import WorksheetPicture from './WorksheetPicture.jsx';
import dingDongUrl from '../../assets/dingdong.mp3';
import './DeptCall.css';

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:8080';
const POLL_MS = 5000;
const SECOND_DING_MS = 2000;

// 일회용(2026-12-24) — 화면 꺼졌을 때 알림음을 태블릿 설정에서 띵동으로 바꾸려고 받는 버튼. 한 번 누르면 그 태블릿에선 사라짐. 다 받으면 지워도 됨.
const DING_SAVED_KEY = 'hdsign_ding_downloaded';

const MINUTES = [['MIN5', 5], ['MIN15', 15], ['MIN30', 30]];

/**
 * 책상 태블릿 — 부서 호출 받기(2026-12-18 사용자). 담당이 '태블릿 도장실' 같은 부서 태블릿일 때만 동작.
 * 화면이 보이는 동안 5초마다 서버에 물어 호출이 오면 띵동 + 큰 카드. 소리는 2초 간격으로 딱 두 번, 카드는 답하거나 ✕ 누를 때까지 그대로(2026-12-24).
 * 화면 꺼짐 방지(Wake Lock)도 여기서 — 꺼지면 호출을 못 받으니까.
 */
export default function DeptCallInbox() {
    const [tablet, setTablet] = useState(() => {
        const w = getStoredWorker();
        return isDeptTablet(w) ? w : null;
    });
    const [calls, setCalls] = useState([]);
    const [ring, setRing] = useState(0); // 새 호출·다시 울리기마다 +1
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    const [notifPerm, setNotifPerm] = useState(() => (isPushSupported() ? Notification.permission : 'unsupported'));
    const [dingSaved, setDingSaved] = useState(() => localStorage.getItem(DING_SAVED_KEY) === '1');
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
        on(); // 띵동 파일 미리 받아 두기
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
                if (fresh) setRing((n) => n + 1);
                list.forEach((c) => clearCallNotification(`call-${c.id}`));
                // 선입선출 — 먼저 온 호출이 떠 있고, 답하면 다음 것(2026-12-24 사용자). 서버가 온 순서대로 준다.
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

    // 띵동 두 번 — 두 번째 전에 답하면 멈춤
    const hasCall = calls.length > 0;
    useEffect(() => {
        if (!ring || !hasCall) return undefined;
        playDingDong();
        const t = setTimeout(playDingDong, SECOND_DING_MS);
        return () => clearTimeout(t);
    }, [ring]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => { if (!hasCall) setRing(0); }, [hasCall]);

    // 답하자마자 다음 호출로 바뀔 때 두 번 눌러 엉뚱한 데 답하지 않게 잠깐 버튼 잠금
    const callId = calls[0]?.id;
    const [settledId, setSettledId] = useState(null);
    useEffect(() => {
        const t = setTimeout(() => setSettledId(callId ?? null), 600);
        return () => clearTimeout(t);
    }, [callId]);

    if (!tablet) return null;

    const call = calls[0];
    const client = (call?.orderText || call?.orderNumber || '').split(' · ')[0]; // 서버 글 = '거래처 · 제목'
    const locked = busy || settledId !== callId;
    const close = async () => {
        if (!call || locked) return;
        setBusy(true);
        setErr('');
        try {
            await closeDeptCall(call.id, tablet);
            setCalls((prev) => prev.filter((c) => c.id !== call.id));
        } catch (e) {
            setErr(e.message || '닫지 못했어요. 다시 눌러 주세요.');
        } finally {
            setBusy(false);
        }
    };
    const answer = async (key) => {
        if (!call || locked) return;
        setBusy(true);
        setErr('');
        try {
            if (key === 'DONE') {
                // 다 됐으면 작업완료도 같이(태블릿 [작업완료]와 같은 기록)
                const res = await fetch(
                    `${BASE_URL}/api/public/worksheets/${encodeURIComponent(call.orderNumber)}/worker-complete`,
                    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ worker: tablet, callId: call.id }) },
                );
                // 400·404 = 사무실에서 이미 완료로 넘긴 지시서 — 답만 보냄
                if (!res.ok && res.status !== 400 && res.status !== 404) throw new Error('작업완료 처리에 실패했어요.');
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
                    <CallIcon name="bell" />호출 알림 켜기
                </button>
            )}
            {!dingSaved && notifPerm !== 'default' && !call && (
                <a
                    className="dci-perm"
                    href={dingDongUrl}
                    download="띵동.mp3"
                    onClick={() => {
                        localStorage.setItem(DING_SAVED_KEY, '1');
                        setTimeout(() => setDingSaved(true), 500); // 다운로드가 시작된 뒤 버튼 제거
                    }}
                >
                    <CallIcon name="bell" />띵동 소리 다운로드
                </a>
            )}
            {call && (
                <div className="dc-backdrop dci-screen" role="alertdialog" aria-modal="true" aria-labelledby="dci-title">
                    <div className="dc-panel is-call">
                        <div className="dc-from" key={ring}><CallIcon name="bell" />{call.requester} 호출</div>
                        <div className="dc-big" id="dci-title"><span className="dci-client">{client} 작업</span> <span>혹시 다 됐나요?</span></div>
                        <div className="dc-ago">{askedAgo(call.askedSecondsAgo || 0)}</div>
                        <button type="button" className="dc-x" disabled={busy} onClick={close} aria-label="답장 없이 닫기"><CallIcon name="close" /></button>
                        {calls.length > 1 && <span className="dc-count">+{calls.length - 1}건</span>}
                    </div>
                    <WorksheetPicture key={call.id} orderNumber={call.orderNumber} thumbnailUrl={call.thumbnailUrl} />
                    <div className="dci-answers">
                        <button type="button" className="dc-btn is-done" disabled={busy} onClick={() => answer('DONE')}>
                            <CallIcon name="check" />다 됐어요
                        </button>
                        <button type="button" className="dc-btn is-later" disabled={busy} onClick={() => answer('NOT_YET')}>
                            <span>아직 안 됐어요</span> <small>(나중에)</small>
                        </button>
                        {MINUTES.map(([key, min]) => (
                            <button key={key} type="button" className="dci-min" disabled={busy} onClick={() => answer(key)}>
                                <b>{min}</b>분 뒤
                            </button>
                        ))}
                        {err && <div className="dc-err" role="alert">{err}</div>}
                    </div>
                </div>
            )}
        </>
    );
}
