import { useMemo, useState } from 'react';
import type { SalesInvoice, SalesLine, SalesYear } from '../autoquote/annot/api';
import { amountBy, byMonth, countBy, eok, keys, lineLabel, matches, monthOf, onlyLines, sum, yearDiff } from './salesMath';
import type { YearSplit } from './salesMath';
import { Bills, Cnt, Figs, Matrix, Written, eul, full, gaJosa, inPick, onEnter, pickName, pickOf, useKept, won, wonW } from './salesParts';
import type { Go, Pick } from './salesParts';

// 매출분석 년도별 — 월별과 같은 탭 4개를 1년치로(사용자 2026-12-30 시안 승인).
// 달마다 흐름은 선그래프(지난해와 겹쳐 비교), 거래처·품목은 12달을 한 줄로 놓은 표.

interface P {
  data: SalesYear;
  y: YearSplit;
  go: Go;
}
const M12 = Array.from({ length: 12 }, (_, i) => i + 1);
const pct = (v: number, total: number): string => (total > 0 && v > 0 ? `${Math.round((v / total) * 100)}%` : '');
const eokM = (v: number): string => eok(v).replace(/원$/, '');
const tint = (v: number, max: number): string => `rgba(0,146,151,${(0.07 + 0.43 * Math.max(0, v / max)).toFixed(2)})`;

/** '지난해보다 …' — 견준 기간이 한 해 전체가 아니면 어느 달끼리인지 앞에 적는다. */
function versus(y: YearSplit, cur: SalesInvoice[], prev: SalesInvoice[]): string {
  const d = yearDiff(y, cur, prev);
  if (d == null) return y.first > 1 ? `${y.first}월부터 모은 기록이에요.` : `매출은 ${eok(sum(cur))}이에요.`;
  const from = monthOf(`0000-${y.from}`);
  const span = from === y.last ? `${from}월은 ` : from > 1 ? `${from}~${y.last}월은 ` : '';
  const than = !span && y.isNow && y.done < 12 ? '지난해 이맘때' : '지난해';
  return Math.round(d) === 0 ? `${span}${than}와 같아요.` : `${span}${than}보다 ${eok(Math.abs(d))} ${d > 0 ? '많아요' : '적어요'}.`;
}

// ---------------- 달마다 매출 선그래프 ----------------
const TOP = 14;
const BASE = 190;
/** 선 — 가로는 한 달에 100, 세로는 화면 픽셀 그대로 */
const lineOf = (v: number[], from: number, to: number, at: (n: number) => number): string =>
  M12.filter((m) => m >= from && m <= to).map((m, i) => `${i ? 'L' : 'M'}${m * 100 - 50} ${at(v[m - 1]).toFixed(1)}`).join('');

