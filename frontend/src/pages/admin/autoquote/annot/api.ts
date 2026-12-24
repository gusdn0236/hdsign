/**
 * 자동견적 주석입력 — 백엔드 API 클라이언트(전부 admin JWT). 기밀(예측/근거 명세서·사진)은
 * 절대 번들하지 않고 런타임에 JWT 로 fetch 한다.
 *
 *  - predict   : POST /api/admin/autoquote/predict (slice-11) — 거래처+품목 → 예측 단가/근거
 *  - evidence  : GET  /api/admin/autoquote/evidence/{idx}?file= (slice-11) — 과거 명세서 grid + 사진
 *  - order     : GET  /api/admin/orders/{id} (slice-13 단건) — 지시서 이미지·거래처 컨텍스트
 *  - estimate  : GET/PUT /api/admin/orders/{id}/estimate (slice-12) — 명세서 저장/조회
 *  - easyform  : POST /api/admin/orders/{id}/estimate/easyform-uploaded (slice-12)
 */
export const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:8080';

function authHeaders(token?: string | null, json = false): Record<string, string> {
  const h: Record<string, string> = {};
  if (token) h.Authorization = `Bearer ${token}`;
  if (json) h['Content-Type'] = 'application/json';
  return h;
}

export interface PredictItem {
  text: string;
  material?: string;
  size?: string;
  qty?: string;
}

export interface Prediction {
  item: string;
  size: string;
  qty: string;
  price: number;
  ref_invoice_idx: number | string;
  ref_file: string;
  src: string; // '이력' | '전체'
  score: number;
  reason: string;
  date?: string; // 후보(과거 명세서)의 날짜 'YYYY.MM.DD'
  photo_available?: boolean; // 이 후보에 매칭된 작업지시서 사진이 있는지(백엔드 싼 존재확인). 사진필터용.
}

/** 가격 예측 — 단일/다중 품목. 미프로비저닝(503)이면 null. */
export async function predict(
  token: string | null | undefined,
  client: string,
  items: PredictItem[],
): Promise<Prediction[] | null> {
  const res = await fetch(`${BASE_URL}/api/admin/autoquote/predict`, {
    method: 'POST',
    headers: authHeaders(token, true),
    body: JSON.stringify({ client, items }),
  });
  if (res.status === 503) return null; // corpus 미프로비저닝
  if (!res.ok) throw new Error(`predict 실패 (${res.status})`);
  return res.json();
}

/**
 * 단가 찾아보기 — 한 품목의 품목코드 기준 과거 단가 후보들을 ①같은거래처 ②타거래처 ③관련 순으로.
 * predict 와 달리 한 품목에 대해 여러 후보(리스트)를 돌려준다. 미프로비저닝(503)이면 null.
 */
export async function lookupPrices(
  token: string | null | undefined,
  client: string,
  item: PredictItem,
  limit = 8,
  paintingOnly = false,
): Promise<Prediction[] | null> {
  const res = await fetch(`${BASE_URL}/api/admin/autoquote/predict/lookup`, {
    method: 'POST',
    headers: authHeaders(token, true),
    body: JSON.stringify({ client, item, limit, paintingOnly }),
  });
  if (res.status === 503) return null; // corpus 미프로비저닝
  if (!res.ok) throw new Error(`단가 찾아보기 실패 (${res.status})`);
  return res.json();
}

/**
 * 다중 품목코드 단가 찾아보기 — codes 각각을 lookupPrices 로 조회해 합치고,
 * ① 사이즈 근접도(score, 정확일치=1.0) ② 같은 거래처(이력>타거래처>관련) 순으로 정렬.
 * 같은 물건이 여러 코드 표기로 흩어진 경우(예: 갈바레이저타공 + 갈바레이저전후광) 함께 검색.
 * codes 가 비면 fallbackText(품목명 등)로 1회 조회. 전부 미프로비저닝(503)이면 null.
 */
