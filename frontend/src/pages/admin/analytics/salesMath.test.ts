import { describe, expect, it } from 'vitest';
import type { SalesInvoice, SalesMonth, SalesYear } from '../autoquote/annot/api';
import { byMonth, onlyLines, splitYear, yearDiff, calendar, clientRows, countBy, eok, forecast, matches, reason, shiftYm, split, sum } from './salesMath';

const inv = (date: string, client: string, revenue: number): SalesInvoice => ({
  orderId: Number(date.replace(/-/g, '')), orderNumber: date, date, client, revenue, lines: [],
});
const month = (ym: string, today: string, invoices: SalesInvoice[]): SalesMonth => ({
  updatedAt: '', refreshMinutes: 30, ym, today, firstYm: '2026-11', months: [], years: [], invoices, clients: [],
});

describe('매출분석 계산', () => {
  it('한글을 치는 도중에도 찾기 결과가 끊기지 않음', () => {
    for (const q of ['', 'ㄷ', '디', '딪', '디ㅈ', '디자', '디장', '디자이', '디자인', '디자인ㅍ', '디자인페', '디자인펜 ']) expect(matches('(주)디자인펜', q)).toBe(true);
    expect(matches('과천 닭집 ABC', '고')).toBe(true);
    expect(matches('과천 닭집 ABC', '닭')).toBe(true);
    expect(matches('과천 닭집 ABC', 'abc')).toBe(true);
    expect(matches('디자인펜', '디지')).toBe(false);
  });
  const list = [inv('2026-11-10', '가', 100), inv('2026-11-20', '가', 50), inv('2026-12-02', '가', 300), inv('2026-12-15', '나', -40), inv('2026-12-30', '나', 999)];
  it('이번 달은 오늘까지, 지난달은 같은 날까지만 비교', () => {
    const s = split(month('2026-12', '2026-12-15', list));
    expect([sum(s.cur), sum(s.prev), sum(s.prevAll), s.future]).toEqual([260, 100, 150, 1]);
    expect(clientRows(s, ['다'])).toEqual([
      { name: '가', now: 300, before: 100, diff: 200, count: 1 },
      { name: '다', now: 0, before: 0, diff: 0, count: 0 },
      { name: '나', now: -40, before: 0, diff: -40, count: 1 },
    ]);
  });
  it('지난 달을 보면 한 달 전체, 월말 예상 없음', () => {
    const s = split(month('2026-11', '2026-12-15', list));
    expect([sum(s.cur), s.cut, s.hasPrev, forecast('2026-11', s)]).toEqual([150, 30, false, null]);
  });
  it('월말 예상 = 평일 하루 평균 × 남은 평일', () => {
    const s = split(month('2026-12', '2026-12-15', list)); // 12월 평일 23일 중 11일 지남
    expect(forecast('2026-12', s)).toBeCloseTo((260 / 11) * 23);
  });
  it('달력 — 2026-12-01 은 화요일, 날마다 합계', () => {
    const w = calendar('2026-12', list.filter((v) => v.date.startsWith('2026-12')));
    expect(w.length).toBe(5);
    expect(w[0].slice(0, 4)).toEqual([null, null, { day: 1, revenue: 0, count: 0 }, { day: 2, revenue: 300, count: 1 }]);
    expect(w[4].slice(4)).toEqual([{ day: 31, revenue: 0, count: 0 }, null, null]);
  });
  it('억 단위 금액', () => expect([eok(1_234_567_890), eok(300_000_000), eok(55_770_000), eok(99_999_999)]).toEqual(['12억 3,457만원', '3억원', '5,577만원', '1억원']));
  it('품목별 건수 — 한 명세서에 같은 품목이 두 줄이어도 1건', () => {
    const line = (group: string) => ({ group, amount: 10 }) as SalesInvoice['lines'][number];
    const a = [{ ...inv('2026-12-01', '가', 30), lines: [line('잔넬'), line('잔넬'), line('LED')] }, { ...inv('2026-12-02', '나', 10), lines: [line('잔넬')] }];
    expect([...countBy(a, (l) => l.group)]).toEqual([['잔넬', 2], ['LED', 1]]);
  });
  it('해 넘어가는 달', () => expect([shiftYm('2027-01', -1), shiftYm('2026-12', 1)]).toEqual(['2026-12', '2027-01']));
  const yr = (year: number, today: string, firstYm: string, invoices: SalesInvoice[]): SalesYear => ({
    updatedAt: '', refreshMinutes: 30, year, today, firstYm, invoices, clients: [],
  });
  it('년도별 — 지난해와는 두 해 모두 기록이 있는 기간끼리만', () => {
    const a = [inv('2026-11-10', '가', 100), inv('2026-12-20', '가', 70), inv('2027-01-05', '가', 900), inv('2027-11-09', '가', 5), inv('2027-11-15', '가', 130), inv('2027-12-31', '가', 40)];
    const y = splitYear(yr(2027, '2027-12-10', '2026-11', a));
    expect([y.first, y.last, y.done, y.prevFirst, y.from, y.to, y.future]).toEqual([1, 12, 11, 11, '11-10', '12-10', 1]);
    expect(sum(y.cur)).toBe(1035);
    expect(yearDiff(y, y.cur, y.prev)).toBe(30); // 11/10~12/10 끼리: 130 - 100
    expect(byMonth(y.cur)).toEqual([900, 0, 0, 0, 0, 0, 0, 0, 0, 0, 135, 0]);
  });
  it('년도별 — 기록 첫 해는 비교 없음, 지난 해는 12월까지', () => {
    const y = splitYear(yr(2026, '2027-03-01', '2026-11', [inv('2026-11-10', '가', 100)]));
    expect([y.first, y.last, y.done, y.isNow, yearDiff(y, y.cur, y.prev)]).toEqual([11, 12, 12, false, null]);
    expect(splitYear(yr(2027, '2027-02-28', '2026-11', [])).done).toBe(2); // 말일이면 그달도 끝난 것
  });
  it('품목 줄만 남기기', () => {
    const line = (group: string, amount: number) => ({ group, amount }) as SalesInvoice['lines'][number];
    const a = onlyLines([{ ...inv('2026-12-01', '가', 30), lines: [line('잔넬', 20), line('LED', 10)] }, inv('2026-12-02', '나', 5)], (l) => l.group === '잔넬');
    expect(a.map((v) => [v.revenue, v.lines.length])).toEqual([[20, 1]]);
  });
  it('변한 이유 — 건수 / 건당 금액', () => {
    const v = (n: number, each: number) => Array.from({ length: n }, () => inv('2026-12-01', '가', each));
    expect(reason(v(2, 100), v(6, 100), true)).toContain('건수가 줄어서');
    expect(reason(v(4, 300), v(4, 100), true)).toContain('금액이 커져서');
  });
});