function YearChart({ y, year, cur, prev, mark, onMonth, hint, quarters }: {
  y: YearSplit;
  year: number;
  cur: SalesInvoice[];
  prev: SalesInvoice[];
  mark?: number; // 고른 달
  onMonth: (m: number) => void;
  hint: string;
  quarters?: boolean;
}) {
  const v = byMonth(cur);
  const p = byMonth(prev);
  const count = new Array<number>(12).fill(0);
  cur.forEach((x) => count[monthOf(x.date) - 1]++);
  const best = Math.max(...v);
  const max = Math.max(1, best, ...p);
  const at = (n: number) => BASE - (Math.max(0, n) / max) * (BASE - TOP);
  const full_ = y.done - y.first + 1; // 끝까지 지난 달 수
  const avg = full_ >= 2 ? v.slice(y.first - 1, y.done).reduce((a, b) => a + b, 0) / full_ : null;
  const x = (m: number) => m * 100 - 50;
  const unfinished = y.done < y.last;
  const months = M12.map((m) => {
    const off = m < y.first || m > y.last;
    return {
      m,
      off,
      money: off ? '' : v[m - 1] ? won(v[m - 1]) : '없음',
      note: m < y.first ? '기록 전' : count[m - 1] ? `${count[m - 1].toLocaleString()}건` : '',
      tip: `${year}년 ${m}월${off ? (m < y.first ? ', 기록 전' : '') : ` 명세서 ${count[m - 1]}건, ${full(v[m - 1])}`}${p[m - 1] ? `. 지난해 ${full(p[m - 1])}` : ''}`,
    };
  });
  return (
    <section className="sa-tile sa-yc">
      <div className="sa-yhead">
        <h2>달마다 매출</h2>
        <p className="sa-sub">{hint}</p>
      </div>
      <p className="sa-sub sa-ykey">
        <span><i />{year}년</span>
        {prev.length > 0 && <span><i className="p" />{year - 1}년</span>}
        {avg != null && <span><i className="a" />한 달 평균 {won(avg)}</span>}
        {unfinished && <span>{y.last}월은 오늘까지예요</span>}
      </p>
      <div className="sa-yplot">
        <svg viewBox="0 0 1200 200" preserveAspectRatio="none" aria-hidden="true">
          <path className="base" d="M0 200H1200" />
          {avg != null && <path className="avg" d={`M0 ${at(avg).toFixed(1)}H1200`} />}
          <path className="area" d={`${lineOf(v, y.first, y.last, at)}L${x(y.last)} 200L${x(y.first)} 200Z`} />
          {prev.length > 0 && <path className="old" d={lineOf(p, y.prevFirst, 12, at)} />}
          <path className="now" d={lineOf(v, y.first, Math.max(y.first, y.done), at)} />
          {unfinished && y.done >= y.first && <path className="now rest" d={lineOf(v, y.done, y.last, at)} />}
        </svg>
        <div className="sa-ycols">
          {months.map((c) => (
            <button type="button" key={c.m} disabled={c.off} aria-pressed={mark == null ? undefined : mark === c.m} aria-label={c.tip} title={c.tip} onClick={() => onMonth(c.m)}>
              {!c.off && <i className={mark === c.m || (best > 0 && v[c.m - 1] === best) ? 'big' : ''} style={{ top: at(v[c.m - 1]) }} />}
              <span>{c.m}<em>월</em></span>
              <b>{c.money}</b>
              <small>{c.note}</small>
            </button>
          ))}
        </div>
      </div>
      {/* 휴대폰 — 그래프 밑에 금액이 안 들어가서 두 줄로 따로 */}
      <div className="sa-ylist">
        {months.map((c) => (
          <button type="button" key={c.m} disabled={c.off} className={mark === c.m ? 'on' : ''} aria-label={c.tip} onClick={() => onMonth(c.m)}>
            <span>{c.m}월</span>
            <b>{c.money}<small>{c.note}</small></b>
          </button>
        ))}
      </div>
      {quarters && (
        <div className="sa-yq">
          {[0, 1, 2, 3].map((q) => {
            const total = v.slice(q * 3, q * 3 + 3).reduce((a, b) => a + b, 0);
            const none = q * 3 + 3 < y.first ? '기록 전' : q * 3 + 1 > y.last ? '-' : '없음';
            return <p key={q}><span>{q + 1}분기</span><b>{total ? eokM(total) : none}</b></p>;
          })}
        </div>
      )}
    </section>
  );
}

/** 한 해 흐름 작은 선 */
function Spark({ v, y }: { v: number[]; y: YearSplit }) {
  const max = Math.max(1, ...v);
  const to = Math.max(y.first, y.done);
  return (
    <svg className="sa-spark" viewBox="0 0 1200 40" preserveAspectRatio="none" aria-hidden="true">
      <path d={y.first === to ? `M0 20H1200` : lineOf(v, y.first, to, (n) => 38 - (Math.max(0, n) / max) * 36)} />
    </svg>
  );
}

interface Row {
  name: string;
  v: number[];
  total: number;
  count: number;
  open: () => void;
}
const rowOf = (name: string, list: SalesInvoice[], open: () => void): Row => ({ name, v: byMonth(list), total: sum(list), count: list.length, open });
const byTotal = (a: Row, b: Row): number => b.total - a.total;

/** 거래처마다 1년 */
function clientYear(cur: SalesInvoice[], go: Go): Row[] {
  const m = new Map<string, SalesInvoice[]>();
  cur.forEach((v) => (m.get(v.client) ?? m.set(v.client, []).get(v.client)!).push(v));
  return [...m].map(([name, list]) => rowOf(name, list, () => go.client(name))).sort(byTotal);
}
/** 품목마다 1년 — key 가 같은 줄끼리 */
function itemYear(cur: SalesInvoice[], key: (l: SalesLine) => string, pick: (l: SalesLine) => Pick, go: Go): Row[] {
  const first = new Map<string, SalesLine>();
  cur.forEach((v) => v.lines.forEach((l) => first.has(key(l)) || first.set(key(l), l)));
  return [...first].map(([name, l]) => rowOf(name, onlyLines(cur, (x) => key(x) === name), () => go.item(pick(l)))).sort(byTotal);
}

