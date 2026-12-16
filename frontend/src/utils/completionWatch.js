// 부서 완료 알림 신청(2026-12-16) — 모바일 작업현황 탭에서 부서를 눌러 "완료되면 알려드릴까요?".
// 서버: CompletionWatchController. 알림은 지시서 변경·인쇄 완료와 같은 푸시 구독으로 온다.
import { ensurePrintPushEndpoint, getPushEndpoint } from './push.js';
import { deptMatchNames } from '../data/workProgress.js';

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:8080';
const url = (orderNumber) =>
    `${BASE_URL}/api/public/worksheets/${encodeURIComponent(orderNumber)}/completion-watches`;

// 이 기기가 걸어둔 알림 전부 → Set("주문번호|부서key"). 알림 등록 안 된 기기면 빈 Set. 요청 1번.
export const watchKey = (orderNumber, deptKey) => `${orderNumber}|${deptKey}`;
export async function loadAllWatches() {
    const endpoint = await getPushEndpoint();
    if (!endpoint) return new Set();
    try {
        const res = await fetch(`${BASE_URL}/api/public/completion-watches?endpoint=${encodeURIComponent(endpoint)}`);
        if (!res.ok) return new Set();
        const list = await res.json();
        return new Set((Array.isArray(list) ? list : []).map((w) => watchKey(w.orderNumber, w.deptKey)));
    } catch {
        return new Set();
    }
}

// 반환: { ok, message? }. 사용자 터치 안에서 불러야 아이폰도 권한 창이 뜬다.
export async function watchDept(orderNumber, dept) {
    const endpoint = await ensurePrintPushEndpoint();
    if (!endpoint) {
        return {
            ok: false,
            message: '알림을 허용해야 받을 수 있어요. 아이폰은 홈 화면에 추가한 앱에서만 알림이 와요.',
        };
    }
    try {
        const res = await fetch(url(orderNumber), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                endpoint,
                deptKey: dept.key,
                deptLabel: dept.label,
                matchNames: deptMatchNames(dept.key),
            }),
        });
        if (!res.ok) {
            const body = await res.json().catch(() => ({}));
            return { ok: false, message: body?.message || '알림 신청에 실패했어요.' };
        }
        return { ok: true };
    } catch {
        return { ok: false, message: '서버에 연결하지 못했어요. 다시 시도해 주세요.' };
    }
}

export async function unwatchDept(orderNumber, deptKey) {
    const endpoint = await getPushEndpoint();
    if (!endpoint) return { ok: true };
    try {
        await fetch(url(orderNumber), {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ endpoint, deptKey }),
        });
        return { ok: true };
    } catch {
        return { ok: false, message: '서버에 연결하지 못했어요. 다시 시도해 주세요.' };
    }
}
