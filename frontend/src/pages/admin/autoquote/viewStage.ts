import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { pdfjs } from 'react-pdf';
import type { PDFDocumentProxy } from 'pdfjs-dist';

// 명세서 '보기 전용' 화면(매출분석·모바일 관리자모드)의 배치와 지시서 그림.
// PC 작성 화면은 가로 7200px 그림을 통째로 만든 뒤 보여줘서 태블릿에선 한참 걸렸다(사용자 2026-12-30).
// 보기에서는 작은 미리보기 → 화면 크기에 맞는 그림 → 확대했을 때만 더 큰 그림 순서로 바꿔 끼운다.

export const isTouch = () => !!window.matchMedia?.('(pointer: coarse)').matches;

const MAX_ZOOM = 10;

/** 화면 배치 — 터치 기기는 든 방향대로(세로=위 지시서·아래 명세서, 가로=나란히). [가로로 보기]만 눕힌다. */
export function useViewLayout(on: boolean) {
  const [touch] = useState(() => on && isTouch());
  const [box, setBox] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  const [lay, setLay] = useState(false); // 세로로 든 채 가로로 보기
  useEffect(() => {
    if (!on) return;
    const f = () => setBox({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', f);
    return () => window.removeEventListener('resize', f);
  }, [on]);
  const portrait = box.h > box.w;
  useEffect(() => {
    if (!portrait) setLay(false); // 돌렸다 다시 세우면 세로로 보기부터
  }, [portrait]);
  const turned = touch && portrait && lay;
  const stack = on && (touch ? portrait && !turned : box.w <= 760);
  const wide = turned ? box.h : box.w;
  const side = Math.max(340, Math.round(wide * 0.46));
  const slim = stack ? wide <= 760 : touch && side < 500; // 칸이 좁으면 품목코드·규격은 품목 위에 작게
  const cls = !on ? '' : ` aq-view${touch ? ' aq-touch' : ''}${stack ? ' aq-stack' : ''}${turned ? ' aq-turned' : ''}${slim ? ' aq-slim' : ''}`;
  return {
    touch, turned, slim, cls,
    canTurn: touch && portrait,
    toggle: () => setLay((v) => !v),
    rootStyle: turned ? { width: box.h, height: box.w } : undefined,
    sideStyle: touch && !stack ? { flex: `0 0 ${side}px` } : undefined,
  };
}

/** 지시서 1쪽을 가로 width px 그림으로. 돌려주는 주소는 다 쓰면 revoke. */
async function drawPage(pdf: PDFDocumentProxy, width: number, maxPixels: number): Promise<{ url: string; width: number }> {
  const page = await pdf.getPage(1);
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(width / base.width, Math.sqrt(maxPixels / (base.width * base.height)));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2d context');
  await page.render({ canvasContext: ctx, viewport, canvas }).promise;
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.92));
  const w = canvas.width;
  canvas.width = 0; // 태블릿 메모리 바로 돌려주기
  if (!blob) throw new Error('지시서 그림을 만들지 못했어요');
  return { url: URL.createObjectURL(blob), width: w };
}

const decoded = async (url: string) => {
  const im = new Image();
  im.src = url;
  await im.decode?.().catch(() => {});
};