export async function lookupPricesMerged(
  token: string | null | undefined,
  client: string,
  codes: string[],
  spec: string,
  qty: string,
  opts?: { fallbackText?: string; limit?: number; paintingOnly?: boolean },
): Promise<Prediction[] | null> {
  const limit = opts?.limit ?? 50;
  const paintingOnly = opts?.paintingOnly ?? false;
  const targets = codes.length
    ? codes.map((c) => ({ text: c, material: c }))
    : [{ text: opts?.fallbackText ?? '', material: '' }];
  const lists = await Promise.all(
    targets.map((t) =>
      lookupPrices(token, client, { text: t.text, material: t.material, size: spec, qty }, limit, paintingOnly),
    ),
  );
  if (lists.every((l) => l == null)) return null; // 코퍼스 미프로비저닝
  const sp = (s: string) => (s === '이력' ? 0 : s === '타거래처' ? 1 : 2);
  const seen = new Set<string>();
  return lists
    .filter((l): l is Prediction[] => l != null)
    .flat()
    .filter((p) => {
      const k = `${p.ref_file}|${p.ref_invoice_idx}|${p.price}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((a, b) => b.score - a.score || sp(a.src) - sp(b.src))
    .slice(0, limit);
}

export interface CodeSuggestion {
  code: string;
  count: number;
}

/**
 * 유사 품목코드 추천 — 입력 코드와 비슷한 코퍼스 코드들(같은 자재 다른 표기·오타)을 건수순으로.
 * 단가찾아보기 '비슷한 코드' 칩에 사용. 실패/없음이면 빈 배열.
 */
export async function similarCodes(
  token: string | null | undefined,
  code: string,
  limit = 8,
): Promise<CodeSuggestion[]> {
  if (!code.trim()) return [];
  const res = await fetch(
    `${BASE_URL}/api/admin/autoquote/predict/similar-codes?code=${encodeURIComponent(code)}&limit=${limit}`,
    { headers: authHeaders(token) },
  );
  if (!res.ok) return [];
  return res.json();
}

export interface EvidenceGridRow {
  item_code?: string;
  item?: string;
  spec?: string;
  qty?: string | number;
  unit_price?: string | number;
  [k: string]: unknown;
}
export interface Evidence {
  invoice_idx: number | string;
  /** 근거 명세서의 거래처명·발행일·합계(백엔드가 함께 내려줌). 단가찾아보기 제목에 사용. */
  client?: string;
  date?: string;
  total?: string;
  photo_available: boolean;
  photo_content_type?: string;
  photo_base64?: string;
  /** many-to-many: 한 명세서의 여러 지시서 사진(메인 + 보조). 첫 장 = photo_base64. */
  photos?: { content_type: string; base64: string }[];
  grid: EvidenceGridRow[];
}

/** 근거 명세서 grid + 대표 사진. file 은 easyform_*.json 화이트리스트. 없으면 null(404). */
export async function evidence(
  token: string | null | undefined,
  invoiceIdx: number | string,
  file: string,
): Promise<Evidence | null> {
  const res = await fetch(
    `${BASE_URL}/api/admin/autoquote/evidence/${encodeURIComponent(String(invoiceIdx))}?file=${encodeURIComponent(file)}`,
    { headers: authHeaders(token) },
  );
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`evidence 실패 (${res.status})`);
  return res.json();
}

/** 묶음 형제 한 건 — 같은 지시서를 공유하는 다른 명세서. evidence 에 grid·사진이 채워져 온다. */
export interface BundleSibling {
  file: string;
  idx: string;
  shared_photos: string[];
  agreement: number;
  evidence: Evidence | null;
}
/** 묶음 응답 — 기준 명세서 키 + 그 명세서의 지시서 사진 + 형제들. */
export interface Bundle {
  bundle_id: string;
  photos: string[];
  siblings: BundleSibling[];
}

/**
 * 묶음 조회 — 이 명세서와 같은 작업지시서를 공유하는 형제 명세서들(grid·사진 포함).
 * 묶음이 없거나(404) 데이터 미프로비저닝(503)이면 null — 호출부는 묶음 페이저를 숨긴다.
 */
export async function bundle(
  token: string | null | undefined,
  invoiceIdx: number | string,
  file: string,
): Promise<Bundle | null> {
  const res = await fetch(
    `${BASE_URL}/api/admin/autoquote/bundle/${encodeURIComponent(String(invoiceIdx))}?file=${encodeURIComponent(file)}`,
    { headers: authHeaders(token) },
  );
  if (res.status === 404 || res.status === 503) return null;
  if (!res.ok) throw new Error(`묶음 조회 실패 (${res.status})`);
  return res.json();
}

/** 글자읽기 일일 한도 현황. */
export interface VisionQuota {
  used: number;
  remaining: number;
  limit: number;
}

/** 글자읽기(OCR) 응답 — 박스 영역에서 읽은 간판 글자 + (있으면) 갱신된 일일 한도 현황. */
export interface ReadTextResult {
  text: string;
  quota?: VisionQuota;
}

/** daily_limit(일일 한도 소진) 에러 식별용 — 호출부가 전용 안내를 띄운다. */
export class DailyLimitError extends Error {
  quota?: VisionQuota;
  constructor(quota?: VisionQuota) {
    super('daily_limit');
    this.name = 'DailyLimitError';
    this.quota = quota;
  }
}

/** 글자읽기 일일 한도 현황 조회(버튼 옆 '오늘 남은 횟수' 표시·사전 차단용). 실패 시 null. */
export async function getVisionQuota(
  token: string | null | undefined,
): Promise<VisionQuota | null> {
  try {
    const res = await fetch(`${BASE_URL}/api/admin/autoquote/vision/quota`, {
      headers: authHeaders(token),
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const j = await res.json();
    return { used: +j.used, remaining: +j.remaining, limit: +j.limit };
  } catch {
    return null;
  }
}

/**
 * 글자읽기 — 사진에서 박스로 오려낸 영역(base64 또는 data URI)을 보내 간판 글자만 읽어온다.
 * 기존 /vision 엔드포인트를 hints.mode='read_text' 로 재사용(서버가 저렴한 Haiku 로 분기).
 * 실패 시 throw — 호출부가 상태코드로 안내 메시지를 띄운다.
 */
export async function readText(
  token: string | null | undefined,
  imageBase64: string,
  mediaType = 'image/jpeg',
): Promise<ReadTextResult> {
  const res = await fetch(`${BASE_URL}/api/admin/autoquote/vision`, {
    method: 'POST',
    headers: authHeaders(token, true),
    body: JSON.stringify({ imageBase64, mediaType, hints: { mode: 'read_text' } }),
  });
  if (!res.ok) {
    let code = '';
    let body: Record<string, unknown> | null = null;
    try {
      body = await res.json();
      code = String(body?.error || '');
    } catch {
      /* 본문 없음 */
    }
    if (res.status === 429 && code === 'daily_limit') {
      throw new DailyLimitError(
        body
          ? { used: +(body.used as number), remaining: 0, limit: +(body.limit as number) }
          : undefined,
      );
    }
    throw new Error(`글자읽기 실패 (${res.status}${code ? ' ' + code : ''})`);
  }
  const j = await res.json();
  const quota = j?.quota
    ? { used: +j.quota.used, remaining: +j.quota.remaining, limit: +j.quota.limit }
    : undefined;
  return { text: typeof j?.text === 'string' ? j.text : '', quota };
}

export interface OrderContext {
  id: number;
  orderNumber: string;
  clientCompanyName: string | null;
  title: string | null;
  worksheetPdfUrl: string | null;
  worksheetThumbnailUrl: string | null;
  // 지시서 오브젝트별 가로세로(mm) 지오메트리 JSON 의 R2 URL(있으면 '치수' 오버레이 가능).
  worksheetObjectsUrl?: string | null;
  hasEstimate?: boolean;
  easyformUploadedAt?: string | null;
  estimateReviewRequested?: boolean | null; // [확인요청] 켜짐(카드 빨간 느낌표)
  dueDate?: string | null; // 마감일 'YYYY-MM-DD' — [이지폼에서 찾기] 범위 기준
}

/** 주문 단건 — 지시서 이미지/거래처 컨텍스트. */
export async function getOrder(token: string | null | undefined, id: number | string): Promise<OrderContext | null> {
  const res = await fetch(`${BASE_URL}/api/admin/orders/${encodeURIComponent(String(id))}`, {
    headers: authHeaders(token),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`주문 조회 실패 (${res.status})`);
  return res.json();
}

export interface EstimateDoc {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  estimate: any;
  savedAt: string | null;
  easyformUploadedAt: string | null;
  hasEstimate: boolean;
}

/** 저장된 명세서 조회 — 없으면 null(404). */
export async function getEstimate(token: string | null | undefined, orderId: number | string): Promise<EstimateDoc | null> {
  const res = await fetch(`${BASE_URL}/api/admin/orders/${encodeURIComponent(String(orderId))}/estimate`, {
    headers: authHeaders(token),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`명세서 조회 실패 (${res.status})`);
  return res.json();
}

// 명세서 작성자 표시이름 — 명세서 작성 잠금과 같은 PC별 이름(각 PC localStorage). 저장/이지폼
// 요청에 실어 보내, 카드 배지에 "ㅇㅇㅇ님: 임시저장 / 명세서 완료" 로 마지막 작성자를 노출한다.
function editorNameQuery(): string {
  try {
    const n = (localStorage.getItem('hdsign_statement_editor_name') || '').trim();
    return n ? `?editorName=${encodeURIComponent(n)}` : '';
  } catch {
    return '';
  }
}

/** 명세서 저장(upsert). doc = {grid:[...], ...}. */
export async function putEstimate(
  token: string | null | undefined,
  orderId: number | string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  doc: any,
  review = false, // [확인요청] — 임시저장&확인필요(카드 빨간 느낌표)
): Promise<EstimateDoc> {
  const q = editorNameQuery();
  const res = await fetch(
    `${BASE_URL}/api/admin/orders/${encodeURIComponent(String(orderId))}/estimate${q}${review ? `${q ? '&' : '?'}review=true` : ''}`,
    {
      method: 'PUT',
      headers: authHeaders(token, true),
      body: JSON.stringify(doc),
    },
  );
  if (!res.ok) throw new Error(`명세서 저장 실패 (${res.status})`);
  return res.json();
}

/** 자동 임시저장(사용자 2026-12-15) — 명세서 화면을 저장 안 하고 떠날 때(닫기·다른 화면·탭 닫기·워처 알림으로 이동).
 *  탭이 닫혀도 끝까지 가도록 keepalive(본문 60KB 이하일 때만 — 브라우저 제한). 결과는 기다리지 않음. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function putEstimateOnLeave(token: string | null | undefined, orderId: number | string, doc: any): void {
  const body = JSON.stringify(doc);
  try {
    void fetch(`${BASE_URL}/api/admin/orders/${encodeURIComponent(String(orderId))}/estimate${editorNameQuery()}`, {
      method: 'PUT',
      headers: authHeaders(token, true),
      body,
      keepalive: body.length < 60000,
    }).catch(() => {});
  } catch {
    /* 무시 */
  }
}

/** [확인요청] 붙였다 떼기 — 명세서 내용은 그대로. 명세서가 없으면 404(먼저 임시저장). */
export async function setEstimateReview(token: string | null | undefined, orderId: number | string, on: boolean): Promise<void> {
  const res = await fetch(
    `${BASE_URL}/api/admin/orders/${encodeURIComponent(String(orderId))}/estimate/review?on=${on ? 'true' : 'false'}`,
    { method: 'PUT', headers: authHeaders(token) },
  );
  if (!res.ok) throw new Error(`확인요청 ${on ? '붙이기' : '떼기'} 실패 (${res.status})`);
}

export interface EasyformSyncResult {
  primaryOrderId: number;
  primaryOrderNumber: string;
  linked: { id: number; orderNumber: string }[];
  notFound: string[];
  changed: boolean;
  released?: { id: number; orderNumber: string }[]; // 연동이 풀린 지시서
  kept?: { id: number; orderNumber: string }[]; // 다른 날짜 명세서(또는 임시저장)라 그대로 둔 지시서
}

/** 이 이지폼 명세서에 전에 연동돼 있었는데 지금 비고엔 없는 지시서. inRemark = 그때 비고에 번호가 있었음(= 직원이 지움). */
export async function getEasyformPrevious(
  token: string | null | undefined,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: { nos: string[]; efDate: string; efTotal: string; efBiz: string; efClient: string; grid?: any[] },
): Promise<{ o: EasyformCandidateOrder; inRemark: boolean }[]> {
  const res = await fetch(`${BASE_URL}/api/admin/orders/estimate/easyform-previous`, {
    method: 'POST',
    headers: authHeaders(token, true),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`전에 연동된 지시서를 못 불러왔어요 (${res.status})`);
  const j = await res.json();
  const inRemark = new Set<number>(j?.inRemark || []);
  return (Array.isArray(j?.items) ? j.items : []).map((o: EasyformCandidateOrder) => ({ o, inRemark: inRemark.has(o.id) }));
}

/** 지시서 연동만 풀기 — 그 지시서는 홈페이지에서 '명세서 전'으로. */
export async function unlinkEasyform(
  token: string | null | undefined,
  unlink: string[],
  efDate: string,
): Promise<Pick<EasyformSyncResult, 'released' | 'kept'>> {
  const res = await fetch(`${BASE_URL}/api/admin/orders/estimate/easyform-unlink`, {
    method: 'POST',
    headers: authHeaders(token, true),
    body: JSON.stringify({ unlink, efDate }),
  });
  if (!res.ok) throw new Error(`지시서 연동을 못 풀었어요 (${res.status})`);
  return res.json();
}

/**
 * 이지폼 명세서(=최종본) → 홈페이지 명세서 맞추기. 주문번호가 여럿이면 첫 번째 주문이 합친 명세서를
 * 갖고 나머지는 그걸 공유한다. 홈페이지 DB 만 쓴다(이지폼은 안 건드림). 주문을 하나도 못 찾으면 throw.
 */
export async function syncEstimateFromEasyform(
  token: string | null | undefined,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: {
    orderNumbers: string[];
    grid: any[];
    total?: number;
    source: 'pull' | 'fill' | 'batch' | 'auto' | 'push'; // auto = 이지폼 [저장] 감지 자동반영 · push = 홈페이지 수정을 이지폼에 반영
    efDate?: string; // 이지폼 명세서 발행일 — 같은 명세서 알아보기(지문)
    efTotal?: string; // 이지폼 명세서 합계
    efClient?: string; // 이지폼에 등록된 거래처명(홈페이지 거래처명과 다를 수 있음)
    efBiz?: 'corp' | 'personal' | string; // 어느 이지폼(주식회사/개인)
    exact?: boolean; // 고른 지시서 그대로만(예전 묶음 안 이어받음) — 마지막에 저장한 쪽이 최종
    unlink?: string[]; // exact 일 때 연동을 풀 지시서
    keepLinked?: boolean; // false = '따로 저장' — 기존 합친 명세서 묶음을 푼다(기본: 같은 명세서면 묶음 유지)
  },
): Promise<EasyformSyncResult> {
  const res = await fetch(`${BASE_URL}/api/admin/orders/estimate/easyform-sync${editorNameQuery()}`, {
    method: 'POST',
    headers: authHeaders(token, true),
    body: JSON.stringify(body),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) {
    const nf = Array.isArray(j?.notFound) && j.notFound.length ? ` (${j.notFound.join(', ')})` : '';
    throw new Error((j?.message || `명세서 동기화 실패 (${res.status})`) + nf);
  }
  return j as EasyformSyncResult;
}

/** 이지폼에서 이 명세서를 찾은 순간 — 지금 이지폼의 발행일·합계·거래처명·사업자만 저장(본문은 그대로). 실패해도 무시. */
export async function locateEasyform(
  token: string | null | undefined,
  orderId: number | string,
  body: { efDate: string; efTotal: string; efClient?: string; efBiz?: string },
): Promise<{ efKey: string | null; efClient: string; efBiz: string } | null> {
  try {
    const res = await fetch(
      `${BASE_URL}/api/admin/orders/${encodeURIComponent(String(orderId))}/estimate/easyform-locate`,
      { method: 'POST', headers: authHeaders(token, true), body: JSON.stringify(body) },
    );
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

/** 거래처별 이지폼 익히기 — 여러 주문에 이지폼 위치(발행일·합계·이지폼 거래처·주식회사/개인)를 한꺼번에 저장. */
export async function locateEasyformBulk(
  token: string | null | undefined,
  items: { orderId: number; efDate: string; efTotal: string; efClient?: string; efBiz?: string }[],
): Promise<number> {
  if (!items.length) return 0;
  const res = await fetch(`${BASE_URL}/api/admin/orders/estimate/easyform-locate-bulk`, {
    method: 'POST',
    headers: authHeaders(token, true),
    body: JSON.stringify(items),
  });
  if (!res.ok) throw new Error(`이지폼 거래처 기억 저장 실패 (${res.status})`);
  const j = await res.json().catch(() => ({}));
  return Number(j?.updated) || 0;
}

/** 이 주문 거래처가 주로 끊는 이지폼(같은 거래처 다른 주문 기록 집계). 기록 없으면 biz 없음. 실패하면 null. */
export async function getEasyformPref(
  token: string | null | undefined,
  orderId: number | string,
): Promise<{ corp: number; personal: number; biz?: 'corp' | 'personal'; client?: string } | null> {
  try {
    const res = await fetch(`${BASE_URL}/api/admin/orders/${encodeURIComponent(String(orderId))}/estimate/easyform-pref`, {
      headers: authHeaders(token),
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

export interface EasyformMatchGroup {
  primaryOrderId: number;
  orders: { id: number; orderNumber: string }[];
}

/** 같은 이지폼 명세서(이 주문의 거래처 · 발행일 · 합계)가 이미 다른 주문에 저장돼 있나. 실패하면 빈 목록. */
export async function findEasyformMatch(
  token: string | null | undefined,
  orderId: number | string,
  date: string,
  total: string,
  includeOwn = false, // true = 이 주문이 이미 든 묶음도(같이 쓰는 다른 지시서 보여주기)
  // 이지폼 명세서 비고에 적힌 주문번호 — 줄을 더 써서 합계가 바뀌어도 그 주문의 묶음을 찾는다
  nos: string[] = [],
): Promise<EasyformMatchGroup[]> {
  try {
    const q =
      `orderId=${encodeURIComponent(String(orderId))}&date=${encodeURIComponent(date)}&total=${encodeURIComponent(total)}` +
      `${includeOwn ? '&includeOwn=true' : ''}${nos.length ? `&nos=${encodeURIComponent(nos.join(','))}` : ''}`;
    const res = await fetch(`${BASE_URL}/api/admin/orders/estimate/easyform-match?${q}`, { headers: authHeaders(token) });
    if (!res.ok) return [];
    const j = await res.json();
    return Array.isArray(j?.groups) ? j.groups : [];
  } catch {
    return [];
  }
}

/** 명세서 참고사진 1장 업로드(R2) → 공개 URL. 저장 직전에 아직 안 올라간(data:) 사진만 올린다. */
export async function uploadEstimateRefPhoto(
  token: string | null | undefined,
  orderId: number | string,
  blob: Blob,
): Promise<string> {
  const fd = new FormData();
  const ext = blob.type.includes('png') ? 'png' : 'jpg';
  fd.append('file', blob, `ref.${ext}`);
  const res = await fetch(`${BASE_URL}/api/admin/orders/${encodeURIComponent(String(orderId))}/estimate/ref-photo`, {
    method: 'POST',
    headers: authHeaders(token),
    body: fd,
  });
  if (!res.ok) throw new Error(`참고사진 업로드 실패 (${res.status})`);
  const j = await res.json();
  return String(j.url);
}

/** 명세서 임시저장 삭제 —행을 전부 비운 채 저장 시 '임시저장' 라벨 제거용. 없으면(404) 무시. */
export async function deleteEstimate(
  token: string | null | undefined,
  orderId: number | string,
): Promise<void> {
  const res = await fetch(`${BASE_URL}/api/admin/orders/${encodeURIComponent(String(orderId))}/estimate`, {
    method: 'DELETE',
    headers: authHeaders(token),
  });
  if (!res.ok && res.status !== 404) throw new Error(`명세서 삭제 실패 (${res.status})`);
}

export async function markEasyformUploaded(
  token: string | null | undefined,
  orderId: number | string,
): Promise<EstimateDoc> {
  const res = await fetch(
    `${BASE_URL}/api/admin/orders/${encodeURIComponent(String(orderId))}/estimate/easyform-uploaded${editorNameQuery()}`,
    { method: 'POST', headers: authHeaders(token) },
  );
  if (!res.ok) throw new Error(`이지폼 표시 실패 (${res.status})`);
  return res.json();
}

// ---- 매출분석 대시보드 (GET /api/admin/analytics/sales) -------------------
// 홈페이지에서 이지폼 입력까지 끝낸 명세서만 집계(서버가 30분마다 자동 재집계).
export interface SalesSummary {
  totalRevenue: number;
  invoices: number;
  avgInvoice: number;
  clientCount: number;
  firstDate: string | null; // 2026-11-03
  lastDate: string | null;
}
export interface SalesThisMonth {
  ym: string; // 2026-11
  throughDay: number;
  revenue: number;
  invoices: number;
  prevSamePeriod: number; // 지난달 1일~같은 날
  prevMonthFull: number;
  vsPrevPct: number | null;
  todayRevenue: number;
  todayInvoices: number;
  weekRevenue: number; // 이번 주 월요일~오늘
}
/** key = 날짜(일별) · 주 시작 월요일(주별) · 2026-11(월별) */
export interface SalesPoint {
  key: string;
  revenue: number;
  invoices: number;
}
export interface NameRevenue {
  name: string;
  revenue: number;
  count: number;
}
export interface ItemStat {
  name: string;
  revenue: number;
  qty: number;
  count: number;
}
export interface ClientMonth {
  ym: string;
  revenue: number;
  count: number;
}
export interface ClientItem {
  name: string;
  revenue: number;
  count: number;
}
export interface ClientDetail {
  name: string;
  totalRevenue: number;
  invoices: number;
  firstDate: string;
  lastDate: string;
  monthly: ClientMonth[];
  topItems: ClientItem[];
}
export interface RecentInvoice {
  orderId: number;
  orderNumber: string;
  date: string;
  client: string;
  revenue: number;
}
export interface SalesAnalytics {
  updatedAt: string; // 2026-11-24T14:30:00 (서버 KST)
  refreshMinutes: number;
  summary: SalesSummary;
  thisMonth: SalesThisMonth;
  daily: SalesPoint[]; // 최근 60일(0원 날 포함)
  weekly: SalesPoint[];
  monthly: SalesPoint[];
  topClients: NameRevenue[];
  topClientsMonth: NameRevenue[];
  topItems: ItemStat[];
  materials: NameRevenue[];
  clientDetails: Record<string, ClientDetail>;
  recent: RecentInvoice[];
}

/** 매출분석 집계 — 홈페이지 완료 명세서 기반(30분마다 서버 자동 갱신). */
export async function salesAnalytics(token: string | null | undefined): Promise<SalesAnalytics | null> {
  const res = await fetch(`${BASE_URL}/api/admin/analytics/sales`, { headers: authHeaders(token) });
  if (res.status === 503) return null;
  if (!res.ok) throw new Error(`매출분석 실패 (${res.status})`);
  return res.json();
}

/** 매출분석 지금 바로 재집계. */
export async function refreshSalesAnalytics(token: string | null | undefined): Promise<SalesAnalytics | null> {
  const res = await fetch(`${BASE_URL}/api/admin/analytics/sales/refresh`, {
    method: 'POST',
    headers: authHeaders(token),
  });
  if (res.status === 503) return null;
  if (!res.ok) throw new Error(`매출분석 새로고침 실패 (${res.status})`);
  return res.json();
}

/** 이미 홈페이지에 가져온 이지폼 명세서 지문들(발행일·합계·거래처명) — 일괄 가져오기에서 후보 제외용. 실패하면 빈 목록. */
export async function getEasyformUsedKeys(
  token: string | null | undefined,
): Promise<{ orderId: number; date: string; total: string; client: string }[]> {
  try {
    const res = await fetch(`${BASE_URL}/api/admin/orders/estimate/easyform-keys`, { headers: authHeaders(token) });
    if (!res.ok) return [];
    const j = await res.json();
    return Array.isArray(j?.keys) ? j.keys : [];
  } catch {
    return [];
  }
}

/** 이지폼 저장 자동반영 — 명세서 발행일(=보통 납기) 근처 지시서 후보(작업중+작업완료). 거래처 짝짓기는 프론트. */
export async function getEasyformCandidates(
  token: string | null | undefined,
  date: string,
  days = 7,
  sameAs?: number, // 이 주문과 같은 거래처 지시서만(합친 명세서에 다른 지시서 더하기)
): Promise<EasyformCandidateOrder[]> {
  const res = await fetch(
    `${BASE_URL}/api/admin/orders/estimate/easyform-candidates?date=${encodeURIComponent(date)}&days=${days}` +
      (sameAs ? `&sameAs=${sameAs}` : ''),
    { headers: authHeaders(token) },
  );
  if (!res.ok) throw new Error(`지시서 후보를 못 불러왔어요 (${res.status})`);
  const j = await res.json();
  return Array.isArray(j?.items) ? j.items : [];
}

export interface EasyformCandidateOrder {
  id: number;
  orderNumber?: string | null;
  clientCompanyName?: string | null;
  title?: string | null;
  dueDate?: string | null;
  createdAt?: string | null;
  worksheetPdfUrl?: string | null;
  worksheetThumbnailUrl?: string | null;
  hasEstimate?: boolean;
  deletedAt?: string | null;
}

/** 이지폼 저장 반영 [＋ 다른 지시서 추가] — 거래처명/주문번호/제목으로 찾기(거래처·날짜 무관, 최신 60건). */
export async function searchEasyformOrders(token: string | null | undefined, q: string): Promise<EasyformCandidateOrder[]> {
  const res = await fetch(`${BASE_URL}/api/admin/orders/estimate/easyform-search?q=${encodeURIComponent(q)}`, {
    headers: authHeaders(token),
  });
  if (!res.ok) throw new Error(`지시서를 못 찾았어요 (${res.status})`);
  const j = await res.json();
  return Array.isArray(j?.items) ? j.items : [];
}

/** 주문번호들 → 지시서 카드(3년 보관분 전체). 명세서 탭 똑똑한 검색과 같은 API(주문번호만). */
export async function findOrdersByNumbers(
  token: string | null | undefined,
  nos: string[],
): Promise<EasyformCandidateOrder[]> {
  if (!nos.length) return [];
  const qs = new URLSearchParams();
  nos.forEach((n) => qs.append('order', n));
  const res = await fetch(`${BASE_URL}/api/admin/orders/statement-search?${qs}`, { headers: authHeaders(token) });
  if (!res.ok) throw new Error(`주문을 못 찾았어요 (${res.status})`);
  const j = await res.json();
  return Array.isArray(j?.items) ? j.items : [];
}

// ── 이지폼 저장 → '지시서만 연결'(반영 대기) — 사용자 2026-12-14 ──────────────────────
// 이지폼에서 [저장] → [아니오] → 지시서만 골라 연결해 두고, 나중에 명세서 탭 [반영 대기 한꺼번에 반영]으로 반영.
export interface EasyformPendingLink {
  id: number;
  efBiz: 'corp' | 'personal' | string;
  efBizName?: string | null;
  efDate: string; // 'YYYY.MM.DD'
  efTotal: string; // 숫자
  efClient?: string | null;
  efBizNo?: string | null;
  firstItem?: string | null;
  orderNumbers: string[]; // 맨 앞 = 대표
  editorName?: string | null;
  createdAt?: string | null;
}

export async function getEasyformPending(token: string | null | undefined): Promise<EasyformPendingLink[]> {
  const res = await fetch(`${BASE_URL}/api/admin/orders/estimate/easyform-pending`, { headers: authHeaders(token) });
  if (!res.ok) throw new Error(`반영 대기 목록을 못 불러왔어요 (${res.status})`);
  const j = await res.json();
  return Array.isArray(j?.items) ? j.items : [];
}

export async function createEasyformPending(
  token: string | null | undefined,
  body: Omit<EasyformPendingLink, 'id' | 'editorName' | 'createdAt'>,
): Promise<EasyformPendingLink> {
  const res = await fetch(`${BASE_URL}/api/admin/orders/estimate/easyform-pending${editorNameQuery()}`, {
    method: 'POST',
    headers: authHeaders(token, true),
    body: JSON.stringify(body),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j?.message || `연결을 저장하지 못했어요 (${res.status})`);
  return j;
}

export async function deleteEasyformPending(token: string | null | undefined, id: number): Promise<void> {
  const res = await fetch(`${BASE_URL}/api/admin/orders/estimate/easyform-pending/${id}`, {
    method: 'DELETE',
    headers: authHeaders(token),
  });
  if (!res.ok) throw new Error(`반영 대기에서 빼지 못했어요 (${res.status})`);
}
