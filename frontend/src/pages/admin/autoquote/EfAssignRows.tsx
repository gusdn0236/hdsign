/**
 * 합친 명세서 — 지시서마다 '명세서에서 이 지시서 줄' 고르기(클릭 = 선택/해제, 드래그 = 여러 줄). 사용자 2026-11-25.
 * 이지폼 저장 반영 카드(EasyformAutoSyncModal)와 반영 대기 한꺼번에 반영(EasyformPendingSync)이 같이 쓴다.
 * 한 줄엔 지시서 하나만. own[이지폼 줄 번호] = 그 줄이 든 지시서(orders 의 k).
 */
import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import FitWorksheet from '../scrap/FitWorksheet';
import type { EasyformCandidateOrder } from './annot/api';
import { orderNoCore, type EasyformPulledRow } from './data/easyformClient';
import { bandOwners } from './data/efMatch';
import './EasyformAutoSync.css';

type Row = Pick<EasyformPulledRow, 'item_code' | 'item' | 'spec' | 'qty' | 'unit_price' | 'remark'>;

/** 내용 있는 줄(워처 bulk._has_content 와 같은 규칙) — 빈 줄은 못 고름 */
export function hasContent(r: { item_code?: string; item?: string; spec?: string; unit_price?: string }): boolean {
  return [r.item_code, r.item, r.spec].some((v) => (v || '').trim()) || !['', '0'].includes((r.unit_price || '').trim());
}

export function contentRowsOf(rows: Row[]): { r: Row; i: number }[] {
  return rows.map((r, i) => ({ r, i })).filter(({ r }) => hasContent(r));
}

/** 비고에 이미 적힌 구간(그 번호부터 다음 번호 전까지 / 여러 줄에 적힌 번호는 그 줄들)을 미리 골라 둔다 */
export function initialOwn(rows: Row[], orders: EasyformCandidateOrder[]): Record<number, number> {
  const nos = orders.map((o) => orderNoCore(o.orderNumber));
  const band = bandOwners(rows.map((r) => r.remark || ''), nos);
  const own: Record<number, number> = {};
  contentRowsOf(rows).forEach(({ i }) => {
    const k = band[i] ? nos.indexOf(band[i] as string) : -1;
    if (k >= 0) own[i] = k;
  });
  return own;
}

/** 이지폼 비고에 적을 곳. 지시서 줄이 한 덩어리이고 바로 밑이 끝이거나 다른 지시서 줄이면 첫 줄에만(밑으로 이어짐),
 *  아니면(떨어져 있거나 밑에 안 고른 줄) 고른 줄마다 적는다 — 명세서 화면 구간(bandOwners)과 같은 규칙. */
export function assignPlaces(rows: Row[], orders: EasyformCandidateOrder[], own: Record<number, number>) {
  const contentRows = contentRowsOf(rows);
  const pos = new Map(contentRows.map((c, n) => [c.i, n]));
  const places: { row: number; no: string }[] = [];
  orders.forEach((o, k) => {
    const no = orderNoCore(o.orderNumber);
    const mine = contentRows.filter((c) => own[c.i] === k).map((c) => c.i);
    if (!mine.length) return;
    const first = pos.get(mine[0]) as number;
    const last = pos.get(mine[mine.length - 1]) as number;
    const oneRun = last - first + 1 === mine.length;
    const next = contentRows[last + 1];
    const closed = !next || own[next.i] != null;
    (oneRun && closed ? [mine[0]] : mine).forEach((row) => places.push({ row, no }));
  });
  return places.sort((x, y) => x.row - y.row);
}

export const countOwn = (own: Record<number, number>, k: number) => Object.values(own).filter((x) => x === k).length;

const price = (v: string) => (v ? `${Number(v.replace(/,/g, '')).toLocaleString('ko-KR')}원` : '');

interface Props {
  orders: EasyformCandidateOrder[];
  rows: Row[];
  own: Record<number, number>;
  step: number;
  onChange: (own: Record<number, number>, step: number) => void;
  onZoom?: (o: EasyformCandidateOrder) => void;
}

