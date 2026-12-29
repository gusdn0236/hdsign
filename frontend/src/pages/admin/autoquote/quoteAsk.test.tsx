import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import * as api from './annot/api';
import AutoQuote from './AutoQuote';

vi.mock('../../../context/AuthContext.jsx', () => ({ useAuth: () => ({ token: 't' }) }));
vi.mock('react-pdf', () => ({ pdfjs: { GlobalWorkerOptions: {} }, Document: () => null, Page: () => null }));

it('[견적요청] → 예 를 눌러야 이 PC 이름으로 요청되고, 다시 눌러 취소할 수 있다', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.setItem('hdsign_statement_editor_name', '김종임');
  let note = { quoteRequested: false, quoteRequestedBy: null as string | null };
  const puts: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (u: string, o?: RequestInit) => {
    const url = decodeURIComponent(String(u));
    if (!url.includes('/quote-notes/')) return new Response('{}', { status: 200 });
    if (o?.method === 'PUT') {
      puts.push(url.split('/quote-notes/')[1]);
      const on = url.includes('on=true');
      note = { quoteRequested: on, quoteRequestedBy: on ? '김종임' : null };
    }
    return new Response(JSON.stringify(note), { status: 200 });
  }));
  vi.spyOn(api, 'getOrder').mockResolvedValue({ id: 1, orderNumber: '주문-1', title: 'x', hasEstimate: false } as never);
  vi.spyOn(api, 'getEstimate').mockResolvedValue(null as never);
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  await act(async () => root.render(<MemoryRouter><AutoQuote orderId={1} /></MemoryRouter>));
  await wait();
  const btn = () => [...document.querySelectorAll('button')].find((b) => /견적요청/.test(b.textContent || ''))!;
  expect(btn().textContent).toBe('견적요청');
  const say = async (label: string) => {
    await act(async () => btn().click());
    await wait();
    expect(document.body.textContent).toContain(puts.length ? '견적요청을 취소할까요?' : '사장님께 견적작성을 요청해둘까요?');
    await act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === label)!.click());
    await wait();
  };
  expect(document.body.textContent).not.toContain('확인요청');
  await say('아니오');
  expect(puts).toEqual([]);
  await say('예');
  expect(btn().textContent).toContain('견적요청 중');
  await say('예');
  expect(btn().textContent).toBe('견적요청');
  expect(puts).toEqual(['주문-1/request?on=true&by=김종임', '주문-1/request?on=false&by=김종임']);
  await act(async () => root.unmount());
});
