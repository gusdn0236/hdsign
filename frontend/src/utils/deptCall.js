// 부서 호출(2026-12-18 사용자) — 작업현황 점 → [📢 호출] → 그 부서 책상 태블릿이 띵동 울리고 답한다.
// '완료 알림'(completionWatch.js)은 기다렸다 받는 것, 이건 지금 묻는 것.
// 서버: DeptCallController. 물어본 화면은 몇 초마다 답을 물어 팝업(DeptCallReplies), 휴대폰은 푸시도 온다.
import { ensurePrintPushEndpoint } from './push.js';
import { DEPARTMENTS, deptMatchNames } from '../data/workProgress.js';
import { DEPT_TABLETS } from '../data/workers.js';
import dingDongUrl from '../assets/dingdong.mp3';

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:8080';
const POLL_MS = 4000; // 8초보다 짧아야 함 — 서버가 그 안에 조회가 없으면 푸시를 보냄(중복 알림)
const KEEP_MS = 30 * 24 * 60 * 60 * 1000; // 서버도 30일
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

// 'n분 전에 물어봤어요' — 물어본 쪽·받은 쪽 공용
export function askedAgo(seconds) {
    const m = Math.floor(Math.max(0, seconds) / 60);
    if (m < 1) return '방금 물어봤어요';
    if (m < 60) return `${m}분 전에 물어봤어요`;
    const h = Math.floor(m / 60);
    return h < 24 ? `${h}시간 전에 물어봤어요` : `${Math.floor(h / 24)}일 전에 물어봤어요`;
}

// ── 물어본 쪽: 메시지처럼 보내 놓고 끝, 답이 오면 화면에 뜬다(2026-12-24 사용자) ─────────────
// id → { id, orderNumber, deptKey, deptLabel, orderText, thumbnailUrl, status, answer, lostAt, ringAt, notice }
// notice = 아직 [확인] 안 한 소식: 'answered' | 'closed' | null. 새로고침해도 확인할 때까지 남는다.
const tracked = new Map();
const listeners = new Set();
let timer = null;
let restored = false;

function save() {
    try {
        if (tracked.size) localStorage.setItem(STORE_KEY, JSON.stringify([...tracked.values()]));
        else localStorage.removeItem(STORE_KEY);
    } catch { /* 저장 불가 환경 — 무시 */ }
}

function restore() {
    if (restored) return;
    restored = true;
    try {
        const list = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
        if (!Array.isArray(list)) return;
        list.forEach((c) => {
            if (c?.id && Date.now() - c.ringAt < KEEP_MS && !tracked.has(c.id)) tracked.set(c.id, c);
        });
    } catch { /* 무시 */ }
}

function emit(type, call) {
    save();
    listeners.forEach((fn) => {
        try { fn({ type, call }); } catch { /* 화면 쪽 오류는 무시 */ }
    });
}

const waiting = () => [...tracked.values()].filter((c) => c.status === 'PENDING');

/** 아직 확인 안 한 답·닫힘 소식들 */
export function deptCallNotices() {
    restore();
    return [...tracked.values()].filter((c) => c.notice);
}

/** 이 지시서·부서에 물어보고 답을 기다리는 중이면 그 호출 */
export function waitingCallFor(orderNumber, deptKey) {
    restore();
    return waiting().find((c) => c.orderNumber === orderNumber && c.deptKey === deptKey) || null;
}

/** [확인] — 창이 닫힌 것뿐이고 호출이 살아 있으면(태블릿 꺼짐) 답은 계속 기다린다 */
export function ackDeptCall(id) {
    const c = tracked.get(id);
    if (!c) return;
    if (c.status === 'PENDING') tracked.set(id, { ...c, notice: null });
    else tracked.delete(id);
    emit('ack', c);
}

/** fn({ type: 'sent'|'answered'|'closed'|'ack', call }) */
export function subscribeDeptCalls(fn) {
    listeners.add(fn);
    restore(); // 새로고침·앱을 다시 켜도 기다리던 답 이어서
    ensurePolling();
    return () => listeners.delete(fn);
}

async function pollOnce() {
    const pending = waiting();
    if (pending.length === 0) {
        clearInterval(timer);
        timer = null;
        return;
    }
    if (document.visibilityState === 'hidden') return;
    try {
        const asked = pending.slice(-50); // 서버도 한 번에 50건까지
        const res = await fetch(`${BASE_URL}/api/public/dept-calls?ids=${asked.map((c) => c.id).join(',')}`, { cache: 'no-store' });
        if (!res.ok) return;
        const list = await res.json();
        if (!Array.isArray(list)) return;
        const byId = new Map(list.map((b) => [b.id, b]));
        asked.forEach(({ id }) => {
            const c = tracked.get(id);
            const b = byId.get(id);
            if (!c || c.status !== 'PENDING') return;
            if (!b || b.status === 'CANCELED' || b.status === 'EXPIRED') {
                tracked.delete(id);
                save();
            } else if (b.status === 'ANSWERED') {
                const next = { ...c, status: b.status, answer: b.answer || null, notice: 'answered' };
                tracked.set(id, next);
                emit('answered', next);
            } else if (b.status === 'CLOSED') {
                // 태블릿이 꺼졌을 때 이미 알렸으면 또 띄우지 않음
                if (c.lostAt && !c.notice) { tracked.delete(id); save(); return; }
                const next = { ...c, status: b.status, notice: 'closed' };
                tracked.set(id, next);
                emit('closed', next);
            } else if (b.lostAt && b.lostAt !== c.lostAt) {
                const next = { ...c, lostAt: b.lostAt, notice: 'closed' };
                tracked.set(id, next);
                emit('closed', next);
            }
        });
    } catch { /* 네트워크 잠깐 끊김 — 다음 차례에 */ }
}

