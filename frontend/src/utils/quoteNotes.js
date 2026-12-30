// 휴대폰 관리자모드 — 지시서 카드의 명세서 상태, 견적 요청, 손글씨 견적서 (서버 QuoteNoteController, 관리자 로그인 전용)
const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:8080';
const ROOT = `${BASE_URL}/api/admin/quote-notes`;

async function call(token, path, init = {}) {
    let res;
    try {
        res = await fetch(`${ROOT}${path}`, {
            cache: 'no-store', ...init, headers: { Authorization: `Bearer ${token}` },
        });
    } catch {
        throw new Error('인터넷 연결을 확인해 주세요.');
    }
    if (res.ok) return res.json();
    const body = await res.json().catch(() => ({}));
    const err = new Error(res.status === 401 ? '관리자 로그인 시간이 끝났어요.' : body.message || `서버 오류 (${res.status})`);
    err.expired = res.status === 401;
    throw err;
}

const at = (orderNumber) => `/${encodeURIComponent(orderNumber)}`;

/** { 주문번호: 카드상태 } — 아무 표시 없는 지시서는 빠져 있다. */
export const fetchCards = (token, donePages = 1) => call(token, `?donePages=${donePages}`).then((r) => r.items || {});

/** 발주관리 카드용 — asked = 견적요청 중(빨간 느낌표), written = 견적서 첨부됨. 둘 다 { 주문번호: { by } } */
export const fetchQuoteAsks = (token) => call(token, '/asked').then((r) => ({ asked: r.items || {}, written: r.written || {} }));

/** 지금 견적요청 중인 지시서 번호 — 로그인 없이(번호만, 금액 없음). 목록 알림창용. */
export async function fetchAskedNos() {
    const res = await fetch(`${BASE_URL}/api/public/worksheets/quote-asks`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`서버 오류 (${res.status})`);
    return (await res.json()).orderNumbers || [];
}

/** 이미 알린 견적요청 — 지시서를 보고 목록으로 돌아올 때마다 같은 창이 또 뜨지 않게. 새로고침하면 비운다. */
export const toldAsks = new Set();

/** 견적서는 김길수 사장님이 쓴다 — 다른 사람이 쓴 것만 이름으로. */
export const quoteWriter = (by) => (!by || by === '김길수' ? '사장님' : `${by}님`);
export const quoteAttachedText = (by) => `${quoteWriter(by)}이 견적을 올려놨어요`;

/** 홈페이지에 볼 명세서가 있는지(이지폼에만 있는 연결 대기는 아님). */
export const hasStatement = (note) => note.state === 'draft' || note.state === 'done';

export const fetchQuoteNote = (token, orderNumber) => call(token, at(orderNumber));

/** PC 용 — 사진 주소만(획 좌표는 크고 PC 에선 안 쓴다). */
export const fetchQuoteImages = (token, orderNumber) => call(token, `${at(orderNumber)}?drawing=false`);

export const requestQuote = (token, orderNumber, on, by) =>
    call(token, `${at(orderNumber)}/request?on=${on}&by=${encodeURIComponent(by || '')}`, { method: 'PUT' });

export function saveQuoteDrawing(token, orderNumber, { images, drawing, by }) {
    const form = new FormData();
    images.forEach((b, i) => form.append('files', b, `quote-${i + 1}.jpg`));
    // 획이 많으면 글자칸 크기 제한에 걸리므로 파일로 보낸다
    form.append('drawing', new Blob([JSON.stringify(drawing)], { type: 'application/json' }), 'drawing.json');
    return call(token, `${at(orderNumber)}/drawing?by=${encodeURIComponent(by || '')}`, { method: 'POST', body: form });
}

export const deleteQuoteDrawing = (token, orderNumber) => call(token, `${at(orderNumber)}/drawing`, { method: 'DELETE' });

/** 찍은 견적서 올리기 — 예전 사진은 새 사진으로 바뀐다. */
export function replaceQuotePhotos(token, orderNumber, { files, by }) {
    const form = new FormData();
    files.forEach((f, i) => form.append('files', f, f.name || `quote-${i + 1}.jpg`));
    return call(token, `${at(orderNumber)}/photos?by=${encodeURIComponent(by || '')}`, { method: 'POST', body: form });
}

export const deleteQuotePhoto = (token, orderNumber, url) =>
    call(token, `${at(orderNumber)}/photos?url=${encodeURIComponent(url)}`, { method: 'DELETE' });

/** 카드 색·맨 아랫줄 — 발주관리 명세서 카드와 같은 뜻(초록=완료, 노랑=임시저장·연결 대기, 빨강=견적요청). */
const STATE_LABEL = { done: '명세서 완료', draft: '임시저장', pending: '이지폼 완료' };
export function cardLook(card) {
    const state = card?.state;
    const asked = !!card?.quoteRequested;
    const tone = asked ? 'quote' : state === 'done' ? 'done' : state === 'draft' || state === 'pending' ? 'draft' : 'none';
    let text = '';
    if (asked) text = card.quoteRequestedBy ? `${card.quoteRequestedBy}님이 견적을 요청했어요` : '';
    else if (card?.quoteWrittenAt) text = quoteAttachedText(card.quoteWrittenBy);
    const label = STATE_LABEL[state] || '명세서 전';
    return { tone, text, bar: !asked ? label : STATE_LABEL[state] ? `견적 요청 · ${label}` : '견적 요청됨' };
}
