import { useEffect, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { useLocation } from 'react-router-dom';
import type { SalesInvoice, SalesLine } from '../autoquote/annot/api';
import { amountBy, countBy } from './salesMath';

// 매출분석 — 월별(SalesAnalytics)·년도별(YearViews) 화면이 같이 쓰는 조각.

export const won = (v: number): string => {
  const n = Math.round(v / 1e4);
  return n === 0 && Math.round(v) !== 0 ? `${Math.round(v).toLocaleString()}원` : `${n.toLocaleString()}만`;
};
export const wonW = (v: number): string => (won(v).endsWith('원') ? won(v) : `${won(v)}원`);
export const full = (v: number): string => `${Math.round(v).toLocaleString()}원`;
export const signed = (v: number): string => `${v >= 0 ? '+' : '−'}${won(Math.abs(v))}`;
export const md = (d: string): string => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
export const no = (n: string): string => n.replace(/^(주문|견적)-/, '');

/** 금액 옆(좁으면 아래)에 붙는 명세서 건수 */
export const Cnt = ({ n }: { n?: number }) => (n ? <small className="sa-cnt">{n.toLocaleString()}건</small> : null);

export const monthName = (ym: string): string => `${Number(ym.slice(5))}월`;

/** 마지막 글자의 받침 번호(없으면 0, 한글이 아니면 -1). */
function batchim(name: string): number {
  const c = name.charCodeAt(name.length - 1) - 0xac00;
  return c >= 0 && c < 11172 ? c % 28 : -1;
}
export const eul = (w: string): string => (batchim(w) === 0 ? '를' : '을');
export const gaJosa = (w: string): string => (batchim(w) === 0 ? '가' : '이');
/** 한눈에'로', 프레임간판'으로', 12월 8일'로' */
export const euro = (w: string): string => ([0, 8].includes(batchim(w)) ? '로' : '으로');

const kept = new Map<string, unknown>();
/** 뒤로 왔을 때 고른 것·펼친 것이 남아 있는 useState(방문 기록마다 따로). */
export function useKept<T>(name: string, first: T): [T, (v: T) => void] {
  const id = `${useLocation().key} ${name}`;
  const [value, set] = useState<T>(() => (kept.has(id) ? (kept.get(id) as T) : first));
  useEffect(() => {
    kept.set(id, value);
  }, [id, value]);
  return [value, set];
}

export interface Pick {
  group: string;
  material?: string;
  form?: string;
}
export const MATERIAL_ORDER = ['갈바', '스텐', '골드스텐', '알미늄', '철판', '아크릴', '소재 미표기'];
export const pickName = (p: Pick): string => (p.form ? `${p.material ?? ''} ${p.form}`.trim() : p.group);
export const pickOf = (l: SalesLine): Pick => (l.material && l.form ? { group: l.group, material: l.material, form: l.form } : { group: l.group });
export const inPick = (l: SalesLine, p: Pick): boolean =>
  l.group === p.group && (!p.material || l.material === p.material) && (!p.form || l.form === p.form);

export interface Go {
  client: (name: string) => void;
  item: (pick: Pick) => void;
  day: (day: number) => void;
  bill: (v: SalesInvoice) => void;
}

export function Figs({ rows, note }: { rows: [string, string][]; note?: string }) {
  return (
    <section className="sa-tile sa-figs">
      {rows.map(([k, v]) => (
        <div key={k}>
          <span>{k}</span>
          <b>{v}</b>
        </div>
      ))}
      {note && <p>{note}</p>}
    </section>
  );
}

/** 명세서 목록 — 줄을 누르면 발주관리 명세서 탭의 그 명세서 화면이 열린다. of 를 주면 그 품목 줄만 골라 금액을 보여준다. */
export function Bills({ list, go, of, noClient, cap = 10 }: {
  list: SalesInvoice[];
  go: Go;
  of?: (l: SalesLine) => boolean;
  noClient?: boolean;
  cap?: number;
}) {
  const [more, setMore] = useKept('명세서 펼침', 0); // 1년치는 수천 건이라 200건씩만 더 그린다
  const view = list.slice(0, cap + more);
  const rest = list.length - view.length;
  if (!list.length) return <p className="sa-sub">명세서가 없어요.</p>;
  return (
    <>
      <div className="sa-scroll">
        <table className="sa-bills">
          <thead>
            <tr>
              <th>발행일</th>
              {!noClient && <th className="l">거래처</th>}
              <th className="l sa-wide sa-scol">현장명</th>
              <th className="l">품목</th>
              <th>{of ? '이 품목 금액' : '금액'}</th>
              <th className="sa-wide">주문번호</th>
            </tr>
          </thead>
          <tbody>
            {view.map((v) => {
              const lines = of ? v.lines.filter(of) : v.lines;
              const name = lines[0] ? [lines[0].code, lines[0].item].filter(Boolean).join(' ') : '-';
              return (
                <tr
                  key={v.orderId}
                  tabIndex={0}
                  onClick={() => go.bill(v)}
                  onKeyDown={(e) => onEnter(e, () => go.bill(v))}
                >
                  <td>{md(v.date)}</td>
                  {!noClient && (
                    <td className="l">
                      <span className="sa-name">{v.client}</span>
                    </td>
                  )}
                  <td className="l sa-wide sa-scol">
                    <span className="sa-site" title={v.site}>{v.site || '-'}</span>
                  </td>
                  <td className="l cut" title={name}>
                    <span className="sa-site sa-narrow">{v.site}</span>
                    {name}
                    {lines.length > 1 && ` 외 ${lines.length - 1}줄`}
                  </td>
                  <td>{full(of ? lines.reduce((a, l) => a + l.amount, 0) : v.revenue)}</td>
                  <td className="sa-wide sa-ono">{no(v.orderNumber)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rest > 0 && (
        <button type="button" className="sa-more" onClick={() => setMore(more + 200)}>
          {rest > 200 ? `200건 더 보기 (남은 ${rest.toLocaleString()}건)` : `나머지 ${rest}건 더 보기`}
        </button>
      )}
    </>
  );
}

export function onEnter(e: KeyboardEvent, run: () => void) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    run();
  }
}

/** 잔넬 — 소재 × 잔넬형식 표. */
export function Matrix({ list, go }: { list: SalesInvoice[]; go: Go }) {
  const [at, setAt] = useState(['', '']); // 마우스를 올린 칸의 [소재, 형식] — 그 이름을 굵게
  const cells = new Map(amountBy(list, (l) => (l.form ? `${l.material}|${l.form}` : null)));
  const forms = amountBy(list, (l) => l.form);
  const mats = amountBy(list, (l) => l.material).sort((a, b) => MATERIAL_ORDER.indexOf(a[0]) - MATERIAL_ORDER.indexOf(b[0]));
  const nCell = countBy(list, (l) => (l.form ? `${l.material}|${l.form}` : null));
  const nForm = countBy(list, (l) => l.form ?? null);
  const nMat = countBy(list, (l) => l.material ?? null);
  const max = Math.max(1, ...cells.values());
  return (
    <section className="sa-tile">
      <h2>잔넬: 소재와 형식</h2>
      <div className="sa-scroll">
        <table className="sa-grid">
          <thead>
            <tr>
              <th>잔넬형식</th>
              {mats.map(([x]) => (
                <th key={x} className={x === at[0] ? 'at' : ''}>{x}</th>
              ))}
              <th>합계</th>
            </tr>
          </thead>
          <tbody>
            {forms.map(([f, v]) => (
              <tr key={f}>
                <td className={f === at[1] ? 'at' : ''}>{f}</td>
                {mats.map(([x]) => {
                  const c = cells.get(`${x}|${f}`);
                  return (
                    <td key={x}>
                      {c != null && (
                        <button
                          type="button"
                          style={{ background: `rgba(0,146,151,${(0.07 + 0.38 * Math.max(0, c / max)).toFixed(2)})` }}
                          onClick={() => go.item({ group: '잔넬', material: x, form: f })}
                          onMouseEnter={() => setAt([x, f])}
                          onMouseLeave={() => setAt(['', ''])}
                          onFocus={() => setAt([x, f])}
                          onBlur={() => setAt(['', ''])}
                          aria-label={`${x} ${f} ${full(c)}, 명세서 ${nCell.get(`${x}|${f}`)}건`}
                        >
                          {won(c)}<Cnt n={nCell.get(`${x}|${f}`)} />
                        </button>
                      )}
                    </td>
                  );
                })}
                <td className="sum">
                  <b>{won(v)}</b><Cnt n={nForm.get(f)} />
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td>합계</td>
              {mats.map(([x, v]) => (
                <td key={x}>{won(v)}<Cnt n={nMat.get(x)} /></td>
              ))}
              <td>{won(forms.reduce((a, f) => a + f[1], 0))}<Cnt n={list.filter((v) => v.lines.some((l) => l.form)).length} /></td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}

/** 이 품목으로 묶인 명세서 글자들 */
export function Written({ list, of }: { list: SalesInvoice[]; of: (l: SalesLine) => boolean }) {
  const written = amountBy(list, (l) => (of(l) ? (/[^\d\-/\s]/.test(l.code) ? l.code : l.item || l.code) || '(빈 칸)' : null)).map((w) => w[0]);
  if (!written.length) return null;
  return (
    <p className="sa-pend">
      <b>이렇게 적힌 것들을 묶었어요</b>
      {written.slice(0, 14).join(', ')}
      {written.length > 14 && ` 외 ${written.length - 14}가지`}
    </p>
  );
}
