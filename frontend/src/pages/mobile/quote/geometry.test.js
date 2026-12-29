import { describe, expect, it } from 'vitest';
import { addPoint, fitView, hitStroke, strokeInBox, keepInSight, matrix, pageSize, pinchView, shownSize, toPage } from './geometry.js';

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
