import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../../context/AuthContext.jsx';
import { salesMonth } from '../autoquote/annot/api';
import type { SalesInvoice, SalesLine, SalesMonth, SalesTodo } from '../autoquote/annot/api';
import {
  amountBy, clientRows, cumulative, daysIn, forecast, lineLabel, reason, shiftYm, split, sum,
} from './salesMath';
import type { Split } from './salesMath';
import './SalesAnalytics.css';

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
  const move = (by: number) => {
    const next = shiftYm(shown, by);
    setYm(next === nowYm ? undefined : next);
  };
  const openClient = (name: string) => {
    setClient(name);
    setTab('거래처');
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
        {tab === '한눈에' && <Overview data={data} s={s} onClient={openClient} />}
        {tab === '거래처' && (
          <Clients data={data} s={s} picked={client} onPick={setClient} onInvoices={openInvoices} />
        )}
        {tab === '품목' && <Items data={data} s={s} onClient={openClient} />}
        {tab === '명세서' && <Invoices data={data} s={s} query={query} setQuery={setQuery} />}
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
function Overview({ data, s, onClient }: { data: SalesMonth; s: Split; onClient: (n: string) => void }) {
  const m = monthName(data.ym);
  const now = sum(s.cur);
  const before = sum(s.prev);
  const guess = forecast(data.ym, s);
  const rows = clientRows(s, []);
  const ups = rows.filter((r) => r.diff > 0).sort((a, b) => b.diff - a.diff);
  const downs = rows.filter((r) => r.diff < 0).sort((a, b) => a.diff - b.diff);
  const same = s.isNow ? '지난달 이맘때' : '그 전달';
  const lead = now >= before ? ups[0] : downs[0];
  const max = Math.max(1, ...rows.map((r) => Math.abs(s.hasPrev ? r.diff : r.now)));
  const lists = s.hasPrev ? [ups.slice(0, 3), downs.slice(0, 3)] : [rows.slice(0, 3), rows.slice(3, 6)];
  const quiet = data.clients.filter((c) => c.quiet).sort((a, b) => b.sinceDays - a.sinceDays);

  return (
    <>
      <h1>
        {s.hasPrev
          ? now === before
            ? `${m} 매출은 ${same}와 같아요`
            : `${m} 매출은 ${same}보다 ${wonW(Math.abs(now - before))} ${now > before ? '많아요' : '적어요'}`
          : `${m} 매출은 ${wonW(now)}이에요`}
      </h1>
      <p className="sa-sub">
        {!s.hasPrev
          ? '지난달 기록이 없어서 비교는 다음 달부터 나와요.'
          : lead && `가장 크게 ${now >= before ? '늘어난' : '줄어든'} 곳은 ${lead.name}${josa(lead.name)}`}
      </p>
      <div className="sa-two">
        <section>
          <div className="sa-figs">
            <div>
              <b>{wonW(now)}</b>
              {m} 1일~{s.cut}일, 명세서 {s.cur.length}건
            </div>
            {s.hasPrev && (
              <div>
                <b>{wonW(before)}</b>
                {same}
              </div>
            )}
            {guess != null && (
              <div>
                <b>약 {wonW(guess)}</b>
                이대로면 월말 예상
              </div>
            )}
          </div>
          <CumChart ym={data.ym} s={s} />
        </section>
        <aside className="sa-todo">
          <h2>지금 챙길 일</h2>
          <Todo title="작업은 끝났는데 명세서가 없어요" n={data.unbilled.length}>
            <li className="note">최근 30일 안에 작업완료한 지시서만 보여요.</li>
            {data.unbilled.map((t) => (
              <TodoRow key={t.orderNumber} t={t} text={`완료 ${ago(daysAgo(t.since, data.today))}`} />
            ))}
          </Todo>
          <Todo title="이지폼 연결을 기다려요" n={data.pending.length}>
            {data.pending.map((t) => (
              <TodoRow key={t.orderNumber + t.since} t={t} text={ago(daysAgo(t.since, data.today))} />
            ))}
          </Todo>
          <Todo title="주문이 뜸해진 거래처" n={quiet.length}>
            {quiet.map((c) => (
              <li key={c.name}>
                <button type="button" className="sa-lk" onClick={() => onClient(c.name)}>
                  {c.name}
                </button>
                <span>
                  보통 {c.gapDays}일마다, 지금 {c.sinceDays}일째
                </span>
              </li>
            ))}
          </Todo>
        </aside>
      </div>
      <section className="sa-sec">
        <h2>{s.hasPrev ? '어디서 늘고 줄었나' : '거래처별 매출'}</h2>
        <div className="sa-cols">
          {lists.map((l, k) => (
            <div key={k}>
              {l.map((r) => {
                const v = s.hasPrev ? r.diff : r.now;
                return (
                  <button type="button" className="sa-bar" key={r.name} onClick={() => onClient(r.name)} title={`${r.name} ${full(v)}`}>
                    <span>{r.name}</span>
                    <i className={v < 0 ? 'n' : ''} style={{ width: `${(Math.abs(v) / max) * 100}%` }} />
                    <span className={s.hasPrev ? (v < 0 ? 'sa-dn' : 'sa-up') : ''}>{s.hasPrev ? signed(v) : won(v)}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </section>
    </>
  );
}

/** 받침 있으면 '이에요.', 없으면 '예요.' (한글이 아니면 '이에요.') */
function josa(name: string): string {
  const c = name.charCodeAt(name.length - 1) - 0xac00;
  return c >= 0 && c < 11172 && c % 28 === 0 ? '예요.' : '이에요.';
}

function Todo({ title, n, children }: { title: string; n: number; children: ReactNode }) {
  return (
    <details>
      <summary>
        {title}
        <b className={n ? '' : 'zero'}>
          {n}
          <small>건</small>
        </b>
      </summary>
      {n > 0 && <ul>{children}</ul>}
    </details>
  );
}

function TodoRow({ t, text }: { t: SalesTodo; text: string }) {
  const name = `${t.client} ${no(t.orderNumber)}`;
  return (
    <li>
      {t.orderId ? (
        <Link className="sa-lk" to={`/admin/orders?order=${t.orderId}`}>
          {name}
        </Link>
      ) : (
        <span>{name}</span>
      )}
      <span>{text}</span>
    </li>
  );
}

/** 1일부터 쌓인 매출 — 청록 = 고른 달, 회색 = 지난달 한 달 전체. */
function CumChart({ ym, s }: { ym: string; s: Split }) {
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(640);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    if (!box.current) return undefined;
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);
  const pym = shiftYm(ym, -1);
  const a = cumulative(s.cur, s.cut);
  const b = s.hasPrev ? cumulative(s.prevAll, daysIn(pym)) : [];
  const days = Math.max(daysIn(ym), b.length);
  const top = niceMax(Math.max(1e4, ...a, ...b));
  const low = Math.min(0, ...a, ...b);
  const [L, R, T, B] = [48, 58, 16, 238];
  const x = (i: number) => L + (i / (days - 1)) * (W - L - R);
  const y = (v: number) => B - ((v - low) / (top - low)) * (B - T);
  const pts = (v: number[]) => v.map((n, i) => `${x(i)},${y(n)}`).join(' ');
  const ya = y(a[a.length - 1]);
  const yb = b.length ? y(b[b.length - 1]) : 0;
  const near = b.length > 0 && Math.abs(ya - yb) < 20;
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    setHover(Math.max(0, Math.min(days - 1, Math.round(((px - L) / (W - L - R)) * (days - 1)))));
  };
  return (
    <div className="sa-plot" ref={box}>
      <svg role="img" aria-label="고른 달과 지난달의 쌓인 매출" onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
        <text x="0" y="6">만 원</text>
        {[0, 1, 2, 3, 4].map((i) => (
          <g key={i}>
            <line x1={L} x2={W - R} y1={y((top / 4) * i)} y2={y((top / 4) * i)} stroke="#e4eaec" />
            <text x={L - 6} y={y((top / 4) * i) + 4} textAnchor="end">
              {Math.round((top / 4) * i / 1e4).toLocaleString()}
            </text>
          </g>
        ))}
        {[1, 10, 20, 30].filter((d) => d <= days).map((d) => (
          <text key={d} x={x(d - 1)} y={262} textAnchor="middle">
            {d}일
          </text>
        ))}
        <polygon points={`${x(0)},${y(0)} ${pts(a)} ${x(a.length - 1)},${y(0)}`} fill="#009297" opacity="0.09" />
        {b.length > 0 && (
          <>
            <polyline points={pts(b)} fill="none" stroke="#8b9aa3" strokeWidth="2" />
            <text x={W - R + 10} y={near ? (yb > ya ? ya + 24 : ya - 14) : yb + 4}>
              {monthName(pym)}
            </text>
          </>
        )}
        <polyline points={pts(a)} fill="none" stroke="#009297" strokeWidth="3" strokeLinejoin="round" />
        <circle cx={x(a.length - 1)} cy={ya} r="5" fill="#009297" stroke="#fff" strokeWidth="2" />
        <text className="now" x={W - R + 10} y={ya + 4}>
          {monthName(ym)}
        </text>
        {hover != null && <line x1={x(hover)} x2={x(hover)} y1={T} y2={B} stroke="#17242b" />}
      </svg>
      {hover != null && (
        <div className="sa-tip" style={{ left: Math.min(Math.max(0, W - 160), x(hover) + 12) }}>
          {hover + 1}일까지
          {a[hover] != null && <div>{`${monthName(ym)} ${wonW(a[hover])}`}</div>}
          {b[hover] != null && <div>{`${monthName(pym)} ${wonW(b[hover])}`}</div>}
        </div>
      )}
    </div>
  );
}

function niceMax(v: number): number {
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 4, 6, 8, 10].map((k) => k * p).find((k) => k >= v) ?? v;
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
        {total > 0 && rows.length > 3 ? `상위 3곳이 매출의 ${Math.round((top3 / total) * 100)}%를 차지해요` : `${m} 거래처별 매출`}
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
        <div>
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
                    <th>마지막 명세서</th>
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
          {pace.gapDays != null && `보통 ${pace.gapDays}일마다 명세서를 끊어요. `}
          마지막 명세서는 {pace.sinceDays <= 0 ? '오늘' : `${pace.sinceDays}일 전`}이에요.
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

function Items({ data, s, onClient }: { data: SalesMonth; s: Split; onClient: (n: string) => void }) {
  const [picked, setPicked] = useState<Pick | null>(null);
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
  const pct = (v: number) => (total > 0 ? `, ${Math.round((v / total) * 100)}%` : '');
  const choose = (n: Pick) => {
    setPicked(n);
    if (window.innerWidth <= 860) window.setTimeout(() => panel.current?.scrollIntoView({ block: 'start' }), 0);
  };
  const isOn = (n: Pick) => !!p && p.group === n.group && p.material === n.material && p.form === n.form;
  const max = Math.max(1, ...groups.map((g) => g[1]));
  const cmax = Math.max(1, ...cells.values());

  if (!groups.length || !p) return <h1>{m} 명세서가 아직 없어요</h1>;
  const who = amountBy(s.cur, (l, v) => (inPick(l, p) ? v.client : null));
  const written = amountBy(s.cur, (l) => (inPick(l, p) ? (/[^\d\-/\s]/.test(l.code) ? l.code : l.item || l.code) || '(빈 칸)' : null));
  const amount = who.reduce((a, w) => a + w[1], 0);

  return (
    <>
      <h1>{best ? `잔넬은 ${pickName(bestPick as Pick)}${gaJosa(pickName(bestPick as Pick))} 가장 많아요` : `${m} 품목별 매출`}</h1>
      <p className="sa-sub">품목코드를 다르게 적어도 비슷한 것끼리 묶어서 더했어요. 누르면 거래처가 나와요.</p>
      <div className="sa-two">
        <div>
          {channel !== 0 && (
            <>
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
                                  style={{ background: `rgba(0,146,151,${(0.06 + 0.34 * Math.max(0, c / cmax)).toFixed(2)})` }}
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
            </>
          )}
          <h2 className="sa-gap">전체 품목</h2>
          {groups.map(([g, v]) => (
            <button type="button" key={g} className={'sa-bar' + (isOn({ group: g }) ? ' on' : '')} onClick={() => choose({ group: g })} title={`${g} ${full(v)}`}>
              <span>{g}</span>
              <i className={v < 0 ? 'n' : ''} style={{ width: `${Math.min(100, (Math.abs(v) / max) * 100)}%` }} />
              <span>
                {won(v)}
                {pct(v)}
              </span>
            </button>
          ))}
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
function Invoices({ data, s, query, setQuery }: { data: SalesMonth; s: Split; query: string; setQuery: (q: string) => void }) {
  const [all, setAll] = useState(false);
  const q = query.trim().toLowerCase();
  const list = s.cur
    .filter((v) => !q || [v.client, v.orderNumber, ...v.lines.flatMap((l) => [l.code, l.item, lineLabel(l)])].join('\n').toLowerCase().includes(q))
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
        {monthName(data.ym)} 명세서 {s.cur.length}건
      </h1>
      <p className="sa-sub">다른 탭의 숫자가 어느 명세서에서 나왔는지 확인하는 곳이에요.</p>
      <div className="sa-gap">
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="거래처, 품목, 주문번호 찾기" aria-label="명세서 찾기" />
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
                {view.map((v) => (
                  <tr key={v.orderId}>
                    <td>{md(v.date)}</td>
                    <td className="l">{v.client}</td>
                    <td className="l">
                      <Link className="sa-lk" to={`/admin/orders?order=${v.orderId}`}>
                        {no(v.orderNumber)}
                      </Link>
                    </td>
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
    </>
  );
}
