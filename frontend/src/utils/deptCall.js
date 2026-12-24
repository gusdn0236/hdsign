// 부서 호출(2026-12-18 사용자) — 작업현황 점 → [📢 호출] → 그 부서 책상 태블릿이 띵동 울리고 답한다.
// '완료 알림'(completionWatch.js)은 기다렸다 받는 것, 이건 지금 묻는 것.
// 서버: DeptCallController. 물어본 화면은 몇 초마다 답을 물어 팝업(DeptCallReplies), 휴대폰은 푸시도 온다.
import { ensurePrintPushEndpoint } from './push.js';
import { DEPARTMENTS, deptMatchNames } from '../data/workProgress.js';
import { DEPT_TABLETS } from '../data/workers.js';

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:8080';
const POLL_MS = 4000;
const NO_ANSWER_MS = 3 * 60 * 1000; // 3분 동안 답 없으면 '아직 답이 없어요'
const TTL_MS = 2 * 60 * 60 * 1000; // 서버도 2시간 지나면 만료
const STORE_KEY = 'hd_dept_calls';

export const ANSWER_LABEL = {
    DONE: '다 됐어요',
    MIN5: '5분 뒤 완료',
    MIN15: '15분 뒤 완료',
    MIN30: '30분 뒤 완료',
    NOT_YET: '아직 안 됐어요',
};

// 이 부서 책상 태블릿 이름들(배송팀처럼 여러 대일 수 있음)
export function tabletsForDept(deptKey) {
    const d = DEPARTMENTS.find((x) => x.key === deptKey);
    if (!d) return [];
    return DEPT_TABLETS.filter((t) => d.slots.includes(t.slot)).map((t) => t.name);
}

// 지금 켜져 있는 태블릿 이름 Set (최근 1분 안에 서버에 물어본 것)
export async function loadOnlineTablets() {
    try {
        const res = await fetch(`${BASE_URL}/api/public/dept-calls/online`, { cache: 'no-store' });
        if (!res.ok) return new Set();
        const list = await res.json();
        return new Set(Array.isArray(list) ? list : []);
    } catch {
        return new Set();
    }
}

// ── 물어본 쪽: 답 기다리기 ─────────────────────────────────────────────
// id → { id, orderNumber, deptLabel, orderText, status, answer, startedAt, ringAt, noAnswerShown }
const tracked = new Map();
const listeners = new Set();
let timer = null;

function save() {
    try {
        const list = [...tracked.values()].filter((c) => c.status === 'PENDING');
        if (list.length) localStorage.setItem(STORE_KEY, JSON.stringify(list));
        else localStorage.removeItem(STORE_KEY);
    } catch { /* 저장 불가 환경 — 무시 */ }
}

function restore() {
    try {
        const list = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
        if (!Array.isArray(list)) return;
        list.forEach((c) => {
            if (c?.id && Date.now() - c.startedAt < TTL_MS && !tracked.has(c.id)) tracked.set(c.id, c);
        });
    } catch { /* 무시 */ }
}

function emit(evt) {
    listeners.forEach((fn) => {
        try { fn(evt); } catch { /* 화면 쪽 오류는 무시 */ }
    });
}

/** evt: { type: 'sent'|'answered'|'noanswer'|'expired'|'canceled'|'ring', call } */
export function subscribeDeptCalls(fn) {
    listeners.add(fn);
    // 새로고침해도 기다리던 호출 이어서(사무실 PC)
    if (tracked.size === 0) restore();
    if ([...tracked.values()].some((c) => c.status === 'PENDING')) ensurePolling();
    return () => listeners.delete(fn);
}

