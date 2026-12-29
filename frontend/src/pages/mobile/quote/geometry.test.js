import { describe, expect, it } from 'vitest';
import { Smoother, addPoint, fitView, hitStroke, strokeInBox, keepInSight, matrix, pageSize, pinchView, polish, shownSize, toPage } from './geometry.js';

const size = pageSize(842, 595);
const stage = { w: 390, h: 620 };
const toScreen = (view, x, y) => {
    const [a, b, c, d, e, f] = matrix(view, size);
    return { x: a * x + c * y + e, y: b * x + d * y + f };
};

describe.each([0, 90, 180, 270])('손글씨 좌표 (회전 %i)', (rot) => {
    const fit = fitView(stage, size, rot);

    it('확대·이동한 뒤에도 손가락 자리와 그려지는 자리가 같다', () => {
        let view = pinchView(fit, { x: 100, y: 200 }, { x: 143.5, y: 170.2 }, 6.37, fit.k);
        view = keepInSight(view, stage, size);
        for (const [sx, sy] of [[0, 0], [195.3, 311.7], [389, 619]]) {
            const p = toPage(view, size, sx, sy);
            const back = toScreen(view, p.x, p.y);
            expect(back.x).toBeCloseTo(sx, 6);
            expect(back.y).toBeCloseTo(sy, 6);
        }
    });

    it('두 손가락으로 잡은 지점이 손가락을 따라온다', () => {
        const before = toPage(fit, size, 120, 300);
        const view = pinchView(fit, { x: 120, y: 300 }, { x: 180, y: 260 }, 3, fit.k);
        const after = toPage(view, size, 180, 260);
        expect(after.x).toBeCloseTo(before.x, 6);
        expect(after.y).toBeCloseTo(before.y, 6);
    });

    it('처음엔 지시서 전체가 화면 안에 들어온다', () => {
        const s = shownSize(size, fit);
        expect(fit.tx).toBeGreaterThanOrEqual(7.9);
        expect(fit.ty).toBeGreaterThanOrEqual(7.9);
        expect(fit.tx + s.w).toBeLessThanOrEqual(stage.w - 7.9);
        expect(fit.ty + s.h).toBeLessThanOrEqual(stage.h - 7.9);
    });
});

it('최대·최소 배율을 넘지 않는다', () => {
    const fit = fitView(stage, size, 0);
    const c = { x: 0, y: 0 };
    expect(pinchView(fit, c, c, 100, fit.k).k).toBeCloseTo(fit.k * 10);
    expect(pinchView(fit, c, c, 0.1, fit.k).k).toBeCloseTo(fit.k);
});

it('지우개는 획 가까이에서만 지운다', () => {
    const line = { c: '#000', w: 4, p: [] };
    expect(addPoint(line, { x: 0, y: 0 }, 1)).toBe(true);
    expect(addPoint(line, { x: 0.2, y: 0 }, 1)).toBe(false);
    addPoint(line, { x: 100, y: 0 }, 1);
    expect(hitStroke(line, 50, 9, 8)).toBe(true);
    expect(hitStroke(line, 50, 20, 8)).toBe(false);
    expect(hitStroke({ c: '#000', w: 4, p: [10, 10] }, 12, 10, 1)).toBe(true);
});

describe('strokeInBox', () => {
    it('화면에 걸친 획만 그린다(굵기 포함)', () => {
        const s = { c: '#111827', w: 10, p: [100, 100, 200, 150] };
        expect(strokeInBox(s, [150, 0, 300, 300])).toBe(true);
        expect(strokeInBox(s, [204, 0, 300, 300])).toBe(true);
        expect(strokeInBox(s, [220, 0, 300, 300])).toBe(false);
        expect(strokeInBox(s, [0, 160, 300, 300])).toBe(false);
    });
});

describe('Smoother', () => {
    const run = (points, pressure = 0) => {
        const s = new Smoother({ ...points[0], t: 0, pressure }, 4);
        return { s, out: points.slice(1).map((p, i) => ({ ...s.next({ ...p, t: (i + 1) * 8, pressure }), size: s.size })) };
    };

    it('천천히 쓸 때 떨림을 줄인다', () => {
        const { out } = run(Array.from({ length: 60 }, (_, i) => ({ x: i, y: i % 2 ? 1 : -1 })));
        expect(Math.max(...out.slice(10).map((p) => Math.abs(p.y)))).toBeLessThan(0.5);
    });

    it('빨리 그어도 손가락을 바짝 따라간다', () => {
        const { out } = run(Array.from({ length: 40 }, (_, i) => ({ x: i * 12, y: 0 })));
        expect(39 * 12 - out.at(-1).x).toBeLessThan(6);
    });

    it('빠르면 가늘게, 세게 누르면 굵게', () => {
        const slow = run(Array.from({ length: 40 }, (_, i) => ({ x: i * 2, y: 0 }))).s.size;
        const fast = run(Array.from({ length: 40 }, (_, i) => ({ x: i * 14, y: 0 }))).s.size;
        expect(slow).toBeGreaterThan(fast + 20);
        const hard = run(Array.from({ length: 40 }, (_, i) => ({ x: i * 4, y: 0 })), 0.8).s.size;
        const soft = run(Array.from({ length: 40 }, (_, i) => ({ x: i * 4, y: 0 })), 0.2).s.size;
        expect(hard).toBeGreaterThan(soft + 30);
    });
});

it('다듬어도 처음·끝·모서리는 제자리, 많이 옮기지 않는다', () => {
    const p = [];
    for (let i = 0; i <= 20; i += 1) p.push(i * 4, i % 2);
    for (let i = 1; i <= 20; i += 1) p.push(80 + (i % 2), i * 4);
    const s = { c: '#000', w: 4, p, f: p.filter((_, i) => i % 2).map(() => 100) };
    const d = polish(s, 1);
    expect(d.p).toHaveLength(p.length);
    expect(d.f).toHaveLength(p.length / 2);
    expect([d.p[0], d.p[1], d.p[40], d.p[41], d.p.at(-2), d.p.at(-1)]).toEqual([0, 0, 80, 0, 80, 80]);
    d.p.forEach((v, i) => expect(Math.abs(v - p[i])).toBeLessThanOrEqual(2.05));
    expect(d.f[0]).toBeLessThan(d.f[10]);
});