function ensurePolling() {
    if (timer || waiting().length === 0) return;
    timer = setInterval(pollOnce, POLL_MS);
    pollOnce();
}

if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && timer) pollOnce();
    });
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
        const call = {
            id: body.id,
            orderNumber,
            deptKey: dept.key,
            deptLabel: dept.label,
            orderText: orderText || body.orderText || orderNumber,
            thumbnailUrl: body.thumbnailUrl || null,
            status: 'PENDING',
            answer: null,
            lostAt: null,
            ringAt: Date.now(),
            notice: null,
        };
        restore();
        tracked.set(call.id, call);
        emit('sent', call);
        ensurePolling();
        return { ok: true, call, online: !!body.online, again: !!body.again };
    } catch {
        return { ok: false, message: '서버에 연결하지 못했어요. 다시 시도해 주세요.' };
    }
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

/** ✕ — 답장 없이 닫기. 물어본 쪽에 '답장 없이 호출창이 닫혔어요'가 뜬다. */
export async function closeDeptCall(id, by) {
    const res = await fetch(`${BASE_URL}/api/public/dept-calls/${id}/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ by }),
    });
    if (!res.ok && res.status !== 404) throw new Error('닫지 못했어요. 다시 눌러 주세요.');
}

// 화면 팝업으로 봤으면 알림창에 남은 같은 호출 알림은 지움
export async function clearCallNotification(tag) {
    try {
        const reg = await navigator.serviceWorker?.getRegistration();
        const list = await reg?.getNotifications({ tag });
        list?.forEach((n) => n.close());
    } catch { /* 지원 안 함 — 무시 */ }
}

// 띵동 — Freesound "Ding Dong" by MatthewWong (CC0, freesound.org/s/361564) 를 앞 무음 자르고 크게 다듬은 것(2026-12-24).
// 브라우저 규칙상 화면을 한 번 만진 뒤에만 소리가 난다. 파일을 못 받았으면 아래 합성음으로 대신 울린다.
let audioCtx = null;
const CHIME_PARTIALS = [[1, 0.55, 1.1], [2, 0.2, 0.7], [3, 0.14, 0.4], [5.4, 0.06, 0.12]]; // [배수, 크기, 울림(초)]
let dingBuffer = null;
let dingLoading = false;
async function loadDing() {
    if (dingBuffer || dingLoading || !audioCtx) return;
    dingLoading = true;
    try {
        const res = await fetch(dingDongUrl);
        if (res.ok) dingBuffer = await audioCtx.decodeAudioData(await res.arrayBuffer());
    } catch { /* 다음에 다시 받아 봄 */ }
    dingLoading = false;
}

export function unlockDingAudio() {
    try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        if (!audioCtx) audioCtx = new AC();
        if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
        loadDing();
    } catch { /* 소리 못 냄 — 화면만 */ }
}

export function playDingDong() {
    try {
        unlockDingAudio();
        if (!audioCtx) return;
        if (navigator.vibrate) navigator.vibrate([200, 120, 200]);
        if (dingBuffer) {
            const src = audioCtx.createBufferSource();
            src.buffer = dingBuffer;
            src.connect(audioCtx.destination);
            src.start();
            return;
        }
        const t0 = audioCtx.currentTime + 0.02;
        // 배달 주문 알림처럼 밝고 경쾌한 '띵동~'(2026-12-24 사용자) — 높은 음을 빠르게 이어 치고 '동'만 길게. 종처럼 치는 순간 가장 크고 천천히 사라지며, 높은 배음일수록 먼저 사라진다.
        // 마지막에 부드럽게 눌러(tanh) 찢어짐 없이 크게 — 이걸 빼면 약 5dB 작아진다.
        const loud = audioCtx.createWaveShaper();
        loud.curve = Float32Array.from({ length: 2049 }, (_, i) => 0.95 * Math.tanh(2.6 * (i / 1024 - 1)));
        loud.connect(audioCtx.destination);
        [[1174.66, 0, 1], [932.33, 0.3, 1.7]].forEach(([freq, at, ring]) => {
            CHIME_PARTIALS.forEach(([mult, peak, len]) => {
                const decay = len * ring;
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
    } catch { /* 무시 */ }
}