async function pollOnce() {
    const pending = [...tracked.values()].filter((c) => c.status === 'PENDING');
    if (pending.length === 0) {
        clearInterval(timer);
        timer = null;
        return;
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    await Promise.all(pending.map(async (c) => {
        if (Date.now() - c.startedAt > TTL_MS) {
            const next = { ...c, status: 'EXPIRED' };
            tracked.set(c.id, next);
            emit({ type: 'expired', call: next });
            return;
        }
        try {
            const res = await fetch(`${BASE_URL}/api/public/dept-calls/${c.id}`, { cache: 'no-store' });
            if (!res.ok) {
                if (res.status === 404) {
                    tracked.delete(c.id);
                    emit({ type: 'canceled', call: c });
                }
                return;
            }
            const body = await res.json();
            if (body.status && body.status !== 'PENDING') {
                const next = { ...c, status: body.status, answer: body.answer || null, answeredBy: body.answeredBy || null };
                tracked.set(c.id, next);
                emit({
                    type: body.status === 'ANSWERED' ? 'answered' : body.status === 'EXPIRED' ? 'expired' : 'canceled',
                    call: next,
                });
                return;
            }
            if (!c.noAnswerShown && Date.now() - c.ringAt > NO_ANSWER_MS) {
                const next = { ...c, noAnswerShown: true };
                tracked.set(c.id, next);
                emit({ type: 'noanswer', call: next });
            }
        } catch { /* 네트워크 잠깐 끊김 — 다음 차례에 */ }
    }));
    save();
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
 * 부서 호출 보내기. 사용자 터치 안에서 불러야 휴대폰이 알림 권한 창을 띄울 수 있다.
 * @param dept { key, label } — 작업현황 점(step)
 * @param opts { requester, office } — office=true 면 사무실 웹(푸시 대신 화면 조회 + 사무실 완료 알림)
 * @returns { ok, call?, online?, again?, message? }
 */
export async function sendDeptCall(orderNumber, dept, { requester, office = false, orderText } = {}) {
    const tablets = tabletsForDept(dept.key);
    if (tablets.length === 0) return { ok: false, message: `'${dept.label}'에는 책상 태블릿이 없어요.` };
    const pushEndpoint = office ? 'OFFICE' : await ensurePrintPushEndpoint();
    try {
        const res = await fetch(`${BASE_URL}/api/public/worksheets/${encodeURIComponent(orderNumber)}/dept-calls`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                deptKey: dept.key,
                deptLabel: dept.label,
                tablets,
                matchNames: deptMatchNames(dept.key),
                requester: requester || (office ? '사무실' : ''),
                pushEndpoint,
            }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, message: body.message || '물어보지 못했어요. 다시 시도해 주세요.' };
        const now = Date.now();
        const call = {
            id: body.id,
            orderNumber,
            deptKey: dept.key,
            deptLabel: dept.label,
            orderText: orderText || body.orderText || orderNumber,
            thumbnailUrl: body.thumbnailUrl || null,
            status: body.status || 'PENDING',
            answer: body.answer || null,
            startedAt: tracked.get(body.id)?.startedAt || now,
            ringAt: now,
            noAnswerShown: false,
        };
        tracked.set(call.id, call);
        save();
        emit({ type: 'sent', call });
        ensurePolling();
        return { ok: true, call, online: !!body.online, again: !!body.again };
    } catch {
        return { ok: false, message: '서버에 연결하지 못했어요. 다시 시도해 주세요.' };
    }
}

/** [다시 울리기] */
export async function ringAgain(id) {
    const c = tracked.get(id);
    try {
        const res = await fetch(`${BASE_URL}/api/public/dept-calls/${id}/ring`, { method: 'POST' });
        if (!res.ok) return false;
        if (c) {
            const next = { ...c, ringAt: Date.now(), noAnswerShown: false };
            tracked.set(id, next);
            save();
            emit({ type: 'ring', call: next });
            ensurePolling();
        }
        return true;
    } catch {
        return false;
    }
}

/** [그만] — 호출 취소(태블릿 화면에서도 사라짐) */
export async function cancelDeptCall(id) {
    const c = tracked.get(id);
    tracked.delete(id);
    save();
    if (c) emit({ type: 'canceled', call: { ...c, status: 'CANCELED' } });
    try {
        await fetch(`${BASE_URL}/api/public/dept-calls/${id}/cancel`, { method: 'POST' });
    } catch { /* 2시간 뒤 서버가 만료시킴 */ }
}

// ── 태블릿 쪽: 받은 호출 ─────────────────────────────────────────────
export async function fetchInbox(tablet, endpoint) {
    const q = `tablet=${encodeURIComponent(tablet)}${endpoint ? `&endpoint=${encodeURIComponent(endpoint)}` : ''}`;
    const res = await fetch(`${BASE_URL}/api/public/dept-calls/inbox?${q}`, { cache: 'no-store' });
    if (!res.ok) throw new Error('inbox');
    const list = await res.json();
    return Array.isArray(list) ? list : [];
}

export async function answerDeptCall(id, answer, by) {
    const res = await fetch(`${BASE_URL}/api/public/dept-calls/${id}/answer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answer, by }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.message || '답을 보내지 못했어요.');
    return body;
}

// 화면 팝업으로 봤으면 알림창에 남은 같은 호출 알림은 지움
export async function clearCallNotification(tag) {
    try {
        const reg = await navigator.serviceWorker?.getRegistration();
        const list = await reg?.getNotifications({ tag });
        list?.forEach((n) => n.close());
    } catch { /* 지원 안 함 — 무시 */ }
}

// 띵동 — 소리 파일 없이 WebAudio 로 두 음(높은 음 → 낮은 음). 브라우저 규칙상 화면을 한 번 만진 뒤에만 소리가 난다.
let audioCtx = null;
const CHIME_PARTIALS = [[1, 0.5, 2.6], [2, 0.3, 2.0], [3, 0.16, 1.3], [4.2, 0.07, 0.6]]; // [배수, 크기, 울림(초)]
export function unlockDingAudio() {
    try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        if (!audioCtx) audioCtx = new AC();
        if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    } catch { /* 소리 못 냄 — 화면만 */ }
}

export function playDingDong() {
    try {
        unlockDingAudio();
        if (!audioCtx) return;
        const t0 = audioCtx.currentTime + 0.02;
        // 흔한 초인종 음(미 → 도). 종처럼 치는 순간 가장 크고 천천히 사라지며, 높은 배음일수록 먼저 사라진다.
        // 마지막에 부드럽게 눌러(tanh) 찢어짐 없이 크게 — 이걸 빼면 약 5dB 작아진다.
        const loud = audioCtx.createWaveShaper();
        loud.curve = Float32Array.from({ length: 2049 }, (_, i) => 0.95 * Math.tanh(2.6 * (i / 1024 - 1)));
        loud.connect(audioCtx.destination);
        [[659.25, 0], [523.25, 0.5]].forEach(([freq, at]) => {
            CHIME_PARTIALS.forEach(([mult, peak, decay]) => {
                const osc = audioCtx.createOscillator();
                const gain = audioCtx.createGain();
                osc.type = 'sine';
                osc.frequency.value = freq * mult;
                gain.gain.setValueAtTime(0.0001, t0 + at);
                gain.gain.exponentialRampToValueAtTime(peak, t0 + at + 0.005);
                gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + decay);
                osc.connect(gain).connect(loud);
                osc.start(t0 + at);
                osc.stop(t0 + at + decay + 0.05);
            });
        });
        if (navigator.vibrate) navigator.vibrate([200, 120, 200]);
    } catch { /* 무시 */ }
}
