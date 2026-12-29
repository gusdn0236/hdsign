import { BASE_URL } from './autoquote/annot/api';

// 명세서 '작성 중' 표시 — 관리자 계정을 여러 PC 가 같이 써서 PC 단위로 구분한다.
// OrderAdmin.jsx 의 잠금과 같은 저장 키·같은 규칙이어야 한다(서버 TTL 90초, 25초마다 갱신).
const NAME_KEY = 'hdsign_statement_editor_name';
const DEVICE_KEY = 'hdsign_statement_device_id';
const TTL_MS = 90 * 1000;
let temp = '';

function deviceId(): string {
  const make = () => crypto.randomUUID?.() || `dev-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    const id = localStorage.getItem(DEVICE_KEY) || make();
    localStorage.setItem(DEVICE_KEY, id);
    return id;
  } catch {
    return (temp ||= make());
  }
}

/** 다른 PC 가 지금 작성 중이면 그 이름, 아니면 null. */
export function lockHolder(order: unknown): string | null {
  const o = order as { statementEditingBy?: string; statementEditingName?: string; statementEditingAt?: string } | null;
  if (!o?.statementEditingAt || !o.statementEditingBy || o.statementEditingBy === deviceId()) return null;
  const t = new Date(o.statementEditingAt).getTime();
  return Number.isFinite(t) && Date.now() - t <= TTL_MS ? o.statementEditingName || '다른 PC' : null;
}

/** 작성 중 표시를 켜고 유지한다. 돌려준 함수를 부르면 끈다. */
export function holdStatementLock(token: string | null | undefined, orderId: number): () => void {
  const url = `${BASE_URL}/api/admin/orders/${orderId}/statement-lock`;
  const beat = () => {
    let editorName = '';
    try {
      editorName = localStorage.getItem(NAME_KEY) || '';
    } catch {
      /* 저장소를 못 쓰면 이름 없이 */
    }
    fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ editorId: deviceId(), editorName }),
    }).catch(() => {}); // 잠깐 끊긴 건 다음 번에 복구
  };
  beat();
  const timer = window.setInterval(beat, 25000);
  return () => {
    window.clearInterval(timer);
    fetch(`${url}?editorId=${encodeURIComponent(deviceId())}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
      keepalive: true,
    }).catch(() => {});
  };
}
