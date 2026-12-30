import { Fragment, Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { useAuth } from '../../../context/AuthContext.jsx';
import { salesMonth } from '../autoquote/annot/api';
import type { SalesInvoice, SalesLine, SalesMonth } from '../autoquote/annot/api';
import {
  amountBy, calendar, clientRows, countBy, eok, forecast, lineLabel, matches, reason, shiftYm, split, sum,
} from './salesMath';
import type { Split } from './salesMath';
import { ADMIN_PASSCODE } from '../../../data/adminWorkers.js';
import { Bar, Skeleton } from '../../../components/common/Skeleton.jsx';
import './SalesAnalytics.css';

const StatementModal = lazy(() => import('./StatementModal')); // 명세서 화면이 커서 누를 때만 받는다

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

/** 금액 옆(좁으면 아래)에 붙는 명세서 건수 */
const Cnt = ({ n }: { n?: number }) => (n ? <small className="sa-cnt">{n.toLocaleString()}건</small> : null);

const SA_PASSCODE = ADMIN_PASSCODE; // 매출분석 2차 비밀번호(가림막 — 실제 보호는 admin 로그인/JWT)
const POLL_MS = 5 * 60 * 1000; // 화면이 열려 있는 동안 서버 값을 다시 받아오는 주기

const TABS = ['한눈에', '거래처', '품목', '명세서'] as const;
type Tab = (typeof TABS)[number];

/** 휴대폰(/m/analytics)에서 띄울 때만 준다 — 비밀번호는 관리자모드에서 이미 눌렀다. */
interface Mobile {
  onExit?: () => void;
  onExpired?: () => void; // 관리자 로그인이 풀림
  onWorksheet?: (orderNumber: string) => void;
}

export default function SalesAnalytics(mobile: Mobile = {}) {
  // 2차 비밀번호 잠금 — 세션 동안 1회만. 실매출이라 옆사람 가림막.
  const [unlocked, setUnlocked] = useState(() => sessionStorage.getItem('sa-unlocked') === '1');
  return (
    <div className={'sa-shell' + (mobile.onExit ? ' sa-phone' : '')}>
      {unlocked || mobile.onExit ? <Main {...mobile} /> : <Gate onOpen={() => setUnlocked(true)} />}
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

// ---------------- 화면 이동 ----------------
// 무엇을 누르든 '그것만의 화면'이 열리고, 뒤로가기(브라우저·휴대폰 포함)로 보던 자리 그대로 돌아온다(사용자 2026-12-29).
// 그래서 지금 보는 것을 전부 방문 기록(location.state)에 둔다. 거래처 이름이 주소에 남지 않게 주소는 그대로.
type Detail =
  | { kind: 'client'; name: string }
  | { kind: 'item'; pick: Pick }
  | { kind: 'day'; day: number };
interface View {
  tab: Tab;
  ym?: string; // 없으면 이번 달
  q?: string; // 명세서 찾기
  detail?: Detail;
  from?: string; // 돌아갈 화면 이름
  bill?: number; // 열어 둔 명세서(주문 id)
}
interface Go {
  client: (name: string) => void;
  item: (pick: Pick) => void;
  day: (day: number) => void;
  bill: (v: SalesInvoice) => void;
}
const scrolls = new Map<string, number>(); // 떠날 때의 스크롤 자리
const kept = new Map<string, unknown>();
/** 뒤로 왔을 때 고른 것·펼친 것이 남아 있는 useState(방문 기록마다 따로). */
function useKept<T>(name: string, first: T): [T, (v: T) => void] {
  const id = `${useLocation().key} ${name}`;
  const [value, set] = useState<T>(() => (kept.has(id) ? (kept.get(id) as T) : first));
  useEffect(() => {
    kept.set(id, value);
  }, [id, value]);
  return [value, set];
}

/** 위 줄 — 스크롤하다 화면 위에 걸리면 색이 짙어져 아래 내용과 구분된다 */
function TopBar({ children }: { children: ReactNode }) {
  const mark = useRef<HTMLDivElement>(null); // 원래 자리
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const check = () => setStuck((mark.current?.getBoundingClientRect().top ?? 0) < -1);
    check();
    window.addEventListener('scroll', check, { passive: true });
    window.addEventListener('resize', check);
    return () => {
      window.removeEventListener('scroll', check);
      window.removeEventListener('resize', check);
    };
  }, []);
  return (
    <>
      <div ref={mark} />
      <div className={'sa-top' + (stuck ? ' stuck' : '')}>{children}</div>
    </>
  );
}

function Main({ onExit, onExpired, onWorksheet }: Mobile) {
  const { token } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const how = useNavigationType();
  const view: View = (location.state as { sa?: View } | null)?.sa ?? { tab: '한눈에' };
  const { ym, tab, detail } = view;
  const [data, setData] = useState<SalesMonth | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0); // 달을 빨리 넘길 때 늦게 온 옛 응답은 버린다
  const root = useRef<HTMLDivElement>(null);
  // 누른 것은 화면에서 제자리에 있어야 한다(사용자 2026-12-29) — 달을 바꾸면 위쪽 높이(제목 줄 수·달력 주 수)가 달라져 밀린다.
  const tapped = useRef<Element | null>(null);
  const tappedTop = useRef(0);

  const load = (refresh = false) => {
    const mine = ++seq.current;
    setBusy(true);
    salesMonth(token, ym, refresh)
      .then((d) => {
        if (mine !== seq.current) return;
        tappedTop.current = tapped.current?.getBoundingClientRect().top ?? 0;
        setData(d);
        setFailed(false);
      })
      .catch((e: Error) => {
        if (mine !== seq.current) return;
        if (onExpired && /\((401|403)\)/.test(e.message)) onExpired();
        else setFailed(true);
      })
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

  const here = location.pathname + location.search;
  const push = (next: View) => {
    scrolls.set(location.key, window.scrollY);
    navigate(here, { state: { sa: next } });
  };
  const left = useRef(''); // 연달아 눌러도 한 번만 뒤로 간다
  const back = () => {
    if (left.current === location.key) return;
    left.current = location.key;
    navigate(-1);
  };
  useEffect(() => {
    left.current = '';
  }, [location.key]);
  const replace = (next: View) => navigate(here, { replace: true, state: { sa: next } });

  useLayoutEffect(() => {
    if (how === 'POP') {
      const y = scrolls.get(location.key);
      if (y != null) window.scrollTo({ top: y, behavior: 'instant' });
    } else if (how === 'PUSH' && !view.bill && onWorksheet) {
      // 휴대폰 — 새 화면은 늘 맨 위에서 시작. 손가락으로 밀던 힘이 남아 다시 내려가지 않게 다음 그림 때 한 번 더.
      const up = () => window.scrollTo({ top: 0, behavior: 'instant' });
      up();
      const f = requestAnimationFrame(up);
      return () => cancelAnimationFrame(f);
    } else if (how === 'PUSH' && !view.bill && root.current) {
      const top = root.current.getBoundingClientRect().top;
      if (detail || top < 0) window.scrollTo({ top: window.scrollY + top, behavior: 'instant' }); // 새 화면은 제목이 맨 위에 오게
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);

  useLayoutEffect(() => {
    const el = tapped.current;
    if (!el?.isConnected) return;
    const moved = el.getBoundingClientRect().top - tappedTop.current;
    if (moved) window.scrollBy({ top: moved, behavior: 'instant' });
  }, [data]);

  const s = useMemo(() => (data ? split(data) : null), [data]);
  const exit = onExit && (
    <button type="button" className="sa-exit" onClick={onExit}>
      ‹ 작업 지시서
    </button>
  );
  if (!data || !s) {
    return (
      <div className="sa-main">
        {exit}
        {failed ? (
          <div className="sa-load">
            매출분석을 불러오지 못했어요.
            <button type="button" className="sa-lk" onClick={() => load()}>
              다시 불러오기
            </button>
          </div>
        ) : (
          <SalesSkeleton />
        )}
      </div>
    );
  }

  const shown = ym || data.ym;
  const nowYm = data.today.slice(0, 7);
  const goMonth = (next: string) => replace({ ...view, ym: next === nowYm ? undefined : next, detail: detail?.kind === 'day' ? undefined : detail });
  const nameOf = (d: Detail | undefined): string =>
    !d ? tab : d.kind === 'client' ? d.name : d.kind === 'item' ? pickName(d.pick) : `${monthName(shown)} ${d.day}일`;
  const open = (d: Detail) => push({ tab, ym, q: view.q, detail: d, from: nameOf(detail) });
  const go: Go = {
    client: (name) => open({ kind: 'client', name }),
    item: (pick) => open({ kind: 'item', pick }),
    day: (day) => open({ kind: 'day', day }),
    bill: (v) => push({ ...view, bill: v.orderId }),
  };
  const props = { data, s, go };

  return (
    <div
      className="sa-main"
      ref={root}
      onClickCapture={(e) => {
        tapped.current = (e.target as Element).closest('button');
      }}
    >
      {!detail && exit /* 뒤로 가는 버튼은 한 번에 하나만(사용자 2026-12-29) — 상세에서는 돌아가기만 */}
      <TopBar>
        {detail ? (
          <button type="button" className="sa-back" onClick={back}>
            <span aria-hidden="true">‹</span> {view.from}{euro(view.from ?? '')} 돌아가기
          </button>
        ) : (
          <Tabs tab={tab} onPick={(t) => push({ tab: t, ym })} />
        )}
        {detail?.kind !== 'day' && (
          <div className="sa-month">
            <button type="button" aria-label="이전 달" disabled={shown <= data.firstYm} onClick={() => goMonth(shiftYm(shown, -1))}>
              <Chevron d="M15 5l-7 7 7 7" />
            </button>
            <span aria-live="polite">
              <small>{shown.slice(0, 4)}년</small> <b>{monthName(shown)}</b>
            </span>
            <button type="button" aria-label="다음 달" disabled={shown >= nowYm} onClick={() => goMonth(shiftYm(shown, 1))}>
              <Chevron d="M9 5l7 7-7 7" />
            </button>
          </div>
        )}
      </TopBar>

      <div className={'sa-body' + (busy && shown !== data.ym ? ' busy' : '')} key={detail ? nameOf(detail) : tab}>
        {detail?.kind === 'client' && <ClientDetail {...props} name={detail.name} />}
        {detail?.kind === 'item' && <ItemDetail {...props} pick={detail.pick} />}
        {detail?.kind === 'day' && <DayDetail {...props} day={detail.day} />}
        {!detail && tab === '한눈에' && <Overview {...props} onMonth={goMonth} />}
        {!detail && tab === '거래처' && <Clients {...props} />}
        {!detail && tab === '품목' && <Items {...props} />}
        {!detail && tab === '명세서' && <Invoices {...props} query={view.q ?? ''} setQuery={(q) => replace({ ...view, q })} />}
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

      {view.bill != null && (
        <Suspense fallback={null}>
          <StatementModal
            orderId={view.bill}
            onOpenOrder={(id) => replace({ ...view, bill: id })}
            onClose={back}
            onWorksheet={onWorksheet}
          />
        </Suspense>
      )}
    </div>
  );
}

/** 달 고르기 화살표 — 글자 ‹ › 는 글꼴마다 굵기·높이가 달라 선으로 그린다 */
const Chevron = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);

/** 위쪽 탭 — 고른 표시(흰 알약)가 앞 탭 자리에서 새 탭으로 스르륵 미끄러진다(사용자 2026-12-30) */
function Tabs({ tab: shown, onPick }: { tab: View['tab']; onPick: (t: View['tab']) => void }) {
  // 알약부터 움직이고 내용은 그다음에 그린다 — 느린 태블릿은 내용을 그리는 동안 멈춰 있다가 뚝 바뀌어 보인다
  const [tab, setTab] = useState(shown);
  useEffect(() => setTab(shown), [shown]);
  const wait = useRef(0);
  useEffect(() => () => window.clearTimeout(wait.current), []);
  const pick = (t: View['tab']) => {
    if (t === tab) return;
    setTab(t);
    window.clearTimeout(wait.current);
    wait.current = window.setTimeout(() => t !== shown && onPick(t), 60);
  };
  const pill = useRef<HTMLElement>(null);
  const last = useRef<{ x: number; w: number } | null>(null);
  useLayoutEffect(() => {
    const el = pill.current;
    const btn = el?.parentElement;
    if (!el || !btn) return;
    const from = last.current;
    const to = { x: btn.offsetLeft, w: btn.offsetWidth };
    last.current = to;
    if (!from || from.x === to.x || !el.animate) return; // 절전 모드 등 '애니메이션 줄이기'인 태블릿에서도 이 작은 움직임은 보여 준다(사용자 2026-12-30)
    const how = { duration: 300, easing: 'cubic-bezier(0.3, 0.7, 0.2, 1)' };
    // 이동과 폭을 따로 — 이동만 있는 쪽은 느린 태블릿에서도 끊기지 않는다
    el.animate([{ transform: `translateX(${from.x - to.x}px)` }, { transform: 'none' }], how);
    if (from.w !== to.w) el.animate([{ width: `${from.w}px` }, { width: `${to.w}px` }], how);
  }, [tab]);
  return (
    <div className="sa-tabs" role="tablist" aria-label="매출분석">
      {TABS.map((t) => (
        <button key={t} type="button" role="tab" aria-selected={t === tab} onClick={() => pick(t)}>
          {t === tab && <i className="sa-pill" ref={pill} aria-hidden="true" />}
          {t}
        </button>
      ))}
    </div>
  );
}

/** 처음 모으는 동안 — 한눈에 화면과 같은 타일 자리 */
function SalesSkeleton() {
  return (
    <Skeleton label="매출 데이터를 모으는 중">
      <div className="sa-top"><Bar w={340} h={50} r={30} /><Bar w={264} h={44} r={22} /></div>
      <div className="sk-sa-title"><Bar w="60%" h={42} r={12} /></div>
      <section className="sa-tile sk-sa-figs">
        {[0, 1, 2, 3].map((i) => (
          <div className="sk-sa-fig" key={i}><Bar w={70} h={15} /><Bar w={120} h={26} /></div>
        ))}
      </section>
      <div className="sa-two sa-cal-row">
        <section className="sa-tile">
          <Bar w={130} h={24} />
          <div className="sk-sa-cal">{Array.from({ length: 35 }, (_, i) => <Bar key={i} h={62} r={14} />)}</div>
        </section>
        <section className="sa-tile">
          <Bar w={110} h={24} />
          <div className="sk-sa-list">{Array.from({ length: 9 }, (_, i) => <Bar key={i} w={`${92 - ((i * 23) % 45)}%`} h={16} />)}</div>
        </section>
      </div>
    </Skeleton>
  );
}

const monthName = (ym: string): string => `${Number(ym.slice(5))}월`;
/** 비교 대상 이름 — 이번 달이면 같은 날까지, 지난 달이면 그 전달 전체. */
const sameName = (s: Split): string => (s.isNow ? '지난달 이맘때' : '그 전달');

// ---------------- 한눈에 ----------------
// 매출 달력(날마다·주마다 얼마) + 월별 매출 + 거래처·일감 상위 5(사용자 2026-12-29: 큰 숫자·연락할 거래처는 뺌).
function Overview({ data, s, go, onMonth }: { data: SalesMonth; s: Split; go: Go; onMonth: (ym: string) => void }) {
  const m = monthName(data.ym);
  const now = sum(s.cur);
  const before = sum(s.prev);
  const guess = forecast(data.ym, s);
  const same = sameName(s);
  const diff = now - before;

  const clients = clientRows(s, []).slice(0, 5);
  const beforeItem = new Map(amountBy(s.prev, lineLabel));
  const itemCount = countBy(s.cur, lineLabel);
  const items = amountBy(s.cur, lineLabel).slice(0, 5)
    .map(([name, v]) => ({ name, now: v, count: itemCount.get(name), diff: v - (beforeItem.get(name) || 0) }));
  const openItem = (name: string) => {
    const l = s.cur.flatMap((v) => v.lines).find((x) => lineLabel(x) === name);
    if (l) go.item(pickOf(l));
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
        <Calendar data={data} s={s} onDay={go.day} />
        <Months data={data} guess={guess} onMonth={onMonth} />
      </div>

      <div className="sa-tops">
        <Top title="많이 맡긴 거래처" rows={clients.filter((r) => r.now > 0)} hasPrev={s.hasPrev} onPick={go.client} />
        <Top title="많이 한 일" rows={items.filter((r) => r.now > 0)} hasPrev={s.hasPrev} onPick={openItem} />
      </div>
      {s.hasPrev && <p className="sa-sub">▲▼는 {same}보다 늘고 준 금액이에요. 누르면 자세히 나와요.</p>}
    </>
  );
}

const WEEK = ['일', '월', '화', '수', '목', '금', '토'];

/** 매출 달력 — 많이 끊은 날일수록 진하다. 날을 누르면 그날 명세서. */
function Calendar({ data, s, onDay }: { data: SalesMonth; s: Split; onDay: (day: number) => void }) {
  const weeks = calendar(data.ym, s.cur);
  const max = Math.max(1, ...weeks.flat().map((c) => c?.revenue ?? 0));
  return (
    <section className="sa-tile sa-days">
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
                    onClick={() => onDay(c.day)}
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

/** 월별 매출 — 최근 달이 위, 한 달 한 줄. 12달이 차도 달력과 높이가 맞는다. 이번 달은 월말 예상을 옅게 덧댄다. */
function Months({ data, guess, onMonth }: { data: SalesMonth; guess: number | null; onMonth: (ym: string) => void }) {
  const rows = [...data.months].reverse();
  const max = Math.max(1, guess ?? 0, ...rows.map((r) => r.revenue));
  const w = (v: number) => ({ width: `${(Math.max(0, v) / max) * 100}%` });
  const nowYm = data.today.slice(0, 7);
  return (
    <section className="sa-tile sa-months">
      <h2>
        월별 매출 {guess != null && <small>옅은 부분은 월말 예상</small>}
      </h2>
      <div className="list">
        {rows.map((r) => (
          <button
            type="button"
            key={r.ym}
            className={'sa-mon' + (r.ym === data.ym ? ' on' : '')}
            title={`${r.ym} 명세서 ${r.count}건, ${full(r.revenue)}`}
            onClick={() => onMonth(r.ym)}
          >
            <span>{monthName(r.ym)}</span>
            <span className="t">
              {r.ym === nowYm && guess != null && <i className="guess" style={w(guess)} />}
              <i style={w(r.revenue)} />
            </span>
            <b>{won(r.revenue)}</b>
          </button>
        ))}
      </div>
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
  rows: { name: string; now: number; diff: number; count?: number }[];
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
          <b>{won(r.now)}<Cnt n={r.count} /></b>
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

/** 마지막 글자의 받침 번호(없으면 0, 한글이 아니면 -1). */
function batchim(name: string): number {
  const c = name.charCodeAt(name.length - 1) - 0xac00;
  return c >= 0 && c < 11172 ? c % 28 : -1;
}
const eul = (w: string): string => (batchim(w) === 0 ? '를' : '을');
const gaJosa = (w: string): string => (batchim(w) === 0 ? '가' : '이');
/** 한눈에'로', 프레임간판'으로', 12월 8일'로' */
const euro = (w: string): string => ([0, 8].includes(batchim(w)) ? '로' : '으로');

// ---------------- 공용 조각 ----------------
function Figs({ rows, note }: { rows: [string, string][]; note?: string }) {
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

interface PairRow {
  k: string;
  x: number; // 이번 달
  y: number; // 지난달
  n?: number; // 이번 달 명세서 건수
}
/** 이번 달·지난달 막대 두 줄 — 누르면 화면은 그대로, 옆 명세서만 그것으로 걸러진다(다시 누르면 전체). 사용자 2026-12-29. */
function Pairs({ title, rows, s, m, mark, onMark }: {
  title: string;
  rows: PairRow[];
  s: Split;
  m: string;
  mark: string;
  onMark: (k: string) => void;
}) {
  const [all, setAll] = useKept('막대 펼침', false);
  const max = Math.max(1, ...rows.flatMap((r) => [r.x, r.y]));
  const w = (v: number) => ({ width: `${(Math.max(0, v) / max) * 100}%` });
  const view = all ? rows : rows.slice(0, 9);
  return (
    <section className="sa-tile">
      <h2>{title}</h2>
      <p className="sa-sub">누르면 그 명세서만 골라서 보여줘요.</p>
      {s.hasPrev && (
        <p className="sa-sub">
          <i className="sa-key" />
          {m} <i className="sa-key p" />
          {sameName(s)}
        </p>
      )}
      <div className="sa-pairs">
        {view.map((r) => (
          <button type="button" key={r.k} aria-pressed={r.k === mark} onClick={() => onMark(r.k === mark ? '' : r.k)} title={`${r.k} ${full(r.x)}, ${sameName(s)} ${full(r.y)}`}>
            <strong>{r.k}</strong>
            <span className="sa-pair">
              <i style={w(r.x)} />
              {s.hasPrev && <i className="p" style={w(r.y)} />}
            </span>
            <b>{r.x || r.n ? won(r.x) : '없음'}<Cnt n={r.n} /></b>
          </button>
        ))}
      </div>
      {view.length < rows.length && (
        <button type="button" className="sa-more" onClick={() => setAll(true)}>
          나머지 {rows.length - view.length}개 더 보기
        </button>
      )}
    </section>
  );
}

/** 막대 옆 명세서 칸 — 고른 것이 있으면 무엇을 골라 보는지 제목·색으로 알리고 그 명세서만 남긴다. */
function Picked({ title, list, go, of, noClient, row, s, m, onClear, onOpen, openName }: {
  title: string;
  list: SalesInvoice[];
  go: Go;
  of?: (l: SalesLine) => boolean;
  noClient?: boolean;
  row?: PairRow; // 고른 막대
  s: Split;
  m: string;
  onClear?: () => void; // 있으면 골라 보는 중
  onOpen: () => void;
  openName: string;
}) {
  const amount = of ? list.reduce((a, v) => a + v.lines.reduce((b, l) => b + (of(l) ? l.amount : 0), 0), 0) : sum(list);
  return (
    <section className={'sa-tile sa-picked' + (onClear ? ' on' : '')}>
      <h2 aria-live="polite">{title}</h2>
      <p className="sa-sub">
        {list.length}건, {full(amount)}
        {onClear && !list.length && s.hasPrev && row && row.y !== 0 && `. ${sameName(s)}에는 ${wonW(row.y)}이었어요.`}
      </p>
      {onClear && (
        <div className="sa-acts">
          <button type="button" onClick={onClear}>
            {m} 명세서 모두 보기
          </button>
          <button type="button" onClick={onOpen}>
            {openName} 화면 열기 ›
          </button>
        </div>
      )}
      <Bills list={list} go={go} of={of} noClient={noClient} />
    </section>
  );
}

/** 명세서 목록 — 줄을 누르면 발주관리 명세서 탭의 그 명세서 화면이 열린다. of 를 주면 그 품목 줄만 골라 금액을 보여준다. */
function Bills({ list, go, of, noClient, cap = 10 }: {
  list: SalesInvoice[];
  go: Go;
  of?: (l: SalesLine) => boolean;
  noClient?: boolean;
  cap?: number;
}) {
  const [all, setAll] = useKept('명세서 펼침', false);
  const view = all ? list : list.slice(0, cap);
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
      {view.length < list.length && (
        <button type="button" className="sa-more" onClick={() => setAll(true)}>
          나머지 {list.length - view.length}건 더 보기
        </button>
      )}
    </>
  );
}

function onEnter(e: KeyboardEvent, run: () => void) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    run();
  }
}

// ---------------- 거래처 ----------------
const FILTERS = ['전체', '늘어난 곳', '줄어든 곳', '뜸해진 곳'] as const;

function Clients({ data, s, go }: { data: SalesMonth; s: Split; go: Go }) {
  const [filter, setFilter] = useKept<(typeof FILTERS)[number]>('거르기', '전체');
  const [q, setQ] = useKept('거래처 찾기', '');
  const [all, setAll] = useKept('거래처 펼침', false);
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
    .filter((r) => test(filter, r) && matches(r.name, q))
    .sort((a, b) => (filter === '늘어난 곳' ? b.diff - a.diff : filter === '줄어든 곳' ? a.diff - b.diff : 0));
  const total = sum(s.cur);
  const top3 = rows.slice(0, 3).reduce((a, r) => a + r.now, 0);
  const max = Math.max(1, ...rows.map((r) => r.now));
  const view = all || q ? list : list.slice(0, 15);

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
      <div className="sa-hold">
        <section className="sa-tile">
          {list.length === 0 ? (
            <p className="sa-sub">해당하는 거래처가 없어요.</p>
          ) : (
            <div className="sa-scroll">
              <table className="sa-clients">
                <thead>
                  <tr>
                    <th>거래처</th>
                    <th className="bar" aria-label="막대" />
                    <th>{m}</th>
                    <th>{sameName(s)}보다</th>
                    <th>마지막 주문</th>
                  </tr>
                </thead>
                <tbody>
                  {view.map((r) => {
                    const c = pace.get(r.name);
                    return (
                      <tr key={r.name} tabIndex={0} onClick={() => go.client(r.name)} onKeyDown={(e) => onEnter(e, () => go.client(r.name))}>
                        <td>
                          <span className="sa-name" title={r.name}>{r.name}</span>
                        </td>
                        <td className="bar">
                          <i style={{ width: `${(Math.max(0, r.now) / max) * 100}%` }} />
                        </td>
                        <td>
                          <b>{won(r.now)}</b><Cnt n={r.count} />
                        </td>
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
        </section>
      </div>
    </>
  );
}

/** 거래처 하나만의 화면. */
function ClientDetail({ data, s, go, name }: { data: SalesMonth; s: Split; go: Go; name: string }) {
  const m = monthName(data.ym);
  const a = s.cur.filter((v) => v.client === name);
  const b = s.prev.filter((v) => v.client === name);
  const [now, before] = [sum(a), sum(b)];
  const total = sum(s.cur);
  const pace = data.clients.find((c) => c.name === name);
  const [ma, mb] = [new Map(amountBy(a, lineLabel)), new Map(amountBy(b, lineLabel))];
  const [mark, setMark] = useKept('고른 품목', '');
  const marked = (l: SalesLine) => lineLabel(l) === mark;
  const openMarked = () => {
    const l = [...a, ...b].flatMap((v) => v.lines).find(marked);
    if (l) go.item(pickOf(l));
  };
  const na = countBy(a, lineLabel);
  const kinds: PairRow[] = [...new Set([...ma.keys(), ...mb.keys()])]
    .map((k) => ({ k, x: ma.get(k) || 0, y: mb.get(k) || 0, n: na.get(k) }))
    .sort((p, q) => q.x - p.x || q.y - p.y);
  const diff = now - before;
  const rows: [string, string][] = [[`${m} 매출`, wonW(now)]];
  if (s.hasPrev) rows.push([sameName(s), wonW(before)]);
  rows.push(['명세서', `${a.length}건`]);
  if (a.length) rows.push(['건당 금액', wonW(now / a.length)]);
  if (total > 0 && now > 0) rows.push(['매출 비중', `${Math.round((now / total) * 100)}%`]);
  if (pace) rows.push(['마지막 주문', pace.sinceDays <= 0 ? '오늘' : `${pace.sinceDays}일 전`]);
  return (
    <>
      <h1>
        {name}.{' '}
        <span>
          {!s.hasPrev || !diff ? `${m} 매출은 ${wonW(now)}이에요.`
            : `${sameName(s)}보다 ${wonW(Math.abs(diff))} ${diff > 0 ? '많아요' : '적어요'}.`}
        </span>
      </h1>
      <Figs
        rows={rows}
        note={[s.hasPrev && `${reason(a, b, true)}.`, pace?.gapDays != null && `보통 ${pace.gapDays}일마다 주문하는 곳이에요.`].filter(Boolean).join(' ')}
      />
      <div className="sa-two half">
        <Pairs title={`${name}에서 맡긴 품목`} rows={kinds} s={s} m={m} mark={mark} onMark={setMark} />
        <Picked
          title={mark ? `${name}의 ${mark} 명세서` : `${name}의 ${m} 명세서`}
          list={a.filter((v) => !mark || v.lines.some(marked)).reverse()}
          of={mark ? marked : undefined}
          row={kinds.find((k) => k.k === mark)}
          onClear={mark ? () => setMark('') : undefined}
          onOpen={openMarked}
          openName={mark}
          go={go}
          s={s}
          m={m}
          noClient
        />
      </div>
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
const pickOf = (l: SalesLine): Pick => (l.material && l.form ? { group: l.group, material: l.material, form: l.form } : { group: l.group });
const inPick = (l: SalesLine, p: Pick): boolean =>
  l.group === p.group && (!p.material || l.material === p.material) && (!p.form || l.form === p.form);

function Items({ data, s, go }: { data: SalesMonth; s: Split; go: Go }) {
  const m = monthName(data.ym);
  const total = sum(s.cur);
  const groups = amountBy(s.cur, (l) => l.group);
  const counts = countBy(s.cur, (l) => l.group);
  const max = Math.max(1, ...groups.map((g) => g[1]));
  const best = amountBy(s.cur, (l) => (l.form ? lineLabel(l) : null))[0]?.[0];
  if (!groups.length) return <h1>품목. <span>{m} 명세서가 아직 없어요.</span></h1>;
  return (
    <>
      <h1>
        품목. <span>{best ? `잔넬은 ${best}${gaJosa(best)} 가장 많아요.` : `${m} 품목별 매출이에요.`}</span>
      </h1>
      <div className={'sa-two' + (best ? ' items' : ' one')}>
        <section className="sa-tile">
          <h2>전체 품목</h2>
          <div>
            {groups.map(([g, v]) => (
              <button type="button" key={g} className="sa-bar" onClick={() => go.item({ group: g })} title={`${g} ${full(v)}`}>
                <span>{g}</span>
                <i className={v < 0 ? 'n' : ''} style={{ width: `${Math.min(100, (Math.abs(v) / max) * 100)}%` }} />
                <b>{won(v)}<Cnt n={counts.get(g)} /></b>
                <small>{total > 0 ? `${Math.round((v / total) * 100)}%` : ''}</small>
              </button>
            ))}
          </div>
        </section>
        {best && <Matrix s={s} go={go} />}
      </div>
    </>
  );
}

/** 잔넬 — 소재 × 잔넬형식 표. */
function Matrix({ s, go }: { s: Split; go: Go }) {
  const [at, setAt] = useState(['', '']); // 마우스를 올린 칸의 [소재, 형식] — 그 이름을 굵게
  const cells = new Map(amountBy(s.cur, (l) => (l.form ? `${l.material}|${l.form}` : null)));
  const forms = amountBy(s.cur, (l) => l.form);
  const mats = amountBy(s.cur, (l) => l.material).sort((a, b) => MATERIAL_ORDER.indexOf(a[0]) - MATERIAL_ORDER.indexOf(b[0]));
  const nCell = countBy(s.cur, (l) => (l.form ? `${l.material}|${l.form}` : null));
  const nForm = countBy(s.cur, (l) => l.form ?? null);
  const nMat = countBy(s.cur, (l) => l.material ?? null);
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
              <td>{won(forms.reduce((a, f) => a + f[1], 0))}<Cnt n={s.cur.filter((v) => v.lines.some((l) => l.form)).length} /></td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}

/** 품목 하나만의 화면. */
function ItemDetail({ data, s, go, pick }: { data: SalesMonth; s: Split; go: Go; pick: Pick }) {
  const m = monthName(data.ym);
  const of = (l: SalesLine) => inPick(l, pick);
  const byClient = (a: SalesInvoice[]) => new Map(amountBy(a, (l, v) => (of(l) ? v.client : null)));
  const [ma, mb] = [byClient(s.cur), byClient(s.prev)];
  const add = (x: Map<string, number>) => [...x.values()].reduce((a, v) => a + v, 0);
  const [now, before] = [add(ma), add(mb)];
  const total = sum(s.cur);
  const list = s.cur.filter((v) => v.lines.some(of)).reverse();
  const [mark, setMark] = useKept('고른 거래처', '');
  const what = pickName(pick);
  const na = countBy(s.cur, (l, v) => (of(l) ? v.client : null));
  const who: PairRow[] = [...new Set([...ma.keys(), ...mb.keys()])]
    .map((k) => ({ k, x: ma.get(k) || 0, y: mb.get(k) || 0, n: na.get(k) }))
    .sort((p, q) => q.x - p.x || q.y - p.y);
  const written = amountBy(s.cur, (l) => (of(l) ? (/[^\d\-/\s]/.test(l.code) ? l.code : l.item || l.code) || '(빈 칸)' : null)).map((w) => w[0]);
  const rows: [string, string][] = [[`${m} 매출`, wonW(now)]];
  if (s.hasPrev) rows.push([sameName(s), wonW(before)]);
  if (total > 0 && now > 0) rows.push(['매출 비중', `${Math.round((now / total) * 100)}%`]);
  rows.push(['거래처', `${ma.size}곳`], ['명세서', `${list.length}건`]);
  const diff = now - before;
  return (
    <>
      <h1>
        {what}.{' '}
        <span>
          {!s.hasPrev || !diff ? `${m} 매출은 ${wonW(now)}이에요.`
            : `${sameName(s)}보다 ${wonW(Math.abs(diff))} ${diff > 0 ? '많아요' : '적어요'}.`}
        </span>
      </h1>
      <Figs rows={rows} />
      <div className="sa-two half">
        <Pairs title={`${what}${eul(what)} 맡긴 거래처`} rows={who} s={s} m={m} mark={mark} onMark={setMark} />
        <Picked
          title={mark ? `${mark}의 ${what} 명세서` : `${what}${gaJosa(what)} 들어간 ${m} 명세서`}
          list={list.filter((v) => !mark || v.client === mark)}
          of={of}
          row={who.find((k) => k.k === mark)}
          onClear={mark ? () => setMark('') : undefined}
          onOpen={() => go.client(mark)}
          openName={mark}
          go={go}
          s={s}
          m={m}
          noClient={!!mark}
        />
      </div>
      {pick.group === '잔넬' && !pick.form && ma.size > 0 && (
        <div className="sa-under">
          <Matrix s={s} go={go} />
        </div>
      )}
      {written.length > 0 && (
        <p className="sa-pend">
          <b>이렇게 적힌 것들을 묶었어요</b>
          {written.slice(0, 14).join(', ')}
          {written.length > 14 && ` 외 ${written.length - 14}가지`}
        </p>
      )}
    </>
  );
}

// ---------------- 하루 · 명세서 ----------------
function DayDetail({ data, s, go, day }: { data: SalesMonth; s: Split; go: Go; day: number }) {
  const list = s.cur.filter((v) => Number(v.date.slice(8)) === day).sort((a, b) => b.revenue - a.revenue);
  return (
    <>
      <h1>
        {monthName(data.ym)} {day}일. <span>명세서 {list.length}건, {wonW(sum(list))}이에요.</span>
      </h1>
      <section className="sa-tile">
        <Bills list={list} go={go} cap={50} />
      </section>
    </>
  );
}

function Invoices({ data, s, go, query, setQuery }: { data: SalesMonth; s: Split; go: Go; query: string; setQuery: (q: string) => void }) {
  const [typed, setTyped] = useState(query); // 한글 조합이 끊기지 않게 글자는 여기서 받고, 방문 기록에는 뒤따라 적는다
  const list = s.cur
    .filter((v) => !typed.trim() || matches([v.client, v.site, v.orderNumber, `${monthName(data.ym)} ${Number(v.date.slice(8))}일`, ...v.lines.flatMap((l) => [l.code, l.item, lineLabel(l)])].join('\n'), typed))
    .reverse();
  return (
    <>
      <h1>
        명세서. <span>{monthName(data.ym)}에 {s.cur.length}건을 끊었어요.</span>
      </h1>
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
            aria-label="명세서 찾기"
          />
          <p className="sa-gap">
            <b>
              {list.length}건, {full(sum(list))}
            </b>
          </p>
          <Bills list={list} go={go} cap={50} />
        </section>
      </div>
    </>
  );
}
