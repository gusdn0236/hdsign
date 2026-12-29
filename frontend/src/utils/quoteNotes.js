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

/** { 주문번호: { by } } — 지금 견적요청 중인 지시서만(발주관리 카드의 빨간 느낌표). */
export const fetchQuoteAsks = (token) => call(token, '/asked').then((r) => r.items || {});

export const fetchQuoteNote = (token, orderNumber) => call(token, at(orderNumber));

export const requestQuote = (token, orderNumber, on, by) =>
    call(token, `${at(orderNumber)}/request?on=${on}&by=${encodeURIComponent(by || '')}`, { method: 'PUT' });

export function saveQuoteDrawing(token, orderNumber, { images, drawing, by }) {
    const form = new FormData();
    images.forEach((b, i) => form.append('files', b, `quote-${i + 1}.jpg`));
    // 획이 많으면 글자칸 크기 제한에 걸리므로 파일로 보낸다
    form.append('drawing', new Blob([JSON.stringify(drawing)], { type: 'application/json' }), 'drawing.json');
    return call(token, `${at(orderNumber)}/drawing?by=${encodeURIComponent(by || '')}`, { method: 'POST', body: form });
}

/** 카드 색·표시 — 발주관리 명세서 카드와 같은 뜻(초록=완료, 노랑=임시저장·연결 대기, 빨간 느낌표=견적요청). */
export function cardLook(card) {
    if (!card) return { tone: 'none', done: false, alert: false, text: '' };
    const done = card.state === 'done';
    const asked = !!card.quoteRequested;
    const tone = asked ? 'quote' : done ? 'done' : card.state === 'draft' || card.state === 'pending' ? 'draft' : 'none';
    let text = '';
    if (asked) text = card.quoteRequestedBy ? `${card.quoteRequestedBy}님이 견적을 요청했어요` : '견적을 요청했어요';
    else if (card.quoteWrittenAt) text = card.quoteWrittenBy ? `${card.quoteWrittenBy}님이 견적서를 썼어요` : '견적서가 있어요';
    return { tone, done, alert: asked, text };
}
