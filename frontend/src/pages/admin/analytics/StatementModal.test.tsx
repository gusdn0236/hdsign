import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import * as api from '../autoquote/annot/api';
import StatementModal from './StatementModal';

vi.mock('../../../context/AuthContext.jsx', () => ({ useAuth: () => ({ token: 't' }) }));
vi.mock('react-pdf', () => ({ pdfjs: { GlobalWorkerOptions: {} }, Document: () => null, Page: () => null }));

it('매출분석에서 연 명세서는 보기 전용 — 고치기·저장 버튼이 없고 닫아도 저장하지 않음', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_u: string, o?: RequestInit) => {
    calls.push(o?.method || 'GET');
    return new Response('{}', { status: 200 });
  }));
  vi.spyOn(api, 'getOrder').mockResolvedValue({ id: 1, orderNumber: '주문-1', title: 'x', hasEstimate: true } as never);
  vi.spyOn(api, 'getEstimate').mockResolvedValue({ estimate: { grid: [{ 품목코드: '갈바', 품목: '간판', 수량: '1', 단가: '1000' }] } } as never);
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root.render(<MemoryRouter><StatementModal orderId={1} onOpenOrder={() => {}} onClose={() => {}} /></MemoryRouter>));
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  const text = document.body.textContent || '';
  expect([...document.querySelectorAll('input')].some((i) => i.value === '간판')).toBe(true);
  expect(document.querySelector('.aq-tbl')?.hasAttribute('inert')).toBe(true);
  expect(text).toContain('공유하기');
  for (const w of ['임시저장', '확인요청', '이지폼 새로 작성', '이지폼에 적용하기', '계산기', '글자AI']) expect(text).not.toContain(w);
  await act(async () => root.unmount());
  expect(calls.filter((m) => m !== 'GET')).toEqual([]);
});