// ---------------- 한눈에 ----------------
function YearOverview({ data, y, go, onMonth }: P & { onMonth: (m: number) => void }) {
  const total = sum(y.cur);
  const clients = useMemo(() => clientYear(y.cur, go).slice(0, 5), [y]); // eslint-disable-line react-hooks/exhaustive-deps
  const items = useMemo(() => itemYear(y.cur, lineLabel, pickOf, go).slice(0, 5), [y]); // eslint-disable-line react-hooks/exhaustive-deps
  const v = byMonth(y.cur);
  const whole = M12.filter((m) => m >= y.first && m <= y.done); // 끝까지 지난 달만 견준다
  const rows: [string, string][] = [[y.first > 1 ? `${y.first}월부터 매출` : y.isNow ? '올해 매출' : '1년 매출', eok(total)]];
  if (whole.length >= 2) rows.push([y.done < y.last ? `${y.done}월까지 한 달 평균` : '한 달 평균', wonW(whole.reduce((a, m) => a + v[m - 1], 0) / whole.length)]);
  if (whole.length >= 3) {
    const sorted = [...whole].sort((a, b) => v[b - 1] - v[a - 1]);
    rows.push(['가장 많은 달', `${sorted[0]}월`], ['가장 적은 달', `${sorted[sorted.length - 1]}월`]);
  }
  rows.push(['명세서', `${y.cur.length.toLocaleString()}건`]);
  return (
    <>
      <h1>{data.year}년 매출. <span>{versus(y, y.cur, y.prev)}</span></h1>
      <Figs rows={rows} />
      <YearChart y={y} year={data.year} cur={y.cur} prev={y.prev} onMonth={onMonth} hint="달을 누르면 그 달의 월별 화면이 열려요." quarters />
      <div className="sa-tops">
        <YearTop title="많이 맡긴 거래처" rows={clients} y={y} total={total} />
        <YearTop title="많이 한 일" rows={items} y={y} total={total} />
      </div>
    </>
  );
}

function YearTop({ title, rows, y, total }: { title: string; rows: Row[]; y: YearSplit; total: number }) {
  return (
    <section className="sa-tile">
      <h2>{title}</h2>
      {rows.length === 0 ? <p className="sa-sub">아직 명세서가 없어요.</p> : <p className="sa-sub">작은 선은 달마다 흐름이에요.</p>}
      {rows.map((r) => (
        <button type="button" className="sa-yrow" key={r.name} onClick={r.open} title={`${r.name} ${full(r.total)}`}>
          <strong>{r.name}</strong>
          <Spark v={r.v} y={y} />
          <span>
            <b>{eokM(r.total)}</b>
            <small>{[`${r.count.toLocaleString()}건`, pct(r.total, total)].filter(Boolean).join(', ')}</small>
          </span>
        </button>
      ))}
    </section>
  );
}

