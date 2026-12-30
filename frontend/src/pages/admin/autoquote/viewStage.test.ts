import { expect, it, vi } from 'vitest';

vi.mock('react-pdf', () => ({ pdfjs: {} }));
import { shareCols } from './viewStage';

it('폭이 남으면 다른 칸은 글자만큼, 나머지는 품목 칸', () => {
  expect(shareCols([60, 100, 70, 30, 60, 70], 500)).toEqual([60, 210, 70, 30, 60, 70]);
});

it('모자라면 숫자 칸과 짧은 칸은 한 줄을 지키고 긴 품목만 줄어든다', () => {
  const w = shareCols([60, 400, 70, 30, 60, 70], 440);
  expect(w).toEqual([60, 150, 70, 30, 60, 70]);
  expect(w.reduce((a, b) => a + b)).toBe(440);
});
