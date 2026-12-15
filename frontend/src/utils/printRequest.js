// 지시서 인쇄 요청(사용자 2026-12-15) — 현장 프로그램·모바일 지시서 공용.
// [인쇄 요청] → 서버에 쌓임 → 사무실 워처에 팝업 → 누가 [인쇄하기] 누르면 그 PC 프린터로 1장.
// 요청한 화면은 몇 초마다 상태를 물어 '인쇄됐어요' 알림을 띄운다(다른 지시서로 넘어가도 계속 지켜봄).
import { ensurePrintPushEndpoint } from './push.js';

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:8080';

const POLL_MS = 3000;
const WATCH_MAX_MS = 24 * 60 * 60 * 1000; // 서버도 24시간 지나면 만료
// 비용: 10분 넘게 아무도 안 누르면 30초에 한 번만 물음(켜 둔 현장 PC 가 하루 종일 3초마다 묻지 않게)
const SLOW_AFTER_MS = 10 * 60 * 1000;
const SLOW_EVERY = 10; // 3초 × 10 = 30초
let tick = 0;

// orderNumber → { id, status, printedBy, label, startedAt }
const tracked = new Map();
const listeners = new Set();
let timer = null;

function emit(evt) {
    listeners.forEach((fn) => {
        try { fn(evt); } catch { /* 화면 쪽 오류는 무시 */ }
    });
}

/** 상태 바뀔 때마다 부름: { type: 'printed'|'dismissed'(사무실이 따로 출력)|'canceled'|'expired'|'change', orderNumber, req } */
export function subscribePrintRequests(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

export function getTrackedPrintRequest(orderNumber) {
    return tracked.get(orderNumber) || null;
}

async function pollOnce() {
    const pending = [...tracked.entries()].filter(([, r]) => r.status === 'PENDING');
    if (pending.length === 0) {
        clearInterval(timer);
        timer = null;
        return;
    }
    // 화면이 안 보이면(폰 잠금·다른 앱) 묻지 않음 — 돌아오면 다음 차례에 바로
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    tick += 1;
    await Promise.all(pending.map(async ([orderNumber, r]) => {
        if (Date.now() - r.startedAt > SLOW_AFTER_MS && tick % SLOW_EVERY !== 0) return;
        if (Date.now() - r.startedAt > WATCH_MAX_MS) {
            tracked.set(orderNumber, { ...r, status: 'EXPIRED' });
            emit({ type: 'expired', orderNumber, req: tracked.get(orderNumber) });
            return;
        }
        try {
            const res = await fetch(`${BASE_URL}/api/public/print-requests/${r.id}`, { cache: 'no-store' });
            if (!res.ok) return;
            const body = await res.json();
            if (body.status && body.status !== r.status) {
                const next = { ...r, status: body.status, printedBy: body.printedBy || null };
                tracked.set(orderNumber, next);
                const type = body.status === 'PRINTED' ? 'printed'
                    : body.status === 'DISMISSED' ? 'dismissed'
                        : body.status === 'CANCELED' ? 'canceled'
                        : body.status === 'EXPIRED' ? 'expired' : 'change';
                emit({ type, orderNumber, req: next });
            }
        } catch { /* 네트워크 잠깐 끊김 — 다음 차례에 다시 */ }
    }));
}

function ensurePolling() {
    if (timer) return;
    timer = setInterval(pollOnce, POLL_MS);
    if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible' && timer) pollOnce();
        });
    }
}

/**
 * 인쇄 요청 보내기. 같은 지시서에 대기 중인 요청이 있으면 서버가 새로 안 만들고 그걸 돌려줌(alreadyPending).
 * @returns {Promise<{id, status, alreadyPending}>}
 */
export async function sendPrintRequest(orderNumber, { requester, source, label, copies } = {}) {
    // 인쇄 완료 알림용 — 처음이면 '알림 허용?' 한 번(이 함수는 버튼 누른 직후 바로 불려야 아이폰도 창이 뜸)
    const pushEndpoint = await ensurePrintPushEndpoint();
    const res = await fetch(
        `${BASE_URL}/api/public/worksheets/${encodeURIComponent(orderNumber)}/print-request`,
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ requester: requester || '', source: source || 'MOBILE', pushEndpoint, copies: copies || 1 }),
        },
    );
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.message || '인쇄 요청을 보내지 못했습니다.');
    const req = {
        id: body.id,
        status: body.status || 'PENDING',
        printedBy: body.printedBy || null,
        copies: body.copies || copies || 1,
        label: label || orderNumber,
        startedAt: Date.now(),
    };
    tracked.set(orderNumber, req);
    emit({ type: 'change', orderNumber, req });
    if (req.status === 'PENDING') ensurePolling();
    return { ...req, alreadyPending: !!body.alreadyPending };
}

/** 잘못 누른 요청 취소 — 아직 아무도 인쇄 안 했을 때만 된다. */
export async function cancelPrintRequest(orderNumber) {
    const r = tracked.get(orderNumber);
    if (!r) return false;
    const res = await fetch(`${BASE_URL}/api/public/print-requests/${r.id}/cancel`, { method: 'POST' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.message || '요청을 취소하지 못했습니다.');
    const next = { ...r, status: body.status || r.status, printedBy: body.printedBy || r.printedBy };
    tracked.set(orderNumber, next);
    if (body.canceled) emit({ type: 'canceled', orderNumber, req: next });
    else if (next.status === 'PRINTED') emit({ type: 'printed', orderNumber, req: next });
    else if (next.status === 'DISMISSED') emit({ type: 'dismissed', orderNumber, req: next });
    return !!body.canceled;
}
