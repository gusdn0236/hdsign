/** 주문 카드(명세서 탭 카드)와 그걸 재사용하는 곳(이지폼 지시서 고르기)이 같이 쓰는 글자 만들기 — OrderAdmin.jsx 에서 옮김(2026-12-15). */

export const DELIVERY_SHORT_LABELS = {
  CARGO: "화물/택배",
  QUICK: "퀵",
  DIRECT: "우리가 납",
  PICKUP: "찾으러오심",
  LOCAL_CARGO: "지방화물",
  TBD: "추후결정",
};

export const WEEKDAY_KO = ["일", "월", "화", "수", "목", "금", "토"];

export function formatDateWithDay(value) {
  if (!value) return "-";
  const dateStr = String(value).split("T")[0];
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d) return dateStr;
  const dt = new Date(y, m - 1, d);
  if (Number.isNaN(dt.getTime())) return dateStr;
  return `${dateStr} (${WEEKDAY_KO[dt.getDay()]})`;
}

export function formatDueDate(dueDate, deliveryMethod) {
  if (!dueDate) return "-";
  // 표 컬럼이 좁아 연도는 생략 — 접수일/삭제일과 달리 납기는 보통 2~3주 이내라 월-일로 충분.
  const dateStr = String(dueDate).split("T")[0];
  const [y, m, d] = dateStr.split("-").map(Number);
  let base = dateStr;
  if (y && m && d) {
    const dt = new Date(y, m - 1, d);
    const pad = (n) => String(n).padStart(2, "0");
    const md = `${pad(m)}-${pad(d)}`;
    base = Number.isNaN(dt.getTime()) ? md : `${md} (${WEEKDAY_KO[dt.getDay()]})`;
  }
  const delivery = DELIVERY_SHORT_LABELS[deliveryMethod];
  return delivery ? `${base} ${delivery}` : base;
}

/** 카드 납기 — { date: "12/30 수", delivery: "우리가 납" }. 배송방법은 따로 연하게 보여 준다. */
export function dueParts(dueDate, deliveryMethod) {
  const [y, m, d] = String(dueDate || "").split("T")[0].split("-").map(Number);
  const dt = y && m && d ? new Date(y, m - 1, d) : null;
  return {
    date: dt && !Number.isNaN(dt.getTime()) ? `${m}/${d} ${WEEKDAY_KO[dt.getDay()]}` : "납기 미정",
    delivery: DELIVERY_SHORT_LABELS[deliveryMethod] || "",
  };
}

/** 오늘·내일만 — 'n일 지남'은 안 보여 준다(사용자 2026-12-30). 지난 건은 [지연]·[완료 검토]에서 본다. */
export function getSoonBadge(dateStr) {
  const badge = getDueBadge(dateStr);
  return badge?.kind === "overdue" ? null : badge;
}

/** 주문-261230-07 → 261230-07 */
export const shortOrderNo = (no) => String(no || "").replace(/^(주문|견적)-/, "");

// 바이트 → 사람이 읽는 용량. 발주관리/카드에 작게 표시해 비정상 대용량 업로드(예: 압축 안 된
// 사진으로 수백 MB → 백엔드 OOM)를 한눈에 식별하고 업로드 실패 원인을 빨리 찾기 위함.
export function formatFileSize(bytes) {
  if (bytes == null || bytes < 0) return "";
  if (bytes < 1024) return `${bytes}B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)}KB`;
  const mb = kb / 1024;
  return mb < 10 ? `${mb.toFixed(1)}MB` : `${Math.round(mb)}MB`;
}
// 이 크기 이상이면 '비정상 대용량'으로 경고색 표시 — 보통 지시서는 수 MB 이하다.
export const WORKSHEET_SIZE_WARN_BYTES = 20 * 1024 * 1024;

// 납기 상태 배지 — 오늘/내일/지남 만. 일반 미래 일자는 null(텍스트만 노출).
// dateStr 은 'YYYY-MM-DD' 또는 ISO. 행/카드/그룹헤더 모두 같은 함수로 결정.
export function getDueBadge(dateStr) {
  if (!dateStr) return null;
  const ymd = String(dateStr).split("T")[0];
  const [y, m, d] = ymd.split("-").map(Number);
  if (!y || !m || !d) return null;
  const dt = new Date(y, m - 1, d);
  if (Number.isNaN(dt.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diffDays = Math.round((dt.getTime() - today.getTime()) / 86400000);
  if (diffDays < 0) return { kind: "overdue", text: `${-diffDays}일 지남` };
  if (diffDays === 0) return { kind: "today", text: "오늘" };
  if (diffDays === 1) return { kind: "tomorrow", text: "내일" };
  return null;
}

// 카드 상태 알약 옆 시각 — 오늘이면 "14:20", 아니면 "11/21".
export function formatCardTime(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  if (d.toDateString() === now.toDateString()) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `${d.getMonth() + 1}/${d.getDate()}`;
}


/** 명세서 상태 — editing(다른 PC 작성 중) / done(이지폼 완료) / pending(연결 대기중) / draft(임시저장) / none */
export function stmtStateOf(order, { editingHolder = null, efPending = false } = {}) {
  if (editingHolder) return "editing";
  if (order.easyformUploadedAt) return "done";
  if (efPending) return "pending";
  if (order.hasEstimate) return "draft";
  return "none";
}