export default function EfAssignRows({ orders, rows, own, step, onChange, onZoom }: Props) {
  const contentRows = useMemo(() => contentRowsOf(rows), [rows]);
  const ownRef = useRef(own);
  ownRef.current = own;
  const stepRef = useRef(step);
  stepRef.current = step;
  // 드래그 — 누른 줄(anchor)부터 지금 줄까지(표 순서). 놓을 때 적용: 그 범위가 전부 이 지시서면 해제, 아니면 전부 선택.
  const [drag, setDrag] = useState<{ a: number; b: number } | null>(null);
  const dragRef = useRef<{ a: number; b: number } | null>(null);
  const applyRange = (a: number, b: number) => {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const idx = contentRows.slice(lo, hi + 1).map((c) => c.i);
    const next = { ...ownRef.current };
    const s = stepRef.current;
    const allMine = idx.every((i) => next[i] === s);
    idx.forEach((i) => {
      if (allMine) delete next[i];
      else next[i] = s; // 다른 지시서 줄이었으면 이 지시서로 옮김
    });
    onChange(next, s);
  };
  useEffect(() => {
    if (!drag) return undefined;
    const up = () => {
      const d = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (d) applyRange(d.a, d.b);
    };
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!drag]);
  const owners = useMemo(() => {
    const out = new Map<number, number>();
    Object.entries(own).forEach(([i, k]) => out.set(Number(i), k));
    return out;
  }, [own]);
  const cur = orders[step];

  return (
    <section
      className="efas-assign"
      aria-label="지시서마다 줄 고르기"
      // 드래그·마우스 올림 색 = 지금 고르는 지시서 색(사용자 2026-12-15: 2번째도 1번째 색으로 드래그돼 헷갈림)
      style={{ ['--dc' as string]: `var(--c${step % 6})` }}
    >
      <div className="efas-assign-steps">
        {orders.map((o, k) => (
          <button
            key={o.id}
            type="button"
            aria-pressed={k === step}
            className={`efas-step c${k % 6}${k === step ? ' on' : ''}${countOwn(own, k) > 0 ? ' set' : ''}`}
            onClick={() => onChange(own, k)}
          >
            <i>{k + 1}</i>
            {orderNoCore(o.orderNumber)}
            {countOwn(own, k) > 0 && <small>{countOwn(own, k)}줄</small>}
          </button>
        ))}
      </div>
      <div className="efas-assign-body">
        <div className="efas-assign-ws">
          <div className="efas-assign-wsimg">
            <FitWorksheet key={cur.id} pdfUrl={cur.worksheetPdfUrl} thumbUrl={cur.worksheetThumbnailUrl} title={cur.title} />
            {onZoom && (
              <button type="button" className="efas-zoombtn" onClick={() => onZoom(cur)} aria-label="지시서 크게 보기" title="크게 보기">
                🔍
              </button>
            )}
          </div>
          <p className="efas-assign-name">
            <span className={`efas-tagchip c${step % 6}`}>{step + 1}</span>
            <b>{orderNoCore(cur.orderNumber)}</b>
            {cur.title ? ` · ${cur.title}` : ''}
          </p>
        </div>
        <div className="efas-assign-stmt">
          <p className="efas-assign-help">
            해당되는 줄을 <b>클릭 or 드래그</b>해서 선택해주세요. 다시 클릭하면 해제, 이미 고른 줄을 드래그하면 그 줄들이 해제돼요.
          </p>
          <div className="efas-assign-table">
            <table>
              <thead>
                <tr>
                  <th className="num">행</th>
                  <th>품목</th>
                  <th>규격</th>
                  <th className="num">수량</th>
                  <th className="num">단가</th>
                  <th>지시서</th>
                </tr>
              </thead>
              <tbody>
                {contentRows.map(({ r, i }, n) => {
                  const o = owners.get(i);
                  const prevOwn = n > 0 ? owners.get(contentRows[n - 1].i) : undefined;
                  const head = o != null && o !== prevOwn; // 이 지시서 덩어리의 첫 줄
                  const inDrag = !!drag && n >= Math.min(drag.a, drag.b) && n <= Math.max(drag.a, drag.b);
                  return (
                    <tr
                      key={i}
                      className={`${o != null ? `own c${o % 6}` : ''}${head ? ' start' : ''}${o === step ? ' mine' : ''}${inDrag ? ' dragging' : ''}`}
                      onMouseDown={(e) => {
                        if (e.button !== 0) return;
                        e.preventDefault(); // 글자 선택 안 되게
                        dragRef.current = { a: n, b: n };
                        setDrag({ a: n, b: n });
                      }}
                      onMouseEnter={() => {
                        if (!dragRef.current) return;
                        dragRef.current = { ...dragRef.current, b: n };
                        setDrag({ ...dragRef.current });
                      }}
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          applyRange(n, n);
                        }
                      }}
                    >
                      <td className="num">{i + 1}</td>
                      <td>{r.item || r.item_code}</td>
                      <td>{r.spec}</td>
                      <td className="num">{r.qty}</td>
                      <td className="num">{price(r.unit_price || '')}</td>
                      <td className="tag">
                        {head ? (
                          <span className={`efas-tagchip c${(o as number) % 6}`}>
                            {(o as number) + 1} · {orderNoCore(orders[o as number].orderNumber)}
                          </span>
                        ) : o != null ? (
                          <span className="efas-tagdot">{o + 1}</span>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {owners.size > 0 && owners.size < contentRows.length && (
            <p className="efas-assign-warn">{contentRows.length - owners.size}줄이 어느 지시서에도 안 들어가 있어요.</p>
          )}
        </div>
      </div>
    </section>
  );
}