/** 보기용 지시서 그림. pdf = 이미 열려 있는 지시서(있으면 다시 받지 않는다). */
export function useViewSheet(on: boolean, zoom: number, shownWidth: number, setSrc: (url: string) => void) {
  const pdf = useRef<PDFDocumentProxy | null>(null);
  const own = useRef<{ destroy: () => Promise<void> } | null>(null);
  const cur = useRef<{ url: string; width: number } | null>(null);
  const alive = useRef(true);
  const busy = useRef(false);
  const maxed = useRef(Infinity); // 픽셀 한도 때문에 더 못 키우는 폭
  const [ready, setReady] = useState(0); // 새 그림이 들어온 횟수 — 그새 더 확대했으면 한 번 더
  const [limits] = useState(() => (isTouch() ? { first: 2000, width: 5000, pixels: 16e6 } : { first: 3000, width: 7200, pixels: 74e6 }));

  const draw = useCallback(async (width: number) => {
    if (!pdf.current || busy.current) return;
    busy.current = true;
    try {
      const next = await drawPage(pdf.current, width, limits.pixels);
      await decoded(next.url); // 다 풀린 다음 바꿔 끼워야 깜박이지 않는다
      if (!alive.current) return URL.revokeObjectURL(next.url);
      const old = cur.current;
      cur.current = next;
      setSrc(next.url);
      if (old) setTimeout(() => URL.revokeObjectURL(old.url), 1000);
      setReady((n) => n + 1);
    } finally {
      busy.current = false;
    }
  }, [limits, setSrc]);

  const open = useCallback(async (from: string | PDFDocumentProxy) => {
    if (typeof from === 'string') {
      const task = pdfjs.getDocument(from);
      own.current = task;
      pdf.current = await task.promise;
    } else {
      pdf.current = from;
    }
    if (alive.current) await draw(limits.first);
  }, [draw, limits]);

  useEffect(() => {
    if (!on || !ready || zoom <= 1.2 || !shownWidth || !cur.current) return;
    const want = Math.min(limits.width, shownWidth * zoom * (window.devicePixelRatio || 1));
    if (want <= cur.current.width * 1.15 || cur.current.width >= maxed.current) return;
    const t = setTimeout(() => {
      const target = Math.min(limits.width, want * 1.3);
      void draw(target).then(() => { if (cur.current && cur.current.width < target * 0.98) maxed.current = cur.current.width; }).catch(() => {});
    }, 250);
    return () => clearTimeout(t);
  }, [on, ready, zoom, shownWidth, limits, draw]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (cur.current) URL.revokeObjectURL(cur.current.url);
      void own.current?.destroy().catch(() => {});
    };
  }, []);
  return open;
}

/** 그림 크기에 상관없이 칸에 꽉 차는 표시 폭 — 작은 미리보기에서 선명한 그림으로 바뀌어도 크기가 그대로다. */
export function useFitWidth(on: boolean, touch: boolean, wrap: RefObject<HTMLElement | null>, ratio: number): number | undefined {
  const [w, setW] = useState<number>();
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!on || !ratio || !el) return;
    const fit = () => {
      const h = touch ? el.clientHeight - 20 : Math.min(el.clientHeight - 20, window.innerHeight - 150);
      setW(Math.max(40, Math.floor(Math.min(el.clientWidth - 10, h * ratio))));
    };
    fit();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit); // 구형 기기엔 없다
    ro?.observe(el);
    window.addEventListener('resize', fit);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', fit);
    };
  }, [on, touch, wrap, ratio]);
  return w;
}

