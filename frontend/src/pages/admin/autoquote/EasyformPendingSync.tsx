/**
 * 반영 대기 한꺼번에 반영 — 명세서 탭 버튼 + 창(사용자 2026-12-14).
 *
 * 급할 땐 이지폼에서 [저장] → 질문창 [아니오] → 지시서만 골라 '연결'만 해 둔다(EasyformAutoSyncModal quick).
 * 퇴근 전에 이지폼이 켜진 사무실 PC 에서 이 버튼 → 워처가
 *   ① 이지폼 목록(그 기간)을 뽑아 연결해 둔 명세서(사업자·발행일·합계)를 찾고
 *   ② 지시서 여러 개짜리(합친 명세서)는 먼저 읽어서 사람이 줄을 나누고
 *   ③ 하나씩 열어 읽기 → 비고에 주문번호 적고 저장 → 홈페이지 명세서에 반영 → 대기에서 뺀다.
 */
import { type ComponentType, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import WorksheetThumbnailJs from '../../../components/common/WorksheetThumbnail.jsx';
import { FailCopyButton } from '../../../components/common/FailCopy';
import { FAIL_COPY_GUIDE } from '../../../utils/failReport';
import {
  deleteEasyformPending,
  findOrdersByNumbers,
  getEasyformPending,
  syncEstimateFromEasyform,
  type EasyformCandidateOrder,
  type EasyformPendingLink,
} from './annot/api';
import {
  cancelEfBulk,
  orderNoCore,
  pollEfBulk,
  probeEasyformAgent,
  startEfBulk,
  type EasyformPulledRow,
  type EfBulkStatus,
  type EfListRow,
  type EfStampItem,
} from './data/easyformClient';
import { efRowsToGrid } from './data/efMatch';
import EfAssignRows, { assignPlaces, countOwn, initialOwn } from './EfAssignRows';
import './EasyformPendingSync.css';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const WorksheetThumbnail = WorksheetThumbnailJs as unknown as ComponentType<any>;

const digits = (s: unknown) => String(s ?? '').replace(/[^0-9-]/g, '');
const won = (s: string) => `${Number(digits(s) || 0).toLocaleString('ko-KR')}원`;
const bizLabel = (b: string) => (b === 'corp' ? '주식회사' : b === 'personal' ? '개인' : b);
function fmtDay(s: string): string {
  const m = String(s || '').match(/(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})/);
  return m ? `${+m[2]}월 ${+m[3]}일` : s;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type ItemState =
  | { kind: 'wait' }
  | { kind: 'work'; text: string }
  | { kind: 'ok'; text: string; warn?: string }
  | { kind: 'fail'; text: string };

interface Assigning {
  p: EasyformPendingLink;
  orders: EasyformCandidateOrder[];
  rows: EasyformPulledRow[];
  own: Record<number, number>;
  step: number;
}

type Phase = 'list' | 'run' | 'assign' | 'done';

/** 비고 반영이 안 됐을 때 홈페이지에선 고른 구간대로 보이게 — 옛 자리 번호는 빼고 고른 줄에 번호. */
function placeLocally(rows: EasyformPulledRow[], nos: string[], places?: { row: number; no: string }[]): EasyformPulledRow[] {
  const ps = places?.length ? places : [];
  if (!ps.length) {
    if (rows.some((r) => nos.every((n) => (r.remark || '').includes(n)))) return rows;
    const at = rows.findIndex((r) => [r.item_code, r.item, r.spec].some((v) => (v || '').trim()));
    return at < 0 ? rows : rows.map((r, i) => (i === at ? { ...r, remark: `${(r.remark || '').trim()} ${nos.join(', ')}`.trim() } : r));
  }
  const all = ps.map((p) => p.no);
  return rows.map((r, i) => {
    const keep = (r.remark || '')
      .split(/([\s,]+)/)
      .filter((t) => !all.includes(t))
      .join('')
      .replace(/^[\s,]+|[\s,]+$/g, '');
    const mine = ps.filter((p) => p.row === i).map((p) => p.no);
    return { ...r, remark: [keep, ...mine].filter(Boolean).join(' ') };
  });
}

export default function EasyformPendingSync({ token, onSaved }: { token: string | null | undefined; onSaved?: (id: number) => void }) {
  const [items, setItems] = useState<EasyformPendingLink[]>([]);
  const [open, setOpen] = useState(false);

  const reload = useCallback(async () => {
    try {
      setItems(await getEasyformPending(token));
    } catch {
      /* 다음에 다시 */
    }
  }, [token]);

  useEffect(() => {
    void reload();
    const t = setInterval(reload, 60000);
    const on = () => void reload();
    window.addEventListener('hd:efpending-changed', on);
    return () => {
      clearInterval(t);
      window.removeEventListener('hd:efpending-changed', on);
    };
  }, [reload]);

  if (!items.length && !open) return null;
  return (
    <>
      <button
        type="button"
        className="efp-btn"
        title="이지폼에서 [아니오]로 지시서만 연결해 둔 명세서를 한꺼번에 홈페이지에 반영해요"
        onClick={async () => {
          const p = await probeEasyformAgent();
          if (!p?.easyform) {
            alert("이 PC에서 'HD사인 지시서(사무실)' 프로그램이 꺼져 있어요. 이지폼이 켜진 사무실 PC에서 눌러주세요.");
            return;
          }
          setOpen(true);
        }}
      >
        🧾 반영 대기 <b>{items.length}</b>
      </button>
      {open && (
        <PendingModal
          token={token}
          items={items}
          onSaved={onSaved}
          onChanged={reload}
          onClose={() => {
            setOpen(false);
            void reload();
          }}
        />
      )}
    </>
  );
}

function PendingModal({
  token,
  items,
  onSaved,
  onChanged,
  onClose,
}: {
  token: string | null | undefined;
  items: EasyformPendingLink[];
  onSaved?: (id: number) => void;
  onChanged: () => void;
  onClose: () => void;
}) {
  const [orders, setOrders] = useState<Map<string, EasyformCandidateOrder>>(new Map());
  const [phase, setPhase] = useState<Phase>('list');
  const [list, setList] = useState<EasyformPendingLink[]>(items);
  const [state, setState] = useState<Record<number, ItemState>>({});
  const [progress, setProgress] = useState('');
  const [fatal, setFatal] = useState('');
  const [assigning, setAssigning] = useState<Assigning | null>(null);
  const assignDoneRef = useRef<((places: { row: number; no: string }[] | null) => void) | null>(null);
  const jobRef = useRef<number | null>(null);
  const stopRef = useRef(false);

  // 지시서 카드(썸네일) — 대기 건들의 주문번호 전부
  useEffect(() => {
    const nos = Array.from(new Set(items.flatMap((p) => p.orderNumbers)));
    findOrdersByNumbers(token, nos)
      .then((os) => setOrders(new Map(os.map((o) => [orderNoCore(o.orderNumber), o]))))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 창이 떠 있는 동안 뒤 화면 스크롤 잠금
  useEffect(() => {
    const b = document.body;
    const old = b.style.overflow;
    b.style.overflow = 'hidden';
    return () => {
      b.style.overflow = old;
    };
  }, []);

  const set = (id: number, s: ItemState) => setState((x) => ({ ...x, [id]: s }));

  const remove = async (p: EasyformPendingLink) => {
    if (!confirm(`${fmtDay(p.efDate)} ${p.efClient || ''} ${won(p.efTotal)} 명세서를 반영 대기에서 뺄까요?\n(이지폼·홈페이지는 그대로예요)`)) return;
    try {
      await deleteEasyformPending(token, p.id);
      setList((xs) => xs.filter((x) => x.id !== p.id));
      onChanged();
    } catch (e) {
      alert((e as Error).message);
    }
  };

  /** 워처 일괄 작업 하나 — 끝날 때까지 상태를 넘겨 준다. */
  const runJob = async (body: Parameters<typeof startEfBulk>[0], onStatus?: (st: EfBulkStatus) => Promise<void> | void) => {
    const r = await startEfBulk(body);
    if (!r.started || !r.id) throw new Error(r.message || '이지폼 작업을 시작하지 못했어요.');
    jobRef.current = r.id;
    for (;;) {
      await sleep(400);
      const st = await pollEfBulk(r.id);
      setProgress(st.progress || '');
      if (onStatus) await onStatus(st);
      if (st.state !== 'running') {
        jobRef.current = null;
        return st;
      }
    }
  };

  const askAssign = (a: Assigning) =>
    new Promise<{ row: number; no: string }[] | null>((resolve) => {
      assignDoneRef.current = resolve;
      setAssigning(a);
      setPhase('assign');
    });

  const start = async () => {
    stopRef.current = false;
    setPhase('run');
    setFatal('');
    const todo = [...list];
    todo.forEach((p) => set(p.id, { kind: 'wait' }));
    try {
      // ① 목록 뽑기 — 대기 건 발행일 범위만
      const dates = todo.map((p) => p.efDate).sort();
      const ex = await runJob({ phase: 'export', from: dates[0], to: dates[dates.length - 1] });
      if (ex.state !== 'done') throw new Error(ex.message || '이지폼 목록을 못 뽑았어요.');
      const rows: EfListRow[] = (ex.lists || []).flatMap((l) => l.rows);

      // ② 짝짓기 — 같은 이지폼·발행일·합계, 여럿이면 사업자번호·첫 품목으로
      const used = new Set<string>();
      const matched: { p: EasyformPendingLink; row: EfListRow }[] = [];
      for (const p of todo) {
        let hit = rows.filter((r) => r.biz === p.efBiz && r.date === p.efDate && digits(r.total) === digits(p.efTotal));
        if (hit.length > 1 && p.efBizNo) {
          const b = hit.filter((r) => digits(r.bizNo) === digits(p.efBizNo));
          if (b.length) hit = b;
        }
        if (hit.length > 1 && p.firstItem) {
          const f = hit.filter((r) => (r.firstItem || '').trim() === (p.firstItem || '').trim());
          if (f.length) hit = f;
        }
        hit = hit.filter((r) => !used.has(`${r.biz}|${r.idx}`));
        if (!hit.length) {
          set(p.id, { kind: 'fail', text: '이지폼에서 이 명세서를 못 찾았어요(발행일·합계가 바뀌었거나 지워졌을 수 있어요)' });
          continue;
        }
        if (hit.length > 1) {
          set(p.id, { kind: 'fail', text: `같은 날 같은 합계 명세서가 ${hit.length}개라 못 골랐어요 — 이지폼에서 직접 저장 반영해주세요` });
          continue;
        }
        used.add(`${hit[0].biz}|${hit[0].idx}`);
        matched.push({ p, row: hit[0] });
      }

      // ③ 합친 명세서 — 먼저 읽어서 사람이 줄 나누기
      const places = new Map<number, { places: { row: number; no: string }[]; expect: EasyformPulledRow[] }>();
      const multi = matched.filter((m) => m.p.orderNumbers.length > 1);
      if (multi.length) {
        multi.forEach((m) => set(m.p.id, { kind: 'work', text: '줄 나누기 전에 읽는 중' }));
        const rd = await runJob({ phase: 'read', items: multi.map((m) => ({ ...m.row, key: String(m.p.id) })) });
        if (rd.state === 'error' && !(rd.results || []).length) throw new Error(rd.message || '이지폼 명세서를 못 읽었어요.');
        for (const m of multi) {
          if (stopRef.current) break;
          const res = (rd.results || []).find((r) => r.key === String(m.p.id));
          if (!res?.ok || !res.rows) {
            set(m.p.id, { kind: 'fail', text: res?.message || '이지폼 명세서를 못 읽었어요' });
            continue;
          }
          const os = m.p.orderNumbers.map((no) => orders.get(no)).filter((o): o is EasyformCandidateOrder => !!o);
          if (os.length !== m.p.orderNumbers.length) {
            set(m.p.id, { kind: 'fail', text: '홈페이지에서 지시서를 못 찾았어요' });
            continue;
          }
          const got = await askAssign({ p: m.p, orders: os, rows: res.rows, own: initialOwn(res.rows, os), step: 0 });
          setAssigning(null);
          setPhase('run');
          if (!got) {
            set(m.p.id, { kind: 'fail', text: '줄 나누기를 건너뛰어서 이번엔 반영 안 했어요(대기에 남아 있어요)' });
            continue;
          }
          places.set(m.p.id, { places: got, expect: res.rows });
          set(m.p.id, { kind: 'wait' });
        }
      }
      if (stopRef.current) throw new Error('정지했어요.');

      // ④ 하나씩 열어 읽기 → 비고 적기·저장 → 결과 올 때마다 홈페이지 반영
      const go = matched.filter((m) => m.p.orderNumbers.length === 1 || places.has(m.p.id));
      if (go.length) {
        const byKey = new Map(go.map((m) => [String(m.p.id), m]));
        const stampItems: EfStampItem[] = go.map((m) => ({
          key: String(m.p.id),
          biz: m.row.biz,
          idx: m.row.idx,
          date: m.row.date,
          total: m.row.total,
          client: m.row.client,
          nos: m.p.orderNumbers,
          mode: 'link',
          ...(places.has(m.p.id) ? places.get(m.p.id) : {}),
        }));
        go.forEach((m) => set(m.p.id, { kind: 'wait' }));
        let seen = 0;
        const st = await runJob({ phase: 'stamp', items: stampItems }, async (s) => {
          const rs = s.results || [];
          for (; seen < rs.length; seen++) {
            const r = rs[seen];
            const m = byKey.get(r.key);
            if (!m) continue;
            await reflect(m.p, m.row, r, places.get(m.p.id)?.places);
          }
        });
        if (st.state === 'error') setFatal(st.message || '이지폼 작업이 멈췄어요.');
      }
    } catch (e) {
      setFatal((e as Error).message);
    } finally {
      setState((x) => {
        const out = { ...x };
        Object.entries(out).forEach(([k, v]) => {
          if (v.kind === 'wait' || v.kind === 'work') out[Number(k)] = { kind: 'fail', text: '이번엔 반영 못 했어요(대기에 남아 있어요)' };
        });
        return out;
      });
      setProgress('');
      setPhase('done');
      onChanged();
    }
  };

  /** 워처 결과 1건 → 홈페이지 명세서 저장 → 대기에서 빼기. */
  const reflect = async (
    p: EasyformPendingLink,
    row: EfListRow,
    r: { ok: boolean; rows?: EasyformPulledRow[]; message?: string },
    pl?: { row: number; no: string }[],
  ) => {
    if (!r.rows?.length) {
      set(p.id, { kind: 'fail', text: r.message || '이지폼 명세서를 못 읽었어요' });
      return;
    }
    let rows = r.rows;
    let warn = '';
    if (!r.ok) {
      warn = `이지폼 비고엔 주문번호를 못 적었어요 — ${r.message || '알 수 없는 이유'}`;
      rows = placeLocally(rows, p.orderNumbers, pl);
    }
    set(p.id, { kind: 'work', text: '홈페이지에 반영하는 중' });
    try {
      const g = efRowsToGrid(rows);
      const res = await syncEstimateFromEasyform(token, {
        orderNumbers: p.orderNumbers,
        grid: g,
        total: g.reduce((a, x) => a + (Number(x.공급가액) || 0), 0),
        source: 'batch',
        efDate: p.efDate,
        efTotal: p.efTotal,
        efClient: row.client || p.efClient || undefined,
        efBiz: p.efBiz,
      });
      await deleteEasyformPending(token, p.id).catch(() => {});
      res.linked.forEach((l) => onSaved?.(l.id));
      window.dispatchEvent(new CustomEvent('hd:efauto-saved', { detail: { ids: res.linked.map((l) => l.id) } }));
      set(p.id, { kind: 'ok', text: `반영했어요${res.changed ? '' : ' · 바뀐 내용 없음'}`, warn });
    } catch (e) {
      set(p.id, { kind: 'fail', text: `홈페이지에 반영하지 못했어요 — ${(e as Error).message}` });
    }
  };

  const stop = () => {
    stopRef.current = true;
    if (jobRef.current) void cancelEfBulk(jobRef.current);
  };

  const okN = useMemo(() => Object.values(state).filter((s) => s.kind === 'ok').length, [state]);
  const fails = list.filter((p) => state[p.id]?.kind === 'fail');
  const running = phase === 'run' || phase === 'assign';

  return (
    <div className="efp-overlay" role="dialog" aria-modal="true" aria-label="반영 대기 한꺼번에 반영">
      <div className={`efp-card${phase === 'assign' ? ' wide' : ''}`}>
        <header className="efp-head">
          <div className="efp-head-main">
            <h2>
              반영 대기 <em>{list.length}</em>건
            </h2>
            {phase === 'list' ? (
              <>
                <p>지시서만 연결해 둔 이지폼 명세서예요. 반영을 시작하면 한 건씩 이렇게 진행돼요.</p>
                <ol className="efp-steps">
                  <li>
                    <i>1</i>이지폼에서 열어 읽기
                  </li>
                  <li>
                    <i>2</i>비고에 주문번호 적기
                  </li>
                  <li>
                    <i>3</i>홈페이지 명세서에 반영
                  </li>
                </ol>
              </>
            ) : phase === 'done' ? (
              <p className={`efp-sum${fails.length ? ' warn' : ''}`}>
                {fails.length
                  ? `반영 ${okN}건 · 못 한 것 ${fails.length}건 — 못 한 건은 대기에 그대로 남아 있어요`
                  : `${okN}건 모두 반영했어요`}
              </p>
            ) : (
              <p className="efp-progress">
                <span className="efp-spin" aria-hidden="true" />
                {phase === 'assign' ? '줄을 나눠 주세요' : progress || '진행 중…'}
              </p>
            )}
          </div>
          <button type="button" className="efp-x" onClick={onClose} disabled={running} aria-label="닫기">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
        </header>

        {phase === 'assign' && assigning ? (
          <div className="efp-assign">
            <p className="efp-assign-title">
              <b>
                {assigning.p.efClient || ''} · {fmtDay(assigning.p.efDate)} · {won(assigning.p.efTotal)}
              </b>{' '}
              — 지시서 {assigning.orders.length}개를 같이 쓰는 명세서예요. {assigning.step + 1}번째 지시서 줄을 골라주세요.
            </p>
            <EfAssignRows
              orders={assigning.orders}
              rows={assigning.rows}
              own={assigning.own}
              step={assigning.step}
              onChange={(own, step) => setAssigning((x) => (x ? { ...x, own, step } : x))}
            />
          </div>
        ) : (
          <ul className="efp-list">
            {list.map((p) => {
              const s = state[p.id];
              const client = p.efClient || orders.get(p.orderNumbers[0])?.clientCompanyName || '거래처 모름';
              return (
                <li key={p.id} className={`efp-item${s ? ` ${s.kind}` : ''}`}>
                  <div className="efp-thumbs">
                    {p.orderNumbers.map((no) => {
                      const o = orders.get(no);
                      return (
                        <div key={no} className="efp-thumb" title={o?.title || no}>
                          <WorksheetThumbnail
                            pdfUrl={o?.worksheetPdfUrl || null}
                            thumbnailUrl={o?.worksheetThumbnailUrl || null}
                            fallback={<span className="efp-thumb-empty">지시서</span>}
                          />
                        </div>
                      );
                    })}
                  </div>
                  <div className="efp-info">
                    <div className="efp-title">
                      <b>{client}</b>
                      <span className={`efp-biz ${p.efBiz}`}>{bizLabel(p.efBiz)}</span>
                      {p.orderNumbers.length > 1 && <span className="efp-merged">합친 명세서</span>}
                    </div>
                    <div className="efp-facts">
                      <span>{fmtDay(p.efDate)} 발행</span>
                      <span className="efp-amt">{won(p.efTotal)}</span>
                    </div>
                    <div className="efp-meta">
                      <span className="efp-nos">{p.orderNumbers.join(' · ')}</span>
                      {(p.editorName || p.createdAt) && (
                        <span>
                          {[p.editorName, p.createdAt ? p.createdAt.replace('T', ' ').slice(5, 16).replace('-', '/') : '']
                            .filter(Boolean)
                            .join(' · ')}{' '}
                          연결
                        </span>
                      )}
                    </div>
                  </div>
                  {s && (
                    <div className={`efp-state ${s.kind}`}>
                      {s.kind === 'work' && <span className="efp-spin" aria-hidden="true" />}
                      <span>
                        {s.kind === 'wait' ? '대기' : s.kind === 'ok' ? `✓ ${s.text}` : s.text}
                      </span>
                      {s.kind === 'ok' && s.warn && <small>{s.warn}</small>}
                    </div>
                  )}
                  {phase === 'list' && (
                    <button type="button" className="efp-del" onClick={() => remove(p)} title="반영 대기에서 빼기" aria-label="반영 대기에서 빼기">
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path
                          d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 002 2h6a2 2 0 002-2l1-12M9 7V5a1 1 0 011-1h4a1 1 0 011 1v2"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </button>
                  )}
                </li>
              );
            })}
            {!list.length && <li className="efp-empty">반영 대기 명세서가 없어요.</li>}
          </ul>
        )}

        {fatal && (
          <div className="efp-fatal">
            <p>⚠ {fatal}</p>
            <div className="efp-failcopy">
              <FailCopyButton title="반영 대기 한꺼번에 반영 — 멈춤" msg={fatal} />
              <span>{FAIL_COPY_GUIDE}</span>
            </div>
          </div>
        )}
        {phase === 'done' && fails.length > 0 && !fatal && (
          <div className="efp-failcopy">
            <FailCopyButton
              title="반영 대기 한꺼번에 반영 — 못 한 것"
              msg={fails.map((p) => `${p.efDate} ${p.efTotal} ${p.orderNumbers.join(',')}: ${(state[p.id] as { text: string }).text}`).join(' / ')}
            />
            <span>{FAIL_COPY_GUIDE}</span>
          </div>
        )}

        <footer className="efp-foot">
          {phase === 'list' ? (
            <>
              <span className="efp-note">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="1.8" />
                  <path d="M12 8v5M12 16.5v.01" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                </svg>
                이지폼 명세서 창은 모두 닫고 시작해 주세요. 진행 중엔 이지폼을 만지지 마세요.
              </span>
              <button type="button" className="efp-b ghost" onClick={onClose}>
                닫기
              </button>
              <button type="button" className="efp-b primary" disabled={!list.length} onClick={() => void start()}>
                {list.length}건 반영 시작
              </button>
            </>
          ) : phase === 'assign' && assigning ? (
            <>
              <button
                type="button"
                className="efp-b ghost"
                onClick={() => {
                  const f = assignDoneRef.current;
                  assignDoneRef.current = null;
                  f?.(null);
                }}
              >
                이 명세서 건너뛰기
              </button>
              {assigning.step > 0 && (
                <button type="button" className="efp-b ghost" onClick={() => setAssigning({ ...assigning, step: assigning.step - 1 })}>
                  ← 이전 지시서
                </button>
              )}
              <button
                type="button"
                className="efp-b primary"
                disabled={countOwn(assigning.own, assigning.step) === 0}
                onClick={() => {
                  const a = assigning;
                  if (a.step < a.orders.length - 1) {
                    setAssigning({ ...a, step: a.step + 1 });
                    return;
                  }
                  const missing = a.orders.findIndex((_, k) => countOwn(a.own, k) === 0);
                  if (missing >= 0) {
                    setAssigning({ ...a, step: missing });
                    return;
                  }
                  const f = assignDoneRef.current;
                  assignDoneRef.current = null;
                  f?.(assignPlaces(a.rows, a.orders, a.own));
                }}
              >
                {countOwn(assigning.own, assigning.step) === 0
                  ? '줄을 골라주세요'
                  : assigning.step < assigning.orders.length - 1
                    ? '다음 지시서 →'
                    : assigning.orders.every((_, k) => countOwn(assigning.own, k) > 0)
                      ? '이렇게 나눠서 반영'
                      : '안 고른 지시서로'}
              </button>
            </>
          ) : phase === 'run' ? (
            <button type="button" className="efp-b ghost" onClick={stop}>
              정지 (지금 하던 명세서까지만)
            </button>
          ) : (
            <button type="button" className="efp-b primary" onClick={onClose} autoFocus>
              확인
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