// ---------------- 거래처 · 품목 (12달 표) ----------------
function Heat({ title, head, rows, y, total, cap }: { title: string; head: string; rows: Row[]; y: YearSplit; total: number; cap: number }) {
  const [all, setAll] = useKept('표 펼침', false);
  const view = all ? rows : rows.slice(0, cap);
  const max = Math.max(1, ...rows.flatMap((r) => r.v));
  const man = (n: number) => (n ? Math.round(n / 1e4).toLocaleString() : '');
  return (
    <section className="sa-tile">
      <div className="sa-yhead">
        <h2>{title}</h2>
        <p className="sa-sub sa-pc">단위 만원. 많을수록 진하고, 빈 칸은 명세서가 없는 달이에요.</p>
      </div>
      {rows.length === 0 ? <p className="sa-sub">해당하는 곳이 없어요.</p> : (
        <table className="sa-heat">
          <thead>
            <tr>
              <th>{head}</th>
              {M12.map((m) => <th key={m} className="m">{m}월</th>)}
              <th>1년</th>
              <th>비중</th>
            </tr>
          </thead>
          <tbody>
            {view.map((r) => (
              <tr key={r.name} tabIndex={0} onClick={r.open} onKeyDown={(e) => onEnter(e, r.open)}>
                <td>
                  <span className="sa-name" title={r.name}>{r.name}</span>
                  <Spark v={r.v} y={y} />
                </td>
                {r.v.map((n, i) => (
                  <td key={i} className="m" title={`${r.name} ${i + 1}월 ${n ? full(n) : '없음'}`}>
                    <span style={n ? { background: tint(n, max) } : undefined} className={i + 1 < y.first || i + 1 > y.last ? 'off' : ''}>{man(n)}</span>
                  </td>
                ))}
                <td className="t"><b>{eokM(r.total)}</b><small>{r.count.toLocaleString()}건</small></td>
                <td className="pc">{pct(r.total, total)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td>합계</td>
              {M12.map((m) => <td key={m} className="m">{man(rows.reduce((a, r) => a + r.v[m - 1], 0))}</td>)}
              <td className="t">{eokM(rows.reduce((a, r) => a + r.total, 0))}</td>
              <td />
            </tr>
          </tfoot>
        </table>
      )}
      {view.length < rows.length && (
        <button type="button" className="sa-more" onClick={() => setAll(true)}>나머지 {rows.length - view.length}곳 더 보기</button>
      )}
    </section>
  );
}

const FILTERS = ['전체', '거의 매달 맡긴 곳', '올해 새로 온 곳', '석 달 넘게 없는 곳'] as const;
type Filter = (typeof FILTERS)[number];

function YearClients({ data, y, go }: P) {
  const [filter, setFilter] = useKept<Filter>('거르기', '전체');
  const [q, setQ] = useKept('거래처 찾기', '');
  const rows = useMemo(() => clientYear(y.cur, go), [y]); // eslint-disable-line react-hooks/exhaustive-deps
  const before = useMemo(() => new Set(y.prev.map((v) => v.client)), [y]);
  const since = useMemo(() => new Map(data.clients.map((c) => [c.name, c.sinceDays])), [data]);
  const span = y.last - y.first + 1;
  const can: Record<Filter, boolean> = {
    전체: true,
    '거의 매달 맡긴 곳': span >= 3,
    '올해 새로 온 곳': y.prev.length > 0 && y.prevFirst <= 7, // 지난해 기록이 반년도 안 되면 '새로 왔다'고 말할 수 없다
    '석 달 넘게 없는 곳': span >= 3,
  };
  const test = (f: Filter, r: Row): boolean =>
    f === '전체' ? true
      : f === '거의 매달 맡긴 곳' ? r.v.filter((n) => n !== 0).length >= span * 0.8
        : f === '올해 새로 온 곳' ? !before.has(r.name)
          // 명세서는 늦게 끊는 일이 있어 올해는 지시서 들어온 날로, 지난 해는 10~12월 명세서로 본다
          : y.isNow ? (since.get(r.name) ?? 0) >= 90 : r.v.slice(9).every((n) => n === 0);
  const on = can[filter] ? filter : '전체';
  const total = sum(y.cur);
  const top3 = rows.slice(0, 3).reduce((a, r) => a + r.total, 0);
  return (
    <>
      <h1>
        거래처. <span>{total > 0 && rows.length > 3 ? `상위 3곳이 ${data.year}년 매출의 ${pct(top3, total)}를 차지해요.` : `${data.year}년 거래처별 매출이에요.`}</span>
      </h1>
      <div className="sa-chips">
        {FILTERS.map((f) => (
          <button key={f} type="button" aria-pressed={f === on} disabled={!can[f]} onClick={() => setFilter(f)}>
            {f} {can[f] ? rows.filter((r) => test(f, r)).length : ''}
          </button>
        ))}
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="거래처 찾기" aria-label="거래처 찾기" />
      </div>
      <div className="sa-hold">
        <Heat title="거래처마다 달마다" head="거래처" rows={rows.filter((r) => test(on, r) && matches(r.name, q))} y={y} total={total} cap={q ? 200 : 20} />
      </div>
    </>
  );
}

function YearItems({ data, y, go }: P) {
  const rows = useMemo(() => itemYear(y.cur, (l) => l.group, (l) => ({ group: l.group }), go), [y]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!rows.length) return <h1>품목. <span>{data.year}년 명세서가 아직 없어요.</span></h1>;
  const best = amountBy(y.cur, (l) => (l.form ? lineLabel(l) : null))[0]?.[0];
  return (
    <>
      <h1>품목. <span>{best ? `잔넬은 ${best}${gaJosa(best)} 가장 많아요.` : `${data.year}년 품목별 매출이에요.`}</span></h1>
      <Heat title="품목마다 달마다" head="품목" rows={rows} y={y} total={sum(y.cur)} cap={99} />
      {best && <div className="sa-under"><Matrix list={y.cur} go={go} /></div>}
    </>
  );
}

// ---------------- 거래처 하나 · 품목 하나 ----------------
/** 위 그래프의 달, 왼쪽 막대를 누르면 오른쪽 명세서가 그것만 남는다. */
function YearDetail({ data, y, go, name, pick }: P & { name?: string; pick?: Pick }) {
  const what = pick ? pickName(pick) : name ?? '';
  const of = pick ? (l: SalesLine) => inPick(l, pick) : undefined;
  const mine = (a: SalesInvoice[]) => (pick ? onlyLines(a, (l) => inPick(l, pick)) : a.filter((v) => v.client === name));
  const cur = useMemo(() => mine(y.cur), [y, what]); // eslint-disable-line react-hooks/exhaustive-deps
  const prev = useMemo(() => mine(y.prev), [y, what]); // eslint-disable-line react-hooks/exhaustive-deps
  const [mark, setMark] = useKept('고른 막대', '');
  const [asked, setMonth] = useKept('고른 달', 0);
  const [all, setAll] = useKept('막대 펼침', false);
  const month = asked >= y.first && asked <= y.last ? asked : 0; // 다른 해로 넘기면 없는 달일 수 있다
  const inMonth = cur.filter((v) => !month || monthOf(v.date) === month);
  const key = (l: SalesLine, v: SalesInvoice) => (pick ? v.client : lineLabel(l));
  const money = new Map(amountBy(inMonth, key));
  const counts = countBy(inMonth, key);
  const pairs = amountBy(cur, key).map(([k]) => ({ k, x: money.get(k) || 0, n: counts.get(k) })).sort((a, b) => b.x - a.x);
  const max = Math.max(1, ...pairs.map((p) => p.x));
  const view = all ? pairs : pairs.slice(0, 9);
  const marked = !pick && mark ? (l: SalesLine) => lineLabel(l) === mark : undefined;
  const list = inMonth.filter((v) => !mark || (marked ? v.lines.some(marked) : v.client === mark)).reverse();
  const amount = marked ? sum(onlyLines(list, marked)) : sum(list);
  const total = sum(y.cur);
  const span = y.last - y.first + 1;
  const pace = name ? data.clients.find((c) => c.name === name) : undefined;
  const rows: [string, string][] = [[`${data.year}년 매출`, eok(sum(cur))]];
  if (pct(sum(cur), total)) rows.push(['매출 비중', pct(sum(cur), total)]);
  rows.push([pick ? '일한 달' : '맡긴 달', `${span}달 중 ${new Set(cur.map((v) => monthOf(v.date))).size}달`]);
  if (pick) rows.push(['거래처', `${new Set(cur.map((v) => v.client)).size}곳`]);
  rows.push(['명세서', `${cur.length.toLocaleString()}건`]);
  if (cur.length) rows.push(['건당 금액', wonW(sum(cur) / cur.length)]);
  if (pace && y.isNow) rows.push(['마지막 주문', pace.sinceDays <= 0 ? '오늘' : `${pace.sinceDays}일 전`]);
  const when = month ? `${month}월` : `${data.year}년`;
  const title = pick
    ? `${mark ? `${mark}의 ` : ''}${when} ${what} 명세서`
    : `${what}의 ${when} ${mark ? `${mark} ` : ''}명세서`;
  const line = marked && cur.flatMap((v) => v.lines).find(marked);
  return (
    <>
      <h1>{what}. <span>{cur.length || prev.length ? versus(y, cur, prev) : `${data.year}년에는 명세서가 없어요.`}</span></h1>
      <Figs rows={rows} />
      <YearChart y={y} year={data.year} cur={cur} prev={prev} mark={month} onMonth={(m) => setMonth(m === month ? 0 : m)} hint="달을 누르면 그 달 명세서만 골라서 보여줘요." />
      <div className="sa-two half">
        <section className="sa-tile">
          <h2>{pick ? `${what}${eul(what)} 맡긴 거래처` : `${what}에서 맡긴 품목`}{month ? <small> {month}월</small> : null}</h2>
          <p className="sa-sub">누르면 그 명세서만 골라서 보여줘요.</p>
          <div className="sa-pairs">
            {view.map((r) => (
              <button type="button" key={r.k} aria-pressed={r.k === mark} onClick={() => setMark(r.k === mark ? '' : r.k)} title={`${r.k} ${full(r.x)}`}>
                <strong>{r.k}</strong>
                <span className="sa-pair"><i style={{ width: `${(Math.max(0, r.x) / max) * 100}%` }} /></span>
                <b>{r.x || r.n ? won(r.x) : '없음'}<Cnt n={r.n} /></b>
              </button>
            ))}
          </div>
          {view.length < pairs.length && (
            <button type="button" className="sa-more" onClick={() => setAll(true)}>나머지 {pairs.length - view.length}개 더 보기</button>
          )}
        </section>
        <section className={'sa-tile sa-picked' + (mark || month ? ' on' : '')}>
          <h2 aria-live="polite">{title}</h2>
          <p className="sa-sub">{list.length.toLocaleString()}건, {full(amount)}</p>
          {(mark || month > 0) && (
            <div className="sa-acts">
              <button type="button" onClick={() => { setMark(''); setMonth(0); }}>{data.year}년 명세서 모두 보기</button>
              {mark && (pick || line) && (
                <button type="button" onClick={() => (pick ? go.client(mark) : line && go.item(pickOf(line)))}>{mark} 화면 열기 ›</button>
              )}
            </div>
          )}
          <Bills list={list} go={go} of={marked ?? of} noClient={!pick || !!mark} />
        </section>
      </div>
      {pick?.group === '잔넬' && !pick.form && cur.length > 0 && <div className="sa-under"><Matrix list={cur} go={go} /></div>}
      {of && <Written list={cur} of={of} />}
    </>
  );
}

// ---------------- 명세서 ----------------
function YearInvoices({ data, y, go, query, setQuery }: P & { query: string; setQuery: (q: string) => void }) {
  const [typed, setTyped] = useState(query);
  const [month, setMonth] = useKept('고른 달', 0);
  // 1년치는 수천 건이라 찾을 글자를 미리 풀어 둔다 — 칠 때마다 풀면 태블릿이 버벅인다
  const index = useMemo(
    () => [...y.cur].reverse().map((v) => ({
      v,
      text: keys([v.client, v.site, v.orderNumber, `${monthOf(v.date)}월 ${Number(v.date.slice(8))}일`, ...v.lines.flatMap((l) => [l.code, l.item, lineLabel(l)])].join('\n')),
    })),
    [y],
  );
  const want = keys(typed.trim());
  const list = index.filter((r) => (!month || monthOf(r.v.date) === month) && (!want || r.text.includes(want))).map((r) => r.v);
  return (
    <>
      <h1>명세서. <span>{data.year}년에 {y.cur.length.toLocaleString()}건을 끊었어요.</span></h1>
      <div className="sa-hold">
        <section className="sa-tile">
          <input
            type="search"
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
              setQuery(e.target.value);
            }}
            placeholder="거래처, 현장명, 품목, 주문번호 찾기"
            aria-label={`${data.year}년 명세서 전체에서 찾기`}
          />
          <div className="sa-chips sa-ychips">
            {[0, ...M12].map((m) => (
              <button type="button" key={m} aria-pressed={m === month} disabled={m > 0 && (m < y.first || m > y.last)} onClick={() => setMonth(m)}>
                {m ? `${m}월` : '전체'}
              </button>
            ))}
          </div>
          <p className="sa-gap"><b>{list.length.toLocaleString()}건, {full(sum(list))}</b></p>
          <Bills list={list} go={go} cap={50} />
        </section>
      </div>
    </>
  );
}

export default function YearViews({ tab, name, pick, onMonth, query, setQuery, ...p }: P & {
  tab: string;
  name?: string; // 거래처 하나
  pick?: Pick; // 품목 하나
  onMonth: (m: number) => void;
  query: string;
  setQuery: (q: string) => void;
}) {
  if (name != null || pick) return <YearDetail {...p} name={name} pick={pick} />;
  if (tab === '거래처') return <YearClients {...p} />;
  if (tab === '품목') return <YearItems {...p} />;
  if (tab === '명세서') return <YearInvoices {...p} query={query} setQuery={setQuery} />;
  return <YearOverview {...p} onMonth={onMonth} />;
}
