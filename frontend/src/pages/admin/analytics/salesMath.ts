import type { SalesInvoice, SalesLine, SalesMonth, SalesYear } from '../autoquote/annot/api';

// 매출분석 계산 — 화면과 떼어 둠(테스트용). 금액은 전부 원, 마이너스(취소·차감)는 그대로 뺀다.

export const sum = (a: SalesInvoice[]): number => a.reduce((s, v) => s + v.revenue, 0);
export const dayOf = (d: string): number => Number(d.slice(8, 10));

/** 큰 금액 — '12억 3,457만원'. */
export function eok(v: number): string {
  const man = Math.round(Math.abs(v) / 1e4);
  const parts = [Math.floor(man / 1e4) && `${Math.floor(man / 1e4).toLocaleString()}억`, man % 1e4 && `${(man % 1e4).toLocaleString()}만`].filter(Boolean);
  return `${v < 0 ? '-' : ''}${parts.join(' ') || '0'}원`;
}

export function shiftYm(ym: string, by: number): string {
  const n = Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1 + by;
  return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`;
}
export const daysIn = (ym: string): number => new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0).getDate();
const isWeekday = (ym: string, day: number): boolean =>
  ![0, 6].includes(new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1, day).getDay());

export interface Split {
  cur: SalesInvoice[]; // 고른 달(이번 달이면 오늘까지)
  prev: SalesInvoice[]; // 지난달 같은 날까지(지난 달을 보면 한 달 전체)
  prevAll: SalesInvoice[];
  cut: number; // 고른 달에서 센 마지막 날
  isNow: boolean;
  hasPrev: boolean; // 비교할 지난달 기록이 있나
  future: number; // 발행일이 오늘 뒤라 아직 안 센 명세서
}

export function split(d: SalesMonth): Split {
  const isNow = d.today.startsWith(d.ym);
  const cut = isNow ? dayOf(d.today) : daysIn(d.ym);
  const mine = d.invoices.filter((v) => v.date.startsWith(d.ym));
  const cur = mine.filter((v) => dayOf(v.date) <= cut);
  const prevAll = d.invoices.filter((v) => v.date.startsWith(shiftYm(d.ym, -1)));
  const prev = isNow ? prevAll.filter((v) => dayOf(v.date) <= cut) : prevAll;
  return { cur, prev, prevAll, cut, isNow, hasPrev: prevAll.length > 0, future: mine.length - cur.length };
}

/** 이대로면 월말 예상 = 지금까지 + 평일 하루 평균 × 남은 평일. 이번 달이고 평일 3일은 지나야. */
export function forecast(ym: string, s: Split): number | null {
  if (!s.isNow) return null;
  let done = 0;
  let left = 0;
  for (let i = 1; i <= daysIn(ym); i++) if (isWeekday(ym, i)) i <= s.cut ? done++ : left++;
  return done >= 3 && left > 0 ? sum(s.cur) * (1 + left / done) : null;
}

export const monthOf = (d: string): number => Number(d.slice(5, 7));
export interface YearSplit {
  cur: SalesInvoice[]; // 고른 해(올해면 오늘까지)
  prev: SalesInvoice[]; // 지난해 전부
  first: number; // 이 해에 기록이 있는 첫 달
  last: number; // 마지막 달(올해면 이번 달)
  done: number; // 끝까지 지난 마지막 달 — 평균·가장 적은 달은 여기까지만 본다
  prevFirst: number; // 지난해 기록이 시작된 달
  from: string; // 지난해와 견줄 수 있는 기간(월-일)
  to: string;
  isNow: boolean;
  future: number;
}
export function splitYear(d: SalesYear): YearSplit {
  const mine = d.invoices.filter((v) => v.date.startsWith(`${d.year}-`));
  const cur = mine.filter((v) => v.date <= d.today);
  const prev = d.invoices.filter((v) => v.date.startsWith(`${d.year - 1}-`));
  const isNow = d.today.startsWith(`${d.year}-`);
  const last = isNow ? monthOf(d.today) : 12;
  const beganIn = (y: number) => (d.firstYm.startsWith(`${y}-`) ? monthOf(d.firstYm) : 1);
  return {
    cur,
    prev,
    first: beganIn(d.year),
    last,
    done: isNow && dayOf(d.today) < daysIn(d.today.slice(0, 7)) ? last - 1 : last,
    prevFirst: beganIn(d.year - 1),
    from: d.firstYm.startsWith(`${d.year - 1}-`) && prev.length ? prev[0].date.slice(5) : '01-01',
    to: isNow ? d.today.slice(5) : '12-31',
    isNow,
    future: mine.length - cur.length,
  };
}
/** 지난해와 견준 차이 — 두 해 모두 기록이 있는 기간끼리만. 견줄 게 없으면 null. */
export function yearDiff(y: YearSplit, cur: SalesInvoice[], prev: SalesInvoice[]): number | null {
  const same = (v: SalesInvoice) => v.date.slice(5) >= y.from && v.date.slice(5) <= y.to;
  return y.prev.some(same) ? sum(cur.filter(same)) - sum(prev.filter(same)) : null;
}
/** 1~12월 합계 */
export function byMonth(a: SalesInvoice[]): number[] {
  const m = new Array<number>(12).fill(0);
  a.forEach((v) => (m[monthOf(v.date) - 1] += v.revenue));
  return m;
}
/** 그 품목 줄만 남긴 명세서 — revenue 는 그 줄들의 합 */
export const onlyLines = (a: SalesInvoice[], of: (l: SalesLine) => boolean): SalesInvoice[] =>
  a.filter((v) => v.lines.some(of)).map((v) => {
    const lines = v.lines.filter(of);
    return { ...v, lines, revenue: lines.reduce((t, l) => t + l.amount, 0) };
  });

export interface DayCell {
  day: number;
  revenue: number;
  count: number;
}
/** 달력 — 일요일부터 한 주씩. 달 밖의 칸은 null. */
export function calendar(ym: string, a: SalesInvoice[]): (DayCell | null)[][] {
  const cells: (DayCell | null)[] = new Array(new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1, 1).getDay()).fill(null);
  for (let day = 1; day <= daysIn(ym); day++) {
    const v = a.filter((x) => dayOf(x.date) === day);
    cells.push({ day, revenue: sum(v), count: v.length });
  }
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
}

export interface ClientRow {
  name: string;
  now: number;
  before: number;
  diff: number;
  count: number; // 이 달 명세서 건수
}
export function clientRows(s: Split, names: string[]): ClientRow[] {
  const m = new Map<string, ClientRow>();
  const at = (name: string) => {
    let r = m.get(name);
    if (!r) m.set(name, (r = { name, now: 0, before: 0, diff: 0, count: 0 }));
    return r;
  };
  names.forEach(at);
  s.cur.forEach((v) => {
    const r = at(v.client);
    r.now += v.revenue;
    r.count++;
  });
  s.prev.forEach((v) => (at(v.client).before += v.revenue));
  return [...m.values()].map((r) => ({ ...r, diff: r.now - r.before })).sort((a, b) => b.now - a.now || b.before - a.before);
}

/** 매출이 변한 가장 큰 이유 — 건수 때문인지, 건당 금액 때문인지. */
export function reason(cur: SalesInvoice[], prev: SalesInvoice[], hasPrev: boolean): string {
  if (!hasPrev) return '비교할 지난달 기록이 아직 없어요';
  if (!cur.length && !prev.length) return '두 달 모두 이맘때까지 명세서가 없어요';
  if (!prev.length) return '지난달 이맘때는 없다가 이번에 주문했어요';
  if (!cur.length) return '이 달에는 명세서가 없어요';
  const a = sum(cur) / cur.length;
  const b = sum(prev) / prev.length;
  const byCount = ((cur.length - prev.length) * (a + b)) / 2;
  const byPrice = ((a - b) * (cur.length + prev.length)) / 2;
  if (sum(cur) === sum(prev)) return '지난달 이맘때와 같아요';
  return Math.abs(byCount) > Math.abs(byPrice)
    ? `주로 명세서 건수가 ${byCount >= 0 ? '늘어서' : '줄어서'}예요`
    : `주로 건당 금액이 ${byPrice >= 0 ? '커져서' : '작아져서'}예요`;
}

const LEAD = [...'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'];
const VOWEL = 'ㅏ ㅐ ㅑ ㅒ ㅓ ㅔ ㅕ ㅖ ㅗ ㅗㅏ ㅗㅐ ㅗㅣ ㅛ ㅜ ㅜㅓ ㅜㅔ ㅜㅣ ㅠ ㅡ ㅡㅣ ㅣ'.split(' ');
const TAIL = ' ㄱ ㄲ ㄱㅅ ㄴ ㄴㅈ ㄴㅎ ㄷ ㄹ ㄹㄱ ㄹㅁ ㄹㅂ ㄹㅅ ㄹㅌ ㄹㅍ ㄹㅎ ㅁ ㅂ ㅂㅅ ㅅ ㅆ ㅇ ㅈ ㅊ ㅋ ㅌ ㅍ ㅎ'.split(' ');
/** 한글을 자판 치는 순서대로 푼다: '디자' → 'ㄷㅣㅈㅏ' */
export const keys = (t: string): string =>
  t.normalize('NFC').toLowerCase().replace(/[가-힣]/g, (c) => {
    const n = c.charCodeAt(0) - 0xac00;
    return LEAD[Math.floor(n / 588)] + VOWEL[Math.floor(n / 28) % 21] + TAIL[n % 28];
  });
/** 찾기 — '디자인'을 치는 도중의 '딪'·'디ㅈ'·'디장'에도 결과가 끊기지 않게 자모로 비교한다. */
export const matches = (text: string, q: string): boolean => keys(text).includes(keys(q.trim()));

/** 거래처 상세에 쓰는 이름 — 잔넬은 '갈바 에폭시'처럼 소재+형식, 나머지는 묶음 이름. */
export const lineLabel = (l: SalesLine): string => (l.material && l.form ? `${l.material} ${l.form}` : l.group);

/** 묶음마다 명세서 몇 건인지 — 한 명세서에 같은 품목이 여러 줄이어도 1건. */
export function countBy(a: SalesInvoice[], key: (l: SalesLine, v: SalesInvoice) => string | null): Map<string, number> {
  const m = new Map<string, number>();
  a.forEach((v) => new Set(v.lines.map((l) => key(l, v))).forEach((k) => k && m.set(k, (m.get(k) || 0) + 1)));
  return m;
}

export function amountBy(a: SalesInvoice[], key: (l: SalesLine, v: SalesInvoice) => string | null): [string, number][] {
  const m = new Map<string, number>();
  a.forEach((v) =>
    v.lines.forEach((l) => {
      const k = key(l, v);
      if (k) m.set(k, (m.get(k) || 0) + l.amount);
    }),
  );
  return [...m].sort((x, y) => y[1] - x[1]);
}
