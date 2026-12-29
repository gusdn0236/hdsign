import { Fragment, Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { useAuth } from '../../../context/AuthContext.jsx';
import { salesMonth } from '../autoquote/annot/api';
import type { SalesInvoice, SalesLine, SalesMonth } from '../autoquote/annot/api';
import {
  amountBy, calendar, clientRows, eok, forecast, lineLabel, reason, shiftYm, split, sum,
} from './salesMath';
import type { Split } from './salesMath';
import './SalesAnalytics.css';

const InvoiceView = lazy(() => import('./InvoiceView')); // 지시서 PDF 부품이 커서 누를 때만 받는다

// 매출분석 — 홈페이지에서 이지폼 입력까지 끝낸 명세서만. 탭 = 한눈에 · 거래처 · 품목 · 명세서(사용자 2026-12-29).
// 품목코드 표기가 제각각이라 서버(SalesItemClassifier)가 크게 묶어 준 것만 더하고, 단가 비교는 하지 않는다.

const won = (v: number): string => {
  const n = Math.round(v / 1e4);
  return n === 0 && Math.round(v) !== 0 ? `${Math.round(v).toLocaleString()}원` : `${n.toLocaleString()}만`;
};
const wonW = (v: number): string => (won(v).endsWith('원') ? won(v) : `${won(v)}원`);
const full = (v: number): string => `${Math.round(v).toLocaleString()}원`;
const signed = (v: number): string => `${v >= 0 ? '+' : '−'}${won(Math.abs(v))}`;
const md = (d: string): string => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const no = (n: string): string => n.replace(/^(주문|견적)-/, '');
const daysAgo = (d: string, today: string): number => Math.round((Date.parse(today) - Date.parse(d)) / 864e5);
const ago = (n: number): string => (n <= 0 ? '오늘' : `${n}일째`);

const SA_PASSCODE = '9512'; // 매출분석 2차 비밀번호(가림막 — 실제 보호는 admin 로그인/JWT)
const POLL_MS = 5 * 60 * 1000; // 화면이 열려 있는 동안 서버 값을 다시 받아오는 주기

const TABS = ['한눈에', '거래처', '품목', '명세서'] as const;
type Tab = (typeof TABS)[number];

export default function SalesAnalytics() {
  // 2차 비밀번호 잠금 — 세션 동안 1회만. 실매출이라 옆사람 가림막.
  const [unlocked, setUnlocked] = useState(() => sessionStorage.getItem('sa-unlocked') === '1');
  return (
    <div className="sa-shell">
      {unlocked ? <Main /> : <Gate onOpen={() => setUnlocked(true)} />}
    </div>
  );
}

function Gate({ onOpen }: { onOpen: () => void }) {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState(false);
  const submit = () => {
    if (pw !== SA_PASSCODE) {
      setErr(true);
      return;
    }
    sessionStorage.setItem('sa-unlocked', '1');
    onOpen();
  };
  return (
    <div className="sa-gate">
      <div className="sa-gate-box">
        <div className="sa-gate-ico">🔒</div>
        <h2>매출분석 잠금</h2>
        <p>실제 매출 데이터입니다. 2차 비밀번호를 입력하세요.</p>
        <input
          type="password"
          inputMode="numeric"
          autoFocus
          value={pw}
          onChange={(e) => {
            setPw(e.target.value);
            setErr(false);
          }}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
          placeholder="비밀번호"
          className={err ? 'err' : ''}
        />
        {err && <div className="sa-gate-err">비밀번호가 올바르지 않습니다.</div>}
        <button type="button" onClick={submit}>
          확인
        </button>
      </div>
    </div>
  );
}

function Main() {
  const { token } = useAuth();
  const [ym, setYm] = useState<string | undefined>(undefined); // 없으면 이번 달
  const [data, setData] = useState<SalesMonth | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<Tab>('한눈에');
  const [client, setClient] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [item, setItem] = useState<Pick | null>(null); // 한눈에에서 누른 일감
  const seq = useRef(0); // 달을 빨리 넘길 때 늦게 온 옛 응답은 버린다

  const load = (refresh = false) => {
    const mine = ++seq.current;
    setBusy(true);
    salesMonth(token, ym, refresh)
      .then((d) => {
        if (mine !== seq.current) return;
        setData(d);
        setFailed(false);
      })
      .catch(() => mine === seq.current && setFailed(true))
      .finally(() => mine === seq.current && setBusy(false));
  };
  useEffect(() => {
    load();
    const t = window.setInterval(() => load(), POLL_MS);
    return () => {
      seq.current++;
      window.clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, ym]);

  const s = useMemo(() => (data ? split(data) : null), [data]);
  if (!data || !s) {
    return (
      <div className="sa-main sa-load">
        {failed ? '매출분석을 불러오지 못했어요.' : '매출 데이터를 모으는 중…'}
        {failed && (
          <button type="button" className="sa-lk" onClick={() => load()}>
            다시 불러오기
          </button>
        )}
      </div>
    );
  }

  const shown = ym || data.ym;
  const nowYm = data.today.slice(0, 7);
  const goMonth = (next: string) => setYm(next === nowYm ? undefined : next);
  const move = (by: number) => goMonth(shiftYm(shown, by));
  const openClient = (name: string) => {
    setClient(name);
    setTab('거래처');
  };
  const openItem = (p: Pick) => {
    setItem(p);
    setTab('품목');
  };
  const openInvoices = (q: string) => {
    setQuery(q);
    setTab('명세서');
  };
  const stale = busy && shown !== data.ym;

  return (
    <div className="sa-main">
      <div className="sa-top">
        <div className="sa-tabs" role="tablist" aria-label="매출분석">
          {TABS.map((t) => (
            <button key={t} type="button" role="tab" aria-selected={t === tab} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
        </div>
        <div className="sa-month">
          <button type="button" aria-label="이전 달" disabled={shown <= data.firstYm} onClick={() => move(-1)}>
            ‹
          </button>
          <span>{`${shown.slice(0, 4)}년 ${Number(shown.slice(5))}월`}</span>
          <button type="button" aria-label="다음 달" disabled={shown >= nowYm} onClick={() => move(1)}>
            ›
          </button>
        </div>
      </div>

      <div className={'sa-body' + (stale ? ' busy' : '')}>
        {tab === '한눈에' && <Overview data={data} s={s} onClient={openClient} onItem={openItem} onMonth={goMonth} onDay={openInvoices} />}
        {tab === '거래처' && (
          <Clients data={data} s={s} picked={client} onPick={setClient} onInvoices={openInvoices} />
        )}
        {tab === '품목' && <Items data={data} s={s} start={item} onClient={openClient} />}
        {tab === '명세서' && <Invoices token={token} data={data} s={s} query={query} setQuery={setQuery} />}
      </div>

      <div className="sa-foot">
        <p>
          이지폼 입력까지 끝낸 명세서만 세요. 매출은 부가세를 뺀 합계, 날짜는 이지폼 발행일이에요.
          {s.future > 0 && ` 발행일이 오늘 뒤인 명세서 ${s.future}건은 그날이 되면 들어와요.`}
        </p>
        <span role="status">{failed ? '새로 받지 못했어요' : `${data.updatedAt.slice(11, 16)}에 모음`}</span>
        <button type="button" disabled={busy} onClick={() => load(true)}>
          {busy ? '모으는 중…' : '지금 업데이트'}
        </button>
      </div>
    </div>
  );
}

const monthName = (ym: string): string => `${Number(ym.slice(5))}월`;

// ---------------- 한눈에 ----------------
// 매출 달력(날마다·주마다 얼마) + 월별 매출 + 거래처·일감 상위 5(사용자 2026-12-29: 큰 숫자·연락할 거래처는 뺌).
function Overview({ data, s, onClient, onItem, onMonth, onDay }: {
  data: SalesMonth;
  s: Split;
  onClient: (n: string) => void;
  onItem: (p: Pick) => void;
  onMonth: (ym: string) => void;
  onDay: (q: string) => void;
}) {
  const m = monthName(data.ym);
  const now = sum(s.cur);
  const before = sum(s.prev);
  const guess = forecast(data.ym, s);
  const same = s.isNow ? '지난달 이맘때' : '그 전달';
  const diff = now - before;

  const clients = clientRows(s, []).slice(0, 5);
  const beforeItem = new Map(amountBy(s.prev, lineLabel));
  const items = amountBy(s.cur, lineLabel).slice(0, 5)
    .map(([name, v]) => ({ name, now: v, diff: v - (beforeItem.get(name) || 0) }));
  const openItem = (name: string) => {
    const l = s.cur.flatMap((v) => v.lines).find((x) => lineLabel(x) === name);
    if (l) onItem(l.material && l.form ? { group: l.group, material: l.material, form: l.form } : { group: l.group });
  };

  return (
    <>
      <h1>
        {m} 매출.{' '}
        <span>
          {!s.hasPrev ? `명세서 ${s.cur.length}건을 끊었어요.`
            : diff === 0 ? `${same}와 같아요.`
              : `${same}보다 ${wonW(Math.abs(diff))} ${diff > 0 ? '많아요' : '적어요'}.`}
        </span>
      </h1>
      <section className="sa-tile sa-figs">
        <div>
          <span>{s.isNow ? `${s.cut}일까지` : '한 달 매출'}</span>
          <b>{wonW(now)}</b>
        </div>
        {guess != null && (
          <div>
            <span>월말 예상</span>
            <b>약 {wonW(guess)}</b>
          </div>
        )}
        {s.hasPrev && (
          <div>
            <span>{same}</span>
            <b>{wonW(before)}</b>
          </div>
        )}
        <div>
          <span>명세서</span>
          <b>{s.cur.length}건</b>
        </div>
      </section>
      <div className="sa-two sa-cal-row">
        <Calendar data={data} s={s} onDay={onDay} />
        <Months data={data} guess={guess} onMonth={onMonth} />
      </div>

      <div className="sa-tops">
        <Top title="많이 맡긴 거래처" rows={clients.filter((r) => r.now > 0)} hasPrev={s.hasPrev} onPick={onClient} />
        <Top title="많이 한 일" rows={items.filter((r) => r.now > 0)} hasPrev={s.hasPrev} onPick={openItem} />
      </div>
      {s.hasPrev && <p className="sa-sub">▲▼는 {same}보다 늘고 준 금액이에요. 누르면 자세히 나와요.</p>}
      {data.pending.length > 0 && (
        <p className="sa-pend">
          <b>이지폼 연결을 기다리는 명세서 {data.pending.length}건</b>
          {data.pending.map((t) => `${t.client} ${no(t.orderNumber)} (${ago(daysAgo(t.since, data.today))})`).join(', ')}
        </p>
      )}
    </>
  );
}

const WEEK = ['일', '월', '화', '수', '목', '금', '토'];

/** 매출 달력 — 많이 끊은 날일수록 진하다. 날을 누르면 그날 명세서. */
function Calendar({ data, s, onDay }: { data: SalesMonth; s: Split; onDay: (q: string) => void }) {
  const weeks = calendar(data.ym, s.cur);
  const max = Math.max(1, ...weeks.flat().map((c) => c?.revenue ?? 0));
  return (
    <section className="sa-tile">
      <h2>날마다 매출</h2>
      <div className="sa-cal">
        {WEEK.map((d) => (
          <span key={d} className="h">{d}</span>
        ))}
        <span className="h w">한 주</span>
        {weeks.map((w, i) => {
          const total = w.reduce((a, c) => a + (c?.revenue ?? 0), 0);
          return (
            <Fragment key={i}>
              {w.map((c, k) => {
                if (!c) return <span key={k} />;
                const today = s.isNow && c.day === s.cut;
                const cls = 'd' + (today ? ' today' : '') + (s.isNow && c.day > s.cut ? ' off' : '');
                if (!c.count) return <span key={k} className={cls}>{c.day}</span>;
                const label = `${monthName(data.ym)} ${c.day}일`;
                return (
                  <button
                    type="button"
                    key={k}
                    className={cls}
                    style={{ background: `rgba(0,146,151,${(0.08 + 0.42 * Math.max(0, c.revenue / max)).toFixed(2)})` }}
                    title={`${label} 명세서 ${c.count}건, ${full(c.revenue)}`}
                    onClick={() => onDay(label)}
                  >
                    {c.day}
                    <b>{won(c.revenue)}</b>
                  </button>
                );
              })}
              <b className="w">{total ? won(total) : ''}</b>
            </Fragment>
          );
        })}
      </div>
    </section>
  );
}

/** 월별 매출 — 최근 달이 위. 이번 달은 월말 예상을 옅게 덧댄다. */
function Months({ data, guess, onMonth }: { data: SalesMonth; guess: number | null; onMonth: (ym: string) => void }) {
  const rows = [...data.months].reverse();
  const max = Math.max(1, guess ?? 0, ...rows.map((r) => r.revenue));
  const w = (v: number) => ({ width: `${(Math.max(0, v) / max) * 100}%` });
  const nowYm = data.today.slice(0, 7);
  return (
    <section className="sa-tile">
      <h2>월별 매출</h2>
      <div>
        {rows.map((r) => (
          <button
            type="button"
            key={r.ym}
            className={'sa-mon' + (r.ym === data.ym ? ' on' : '')}
            title={`${r.ym} 명세서 ${r.count}건, ${full(r.revenue)}`}
            onClick={() => onMonth(r.ym)}
          >
            <span>
              {monthName(r.ym)}
              {r.ym === nowYm && <small>오늘까지</small>}
            </span>
            <b>{won(r.revenue)}</b>
            <span className="t">
              {r.ym === nowYm && guess != null && <i className="guess" style={w(guess)} />}
              <i style={w(r.revenue)} />
            </span>
          </button>
        ))}
      </div>
      {guess != null && <p className="sa-sub">옅은 청록은 월말 예상이에요.</p>}
      <h2 className="sa-year-h">년도별 매출</h2>
      {data.years.map((y) => {
        // 기록이 해 중간부터면 한 해 전체로 오해하지 않게 적어 준다.
        const from = data.firstYm.startsWith(String(y.year)) && !data.firstYm.endsWith('-01') ? `${monthName(data.firstYm)}부터` : '';
        const to = nowYm.startsWith(String(y.year)) ? '오늘까지' : '';
        return (
          <p key={y.year} className="sa-year" title={full(y.revenue)}>
            <span>
              {y.year}년 {(from || to) && <small>{[from, to].filter(Boolean).join(' ')}</small>}
            </span>
            <b>{eok(y.revenue)}</b>
          </p>
        );
      })}
    </section>
  );
}

function Top({ title, rows, hasPrev, onPick }: {
  title: string;
  rows: { name: string; now: number; diff: number }[];
  hasPrev: boolean;
  onPick: (n: string) => void;
}) {
  const max = Math.max(1, ...rows.map((r) => r.now));
  return (
    <section className="sa-tile">
      <h2>{title}</h2>
      {rows.length === 0 && <p className="sa-sub">아직 명세서가 없어요.</p>}
      {rows.map((r) => (
        <button type="button" className="sa-row" key={r.name} onClick={() => onPick(r.name)} title={`${r.name} ${full(r.now)}`}>
          <strong>{r.name}</strong>
          <b>{won(r.now)}</b>
          {hasPrev && (
            <span className={r.diff < 0 ? 'sa-dn' : 'sa-up'}>
              {r.diff === 0 ? '같음' : `${r.diff > 0 ? '▲' : '▼'} ${won(Math.abs(r.diff))}`}
            </span>
          )}
          <i style={{ width: `${(r.now / max) * 100}%` }} />
        </button>
      ))}
    </section>
  );
}

/** 받침 있으면 '이에요.', 없으면 '예요.' (한글이 아니면 '이에요.') */
function josa(name: string): string {
  const c = name.charCodeAt(name.length - 1) - 0xac00;
  return c >= 0 && c < 11172 && c % 28 === 0 ? '예요.' : '이에요.';
}

// ---------------- 거래처 ----------------
const FILTERS = ['전체', '늘어난 곳', '줄어든 곳', '뜸해진 곳'] as const;

function Clients({ data, s, picked, onPick, onInvoices }: {
  data: SalesMonth;
  s: Split;
  picked: string | null;
  onPick: (n: string) => void;
  onInvoices: (q: string) => void;
}) {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('전체');
  const [q, setQ] = useState('');
  const [all, setAll] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const m = monthName(data.ym);
  const pace = useMemo(() => new Map(data.clients.map((c) => [c.name, c])), [data]);
  // 뜸해진 곳은 두 달 모두 명세서가 없어도 보여야 한다.
  const rows = useMemo(() => clientRows(s, data.clients.filter((c) => c.quiet).map((c) => c.name)), [s, data]);
  const test = (f: (typeof FILTERS)[number], r: (typeof rows)[number]) =>
    f === '전체' ? r.now !== 0 || r.before !== 0
      : f === '늘어난 곳' ? s.hasPrev && r.diff > 0
        : f === '줄어든 곳' ? s.hasPrev && r.diff < 0
          : !!pace.get(r.name)?.quiet;
  const list = rows
    .filter((r) => test(filter, r) && r.name.toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => (filter === '늘어난 곳' ? b.diff - a.diff : filter === '줄어든 곳' ? a.diff - b.diff : 0));
  const sel = rows.find((r) => r.name === picked) ?? list[0];
  const total = sum(s.cur);
  const top3 = rows.slice(0, 3).reduce((a, r) => a + r.now, 0);
  const pick = (n: string) => {
    onPick(n);
    if (window.innerWidth <= 860) window.setTimeout(() => panel.current?.scrollIntoView({ block: 'start' }), 0);
  };
  const onKey = (e: KeyboardEvent, n: string) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pick(n);
    }
  };
  const view = all || q ? list : list.slice(0, 20);

  return (
    <>
      <h1>
        거래처. <span>{total > 0 && rows.length > 3 ? `상위 3곳이 ${m} 매출의 ${Math.round((top3 / total) * 100)}%를 차지해요.` : `${m} 거래처별 매출이에요.`}</span>
      </h1>
      <div className="sa-chips">
        {FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            aria-pressed={f === filter}
            disabled={!s.hasPrev && (f === '늘어난 곳' || f === '줄어든 곳')}
            onClick={() => {
              setFilter(f);
              setAll(false);
            }}
          >
            {f} {rows.filter((r) => test(f, r)).length}
          </button>
        ))}
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="거래처 찾기" aria-label="거래처 찾기" />
      </div>
      <div className="sa-two even">
        <div className="sa-tile">
          {list.length === 0 ? (
            <p className="sa-sub">해당하는 거래처가 없어요.</p>
          ) : (
            <div className="sa-scroll">
              <table>
                <thead>
                  <tr>
                    <th>거래처</th>
                    <th>{m}</th>
                    <th>{s.isNow ? '지난달 이맘때보다' : '그 전달보다'}</th>
                    <th>마지막 주문</th>
                  </tr>
                </thead>
                <tbody>
                  {view.map((r) => {
                    const c = pace.get(r.name);
                    return (
                      <tr
                        key={r.name}
                        tabIndex={0}
                        className={sel?.name === r.name ? 'on' : ''}
                        onClick={() => pick(r.name)}
                        onKeyDown={(e) => onKey(e, r.name)}
                      >
                        <td>
                          <span className="sa-name" title={r.name}>{r.name}</span>
                        </td>
                        <td>{won(r.now)}</td>
                        <td className={r.diff < 0 ? 'sa-dn' : 'sa-up'}>{s.hasPrev ? signed(r.diff) : '-'}</td>
                        <td className={c?.quiet ? 'sa-dn' : ''}>{c ? `${md(c.lastDate)}${c.quiet ? ' 뜸해짐' : ''}` : '-'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {view.length < list.length && (
            <button type="button" className="sa-more" onClick={() => setAll(true)}>
              나머지 {list.length - view.length}곳 더 보기
            </button>
          )}
        </div>
        {sel && (
          <aside className="sa-panel" ref={panel}>
            <ClientPanel name={sel.name} s={s} m={m} pace={pace.get(sel.name)} />
            <button type="button" className="sa-more" onClick={() => onInvoices(sel.name)}>
              이 거래처 명세서 보기
            </button>
          </aside>
        )}
      </div>
    </>
  );
}

function ClientPanel({ name, s, m, pace }: { name: string; s: Split; m: string; pace?: SalesMonth['clients'][number] }) {
  const a = s.cur.filter((v) => v.client === name);
  const b = s.prev.filter((v) => v.client === name);
  const [now, before] = [sum(a), sum(b)];
  const avg = (v: SalesInvoice[]) => (v.length ? sum(v) / v.length : 0);
  const [ma, mb] = [new Map(amountBy(a, lineLabel)), new Map(amountBy(b, lineLabel))];
  const kinds = [...new Set([...ma.keys(), ...mb.keys()])]
    .map((k) => ({ k, x: ma.get(k) || 0, y: mb.get(k) || 0 }))
    .sort((p, q) => Math.max(q.x, q.y) - Math.max(p.x, p.y))
    .slice(0, 7);
  const max = Math.max(1, ...kinds.flatMap((k) => [k.x, k.y]));
  const same = s.isNow ? '지난달 이맘때' : '그 전달';
  const rows: [string, string, string][] = [
    ['매출', won(before), won(now)],
    ['명세서', `${b.length}건`, `${a.length}건`],
    ['건당 금액', won(avg(b)), won(avg(a))],
  ];
  const w = (v: number) => ({ width: `${(Math.max(0, v) / max) * 100}%` });
  return (
    <>
      <h2>
        {name} {s.hasPrev && <span className={now < before ? 'sa-dn' : 'sa-up'}>{signed(now - before)}</span>}
      </h2>
      <p>{reason(a, b, s.hasPrev)}</p>
      <table className="sa-gap">
        <thead>
          <tr>
            <th aria-label="항목" />
            <th>{same}</th>
            <th>{m}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([k, x, y]) => (
            <tr key={k}>
              <td>{k}</td>
              <td>{s.hasPrev ? x : '-'}</td>
              <td>
                <b>{y}</b>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {pace && (
        <p className="sa-gap">
          {pace.gapDays != null && `보통 ${pace.gapDays}일마다 주문해요. `}
          마지막 주문은 {pace.sinceDays <= 0 ? '오늘' : `${pace.sinceDays}일 전`}이에요.
        </p>
      )}
      {kinds.length > 0 && (
        <>
          <h2 className="sa-gap">무엇을 맡기나</h2>
          {s.hasPrev && (
            <p className="sa-sub">
              <i className="sa-key" />
              {m} <i className="sa-key p" />
              {same}
            </p>
          )}
          <div className="sa-mats">
            {kinds.map(({ k, x, y }) => (
              <div key={k} title={`${k} ${full(x)}, ${same} ${full(y)}`}>
                <span>{k}</span>
                <span className="sa-pair">
                  <i style={w(x)} />
                  {s.hasPrev && <i className="p" style={w(y)} />}
                </span>
                <b>{x ? won(x) : '없음'}</b>
              </div>
            ))}
          </div>
        </>
      )}
    </>
  );
}

// ---------------- 품목 ----------------
interface Pick {
  group: string;
  material?: string;
  form?: string;
}
const MATERIAL_ORDER = ['갈바', '스텐', '골드스텐', '알미늄', '철판', '아크릴', '소재 미표기'];
const pickName = (p: Pick): string => (p.form ? `${p.material ?? ''} ${p.form}`.trim() : p.group);
const inPick = (l: SalesLine, p: Pick): boolean =>
  l.group === p.group && (!p.material || l.material === p.material) && (!p.form || l.form === p.form);

function Items({ data, s, start, onClient }: { data: SalesMonth; s: Split; start: Pick | null; onClient: (n: string) => void }) {
  const [picked, setPicked] = useState<Pick | null>(start);
  const panel = useRef<HTMLElement>(null);
  const m = monthName(data.ym);
  const total = sum(s.cur);
  const groups = amountBy(s.cur, (l) => l.group);
  const channel = groups.find(([g]) => g === '잔넬')?.[1] ?? 0;
  const cells = new Map(amountBy(s.cur, (l) => (l.form ? `${l.material}|${l.form}` : null)));
  const forms = amountBy(s.cur, (l) => l.form);
  const mats = amountBy(s.cur, (l) => l.material).sort(
    (a, b) => MATERIAL_ORDER.indexOf(a[0]) - MATERIAL_ORDER.indexOf(b[0]),
  );
  const best = [...cells].sort((a, b) => b[1] - a[1])[0];
  const bestPick: Pick | null = best
    ? { group: '잔넬', material: best[0].split('|')[0], form: best[0].split('|')[1] }
    : groups[0] ? { group: groups[0][0] } : null;
  const p = picked ?? bestPick;
  const pct = (v: number) => (total > 0 ? `${Math.round((v / total) * 100)}%` : '');
  const choose = (n: Pick) => {
    setPicked(n);
    if (window.innerWidth <= 860) window.setTimeout(() => panel.current?.scrollIntoView({ block: 'start' }), 0);
  };
  const isOn = (n: Pick) => !!p && p.group === n.group && p.material === n.material && p.form === n.form;
  const max = Math.max(1, ...groups.map((g) => g[1]));
  const cmax = Math.max(1, ...cells.values());

  if (!groups.length || !p) return <h1>품목. <span>{m} 명세서가 아직 없어요.</span></h1>;
  const who = amountBy(s.cur, (l, v) => (inPick(l, p) ? v.client : null));
  const written = amountBy(s.cur, (l) => (inPick(l, p) ? (/[^\d\-/\s]/.test(l.code) ? l.code : l.item || l.code) || '(빈 칸)' : null));
  const amount = who.reduce((a, w) => a + w[1], 0);

  return (
    <>
      <h1>
        품목. <span>{best ? `잔넬은 ${pickName(bestPick as Pick)}${gaJosa(pickName(bestPick as Pick))} 가장 많아요.` : `${m} 품목별 매출이에요.`}</span>
      </h1>
      <div className="sa-two">
        <div>
          {channel !== 0 && (
            <section className="sa-tile">
              <h2>잔넬: 소재와 형식</h2>
              <div className="sa-scroll">
                <table className="sa-grid">
                  <thead>
                    <tr>
                      <th>잔넬형식</th>
                      {mats.map(([x]) => (
                        <th key={x}>{x}</th>
                      ))}
                      <th>합계</th>
                    </tr>
                  </thead>
                  <tbody>
                    {forms.map(([f, v]) => (
                      <tr key={f}>
                        <td>{f}</td>
                        {mats.map(([x]) => {
                          const c = cells.get(`${x}|${f}`);
                          const n: Pick = { group: '잔넬', material: x, form: f };
                          return (
                            <td key={x}>
                              {c != null && (
                                <button
                                  type="button"
                                  className={isOn(n) ? 'on' : ''}
                                  style={{ background: `rgba(0,146,151,${(0.07 + 0.38 * Math.max(0, c / cmax)).toFixed(2)})` }}
                                  onClick={() => choose(n)}
                                  aria-label={`${x} ${f} ${full(c)}`}
                                >
                                  {won(c)}
                                </button>
                              )}
                            </td>
                          );
                        })}
                        <td className="sum">
                          <b>{won(v)}</b>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td>합계</td>
                      {mats.map(([x, v]) => (
                        <td key={x}>{won(v)}</td>
                      ))}
                      <td>{won(channel)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </section>
          )}
          <section className="sa-tile">
          <h2>전체 품목</h2>
          {groups.map(([g, v]) => (
            <button type="button" key={g} className={'sa-bar' + (isOn({ group: g }) ? ' on' : '')} onClick={() => choose({ group: g })} title={`${g} ${full(v)}`}>
              <span>{g}</span>
              <i className={v < 0 ? 'n' : ''} style={{ width: `${Math.min(100, (Math.abs(v) / max) * 100)}%` }} />
              <b>{won(v)}</b>
              <small>{pct(v)}</small>
            </button>
          ))}
          </section>
        </div>
        <aside className="sa-panel" ref={panel}>
          <h2>{pickName(p)}</h2>
          {who.length === 0 ? (
            <p>{m}에는 없어요.</p>
          ) : (
            <>
              <p>
                {m} {wonW(amount)}, 거래처 {who.length}곳
              </p>
              <p className="sa-sub sa-gap">많이 맡긴 거래처</p>
              <ul>
                {who.slice(0, 7).map(([n, v]) => (
                  <li key={n}>
                    <button type="button" className="sa-lk" onClick={() => onClient(n)}>
                      {n}
                    </button>
                    <b>{won(v)}</b>
                  </li>
                ))}
              </ul>
              <p className="sa-sub sa-gap">이렇게 적힌 것들을 묶었어요</p>
              <p>
                {written.slice(0, 14).map((w) => w[0]).join(', ')}
                {written.length > 14 && ` 외 ${written.length - 14}가지`}
              </p>
            </>
          )}
        </aside>
      </div>
    </>
  );
}
const gaJosa = (w: string): string => (josa(w) === '예요.' ? '가' : '이');

// ---------------- 명세서 ----------------
function Invoices({ token, data, s, query, setQuery }: { token: string | null | undefined; data: SalesMonth; s: Split; query: string; setQuery: (q: string) => void }) {
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<{ list: SalesInvoice[]; at: number } | null>(null); // 연 순간의 목록을 붙잡아 둔다(5분 갱신에 안 밀리게)
  const q = query.trim().toLowerCase();
  const list = s.cur
    .filter((v) => !q || [v.client, v.orderNumber, `${monthName(data.ym)} ${Number(v.date.slice(8))}일`, ...v.lines.flatMap((l) => [l.code, l.item, lineLabel(l)])].join('\n').toLowerCase().includes(q))
    .reverse();
  const view = all ? list : list.slice(0, 50);
  const title = (v: SalesInvoice) => {
    const l = v.lines[0];
    if (!l) return '-';
    return `${[l.code, l.item].filter(Boolean).join(' ').slice(0, 30)}${v.lines.length > 1 ? ` 외 ${v.lines.length - 1}줄` : ''}`;
  };
  return (
    <>
      <h1>
        명세서. <span>{monthName(data.ym)}에 {s.cur.length}건을 끊었어요.</span>
      </h1>
      <section className="sa-tile">
      <div>
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="거래처, 품목, 날짜, 주문번호 찾기" aria-label="명세서 찾기" />
      </div>
      {list.length === 0 ? (
        <p className="sa-gap">맞는 명세서가 없어요.</p>
      ) : (
        <>
          <p className="sa-gap">
            <b>
              {list.length}건, {full(sum(list))}
            </b>
          </p>
          <div className="sa-scroll">
            <table>
              <thead>
                <tr>
                  <th>발행일</th>
                  <th className="l">거래처</th>
                  <th className="l">주문번호</th>
                  <th className="l">품목</th>
                  <th>금액</th>
                </tr>
              </thead>
              <tbody>
                {view.map((v, i) => (
                  <tr
                    key={v.orderId}
                    tabIndex={0}
                    onClick={() => setOpen({ list, at: i })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setOpen({ list, at: i });
                      }
                    }}
                  >
                    <td>{md(v.date)}</td>
                    <td className="l">{v.client}</td>
                    <td className="l sa-no">{no(v.orderNumber)}</td>
                    <td className="l">{title(v)}</td>
                    <td>{full(v.revenue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {view.length < list.length && (
            <button type="button" className="sa-more" onClick={() => setAll(true)}>
              나머지 {list.length - view.length}건 더 보기
            </button>
          )}
        </>
      )}
      </section>
      {open && (
        <Suspense fallback={null}>
          <InvoiceView token={token} list={open.list} at={open.at} onMove={(at) => setOpen({ ...open, at })} onClose={() => setOpen(null)} />
        </Suspense>
      )}
    </>
  );
}
