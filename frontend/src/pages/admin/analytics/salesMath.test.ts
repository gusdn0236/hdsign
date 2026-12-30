import { describe, expect, it } from 'vitest';
import type { SalesInvoice, SalesMonth } from '../autoquote/annot/api';
import { calendar, clientRows, countBy, eok, forecast, matches, reason, shiftYm, split, sum } from './salesMath';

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
  it('변한 이유 — 건수 / 건당 금액', () => {
    const v = (n: number, each: number) => Array.from({ length: n }, () => inv('2026-12-01', '가', each));
    expect(reason(v(2, 100), v(6, 100), true)).toContain('건수가 줄어서');
    expect(reason(v(4, 300), v(4, 100), true)).toContain('금액이 커져서');
  });
});