/** 손가락 — 두 손가락 확대, 한 손가락 이동, 두 번 톡 = 확대/원래대로. 움직이는 동안은 그림만 옮기고 끝나면 상태에 적는다. */
export function useViewTouch(
  on: boolean, turned: boolean,
  wrap: RefObject<HTMLElement | null>, stage: RefObject<HTMLElement | null>,
  zoom: number, pan: { x: number; y: number },
  commit: (zoom: number, pan: { x: number; y: number }) => void,
) {
  const now = useRef({ zoom, pan, commit });
  now.current = { zoom, pan, commit };
  useEffect(() => {
    const el = wrap.current;
    if (!on || !el) return;
    let v = { z: 1, x: 0, y: 0 };
    let last: { x: number; y: number; d: number; n: number } | null = null;
    let moved = false;
    let tapAt = 0;
    const read = (ts: TouchList) => {
      const r = el.getBoundingClientRect();
      const p = [...ts].slice(0, 2).map((t) => (turned ? { x: t.clientY - r.top, y: r.right - t.clientX } : { x: t.clientX - r.left, y: t.clientY - r.top }));
      const b = p[1] || p[0];
      return { x: (p[0].x + b.x) / 2, y: (p[0].y + b.y) / 2, d: Math.hypot(p[0].x - b.x, p[0].y - b.y), n: p.length };
    };
    const place = (z: number, x: number, y: number) => {
      const s = stage.current;
      if (!s) return;
      z = Math.max(1, Math.min(MAX_ZOOM, z));
      // 지시서가 칸 밖으로 달아나지 않게
      const hold = (at: number, off: number, size: number, room: number) =>
        size * z <= room ? (room - size * z) / 2 - off : Math.min(-off, Math.max(room - size * z - off, at));
      v = z === 1 ? { z, x: 0, y: 0 } : { z, x: hold(x, s.offsetLeft, s.offsetWidth, el.clientWidth), y: hold(y, s.offsetTop, s.offsetHeight, el.clientHeight) };
      s.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.z})`;
    };
    const zoomAt = (z: number, from: { x: number; y: number }, to: { x: number; y: number }) => {
      const s = stage.current;
      if (!s) return;
      z = Math.max(1, Math.min(MAX_ZOOM, z));
      const cx = (from.x - s.offsetLeft - v.x) / v.z;
      const cy = (from.y - s.offsetTop - v.y) / v.z;
      place(z, to.x - s.offsetLeft - cx * z, to.y - s.offsetTop - cy * z);
    };
    const start = (e: TouchEvent) => {
      if ((e.target as Element).closest('button')) return;
      if (!last) {
        v = { z: now.current.zoom, ...now.current.pan };
        moved = false;
      }
      last = read(e.touches);
      if (last.n > 1) moved = true;
    };
    const move = (e: TouchEvent) => {
      if (!last) return;
      e.preventDefault();
      const p = read(e.touches);
      if (!moved && Math.hypot(p.x - last.x, p.y - last.y) < 6) return;
      moved = true;
      if (p.n === last.n) zoomAt(p.n > 1 && last.d > 0 ? v.z * (p.d / last.d) : v.z, last, p);
      last = p;
    };
    const end = (e: TouchEvent) => {
      if (!last) return;
      if (e.touches.length) {
        last = read(e.touches);
        return;
      }
      const at = last;
      last = null;
      if (!moved) {
        if (e.timeStamp - tapAt > 300) {
          tapAt = e.timeStamp;
          return;
        }
        tapAt = 0;
        zoomAt(v.z > 1 ? 1 : 2.5, at, at);
      }
      if (e.cancelable) e.preventDefault(); // 뒤따르는 가짜 마우스 이벤트 막기
      now.current.commit(v.z, { x: v.x, y: v.y });
    };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
    };
  }, [on, turned, wrap, stage]);
}

/** 칸 폭 나누기 — 필요한 만큼(needs) 주고 남는 폭은 품목(1번)에. 모자라면 숫자 칸(3~5)은 지키고 나머지 칸이 좁은 칸부터 채워 나눈다. */
export function shareCols(needs: number[], room: number): number[] {
  const out = [...needs];
  const over = needs.reduce((a, b) => a + b, 0) - room;
  if (over <= 0) {
    out[1] -= over;
    return out;
  }
  let left = room - needs[3] - needs[4] - needs[5];
  const text = [0, 1, 2].filter((i) => needs[i] > 0).sort((a, b) => needs[a] - needs[b]);
  text.forEach((i, k) => {
    out[i] = Math.max(0, Math.min(needs[i], Math.floor(left / (text.length - k))));
    left -= out[i];
  });
  return out;
}

const HEADS = ['품목코드', '품목', '규격', '수량', '단가', '공급가액'];
const NO_COL = 24; // 번호 동그라미 칸

/** 보기 전용 표의 칸 폭 — 글자가 두 줄이 되지 않게 그때그때 품목 칸에서 덜어 맞춘다(사용자 2026-12-30). rows = 칸 순서대로의 글자. */
export function useFitCols(on: boolean, slim: boolean, wrap: RefObject<HTMLElement | null>, rows: string[][]): number[] | null {
  const [cols, setCols] = useState<number[] | null>(null);
  const key = on ? JSON.stringify(rows) : '';
  useLayoutEffect(() => {
    const el = wrap.current;
    const td = el?.querySelector('td.aq-vt.it'); // 좁은 화면에서 품목코드 칸은 숨어 있어 잴 수 없다
    const th = el?.querySelector('th');
    if (!on || !el || !td || !th) return;
    const fit = () => {
      // 그 칸 안에 잠깐 넣어 한 줄로 늘어놓고 잰다 — 글꼴·자간이 화면과 똑같게
      const width = (cell: Element, texts: string[]) => {
        const st = getComputedStyle(cell);
        const line = document.createElement('div');
        line.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;';
        line.textContent = texts.join('\n');
        cell.appendChild(line);
        const w = line.offsetWidth;
        line.remove();
        return w + parseFloat(st.paddingLeft) + parseFloat(st.paddingRight) + 3; // 3 = 테두리·반올림 여유
      };
      const needs = HEADS.map((h, i) => (slim && (i === 0 || i === 2) ? 0 : Math.ceil(Math.max(width(th, [h]), width(td, (JSON.parse(key) as string[][]).map((r) => r[i] || ''))))));
      const st = getComputedStyle(el);
      setCols(shareCols(needs, Math.floor(el.clientWidth - parseFloat(st.paddingLeft) - parseFloat(st.paddingRight)) - NO_COL - 1));
    };
    fit();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit); // 구형 기기엔 없다
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [on, slim, wrap, key]);
  return cols;
}
