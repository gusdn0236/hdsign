import { Fragment, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { bandOwners, clientAliases, clientSim, rememberClientAlias } from './data/efMatch';
import { lazyWithRetry } from '../../../utils/lazyWithRetry.js';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import { pdfjs } from 'react-pdf';
// @ts-ignore - Vite ?url 자산 임포트. 앱 다른 곳(PdfViewer)과 동일 패턴.
import pdfjsWorkerUrl from '../../../utils/pdfWorkerSrc';
// AuthContext 는 .jsx — 확장자 명시로 vite/vitest 모두 해석되게.
import { useAuth } from '../../../context/AuthContext.jsx';
import {
  CALC,
  FIELDS,
  num,
  sizev,
  parseCode,
  computeAcryl,
  computeGomu,
  computeChannel,
  computeEpoxy,
  epoxyStrokeOptions,
  charCount,
} from './annot/calc';
import {
  lookupPricesMerged,
  evidence as fetchEvidence,
  getOrder,
  getEstimate,
  putEstimate,
  putEstimateOnLeave,
  uploadEstimateRefPhoto,
  deleteEstimate,
  markEasyformUploaded,
  syncEstimateFromEasyform,
  findEasyformMatch,
  getEasyformUsedKeys,
  locateEasyform,
  getEasyformPref,
  readText,
  getVisionQuota,
  DailyLimitError,
  type Evidence,
  type OrderContext,
  type VisionQuota,
  type Prediction,
  BASE_URL,
} from './annot/api';
import {
  probeEasyformAgent,
  gridToEasyformRows,
  startEasyformPull,
  pollEasyformPull,
  cancelEasyformPull,
  extractOrderNos,
  orderNoCore,
  startEfBulk,
  pollEfBulk,
  efClip,
  cancelEfBulk,
  type EasyformScannedStatement,
  type EfBulkResult,
  type EfBulkStatus,
  type EfPushRow,
  type EfListRow,
} from './data/easyformClient';
import { copyText, isExpectedMiss, prepareFailReport } from '../../../utils/failReport';
import { sanitizeHtml } from '../../../utils/sanitizeHtml';
import { fetchQuoteImages, quoteAttachedText, quoteWriter, requestQuote } from '../../../utils/quoteNotes.js';
import { FailCopyButton } from '../../../components/common/FailCopy';

const FAIL_RE = /실패|못했어요|못 열었어요|오류|멈췄어요|안 됐어요/; // '못 찾았어요'=정상 결과(isExpectedMiss)
import EasyformNewFill, { type EfClientChoice } from './EasyformNewFill';
import { learnFromLists } from './data/efLearn';
import { normClue, rankByClues } from './data/clueMatch';
import { matchCodes, didYouMean, ITEM_CODES } from './itemCodes';
import LookupResultModal, { type PickedRow } from './LookupResultModal';
import MiniCalc from './MiniCalc';
import DimensionOverlay, { type DimGeom } from './components/DimensionOverlay';
import LedOverlay from './components/LedOverlay';
import ZoomPanImage from './components/ZoomPanImage';
import { useFitCols, useFitWidth, useViewLayout, useViewSheet, useViewTouch } from './viewStage';
import { isTabletScreen } from '../../../utils/kioskFullscreen.js';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import './AutoQuote.css';

// [이지폼에서 찾기] — 명세서 탭 일괄 가져오기 창을 이 지시서 1건만으로 띄운다.
// 배포 뒤 옛 청크 404 → 빈 화면 대신 자동 새로고침
// LED계산·도장비찾아보기 버튼 — 잘 안 써서 숨김(2026-11-19 사용자 요청). 다시 쓰려면 true.
const SHOW_LED_DOJANG = false;
const EasyformBulkImport = lazyWithRetry(() => import('./EasyformBulkImport'));
// 새 단가찾아보기(키워드 → 홈페이지 명세서 먼저 → 예전 이지폼 명세서, 📌 스크랩)
const PriceFinder = lazyWithRetry(() => import('../scrap/PriceFinder'));
import { ScrapPin } from '../scrap/ScrapDrawer';
import { homeScrap } from '../scrap/scrapStore';

// 지시서 PDF 를 pdf.js 로 1페이지만 고해상 렌더 → JPEG dataURL. 저해상 썸네일보다 화질이 좋고,
// 데이터가 fetch(ArrayBuffer) 라 캔버스가 taint 되지 않아 [공유하기] 합성도 막히지 않는다.
// (모바일 WorksheetViewer 가 같은 R2 PDF 를 react-pdf 로 로드하므로 CORS 는 이미 허용됨.)
pdfjs.GlobalWorkerOptions.workerSrc = pdfjsWorkerUrl;
async function renderPdfFirstPage(url: string): Promise<string> {
  const pdf = await pdfjs.getDocument(url).promise;
  try {
    const page = await pdf.getPage(1);
    const base = page.getViewport({ scale: 1 });
    // 고해상 렌더(확대해도 선명) — 가로 ~7200px 목표.
    // AutoQuote 는 이 비트맵을 CSS transform:scale(zoom) 로만 키우므로(PdfViewer 처럼 줌마다
    // 재렌더하지 않음), 줌 상한(10×)을 지원하려면 네이티브 해상도가 클수록 좋다. 표시폭(~1000px)
    // 기준 가로 7200px 면 ~7.2× 까지 1:1 이상으로 또렷하고, 거기서 10× 까지는 살짝 소프트하지만
    // 읽을 만하다. A4 세로 기준 높이 ~10180px(크롬·파이어폭스 캔버스 한계 안)·~73M px.
    const TARGET_W = 7200;
    const scale = Math.min(10, Math.max(2, TARGET_W / base.width));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no 2d context');
    await page.render({ canvasContext: ctx, viewport, canvas }).promise;
    return canvas.toDataURL('image/jpeg', 0.95);
  } finally {
    pdf.cleanup?.();
  }
}

/**
 * HD사인 자동견적 — slice-13: 주석입력(annotation) 흐름.
 *
 * 바탕화면 프로토타입(build_annot_prototype.py)의 최종 UX 를 hdsign 앱 라우트로 포팅.
 *  - 작업지시서 사진 붙여넣기(Ctrl+V) 또는 ?order=ID 진입 시 지시서 이미지 자동 로드.
 *  - 사진 위 클릭=제자리 말풍선 / 드래그=리더선+여백 말풍선. 단계입력(품목코드→품목→규격→수량→단가).
 *  - 우측 이지폼 grid(월일 자동·공급가=단가·세액10%). 핀 번호=grid 행.
 *  - 단가 [🔎 찾아보기] = slice-11 /predict + /evidence(과거 사진+명세서, JWT).
 *  - 단가 [🧮 계산기] = prices.json(acryl/gomu) 글자높이밴드 엔진.
 *  - [공유하기] = Canvas 합성→클립보드. [저장] = slice-12 estimate API.
 *
 * 기밀(예측/근거 명세서·사진)은 번들 금지 — 전부 admin JWT 로 런타임 fetch.
 */

interface Pin {
  ax: number;
  ay: number;
  lx: number;
  ly: number;
  dragged: boolean;
  vals: Record<string, string>;
  fi: number; // 입력 단계 인덱스(품목코드=0 … 단가=4). 입력 진행에만 사용; 라벨은 채워진 값 전체 표시.
  splitPending?: boolean;
  // 단가가 '한글+영문 합계'로 계산된 행의 내역(각주 표시용). _sumParts 로 저장(이지폼 무시).
  sumParts?: { ko: string; koAmt: number; en: string; enAmt: number };
  // '도장비 합치기' 요약핀이 비파괴로 보관하는 개별 도장비 행들(한글 키 vals). 펼치기로 복원.
  // _ 접두사라 이지폼 매핑(7키)이 무시 — 이지폼엔 요약 한 줄만 나가고, 웹 저장본엔 원자가 남는다.
  _dojangParts?: Record<string, string>[];
  // '행 합치기'로 만든 행이 보관하는 합치기 전 원본 행들(핀 위치 포함). 되돌리기로 그 자리에 다시 펼친다.
  _mergeParts?: Pin[];
  // 미니계산기로 채운 행 — 품목 글씨를 고쳐도 수량(글자수)을 자동으로 따라 바꾸지 않는다. _qtyFixed 로 저장.
  qtyFixed?: boolean;
}

/** 저장된 명세서 grid → 핀. prev = 지금 핀들 — 저장본에 핀 위치(_ax…)가 없으면(이지폼 자동반영 저장본)
 *  같은 줄 번호의 지금 위치를 그대로 써서 말풍선이 튀지 않게(깜빡임 없는 새로 불러오기, 2026-11-23). */
function estGridToPins(grid: Record<string, unknown>[], prev: Pin[] = []): Pin[] {
  return grid.map((g, i) => {
    const hasGeo = g._ax != null && g._ay != null;
    const old = !hasGeo ? prev[i] : undefined;
    const ax = hasGeo ? Number(g._ax) : old ? old.ax : 30;
    const ay = hasGeo ? Number(g._ay) : old ? old.ay : 30 + i * 30;
    return {
      ax,
      ay,
      lx: hasGeo && g._lx != null ? Number(g._lx) : old ? old.lx : ax,
      ly: hasGeo && g._ly != null ? Number(g._ly) : old ? old.ly : ay,
      dragged: hasGeo ? !!g._dragged : old ? old.dragged : false,
      fi: FIELDS.length,
      vals: {
        월일: String(g['월일'] ?? ''),
        품목코드: String(g['품목코드'] ?? ''),
        품목: String(g['품목'] ?? ''),
        규격: String(g['규격'] ?? ''),
        수량: String(g['수량'] ?? ''),
        단가: String(g['단가'] ?? ''),
        비고: String(g['비고'] ?? ''),
      },
      // 단가 '한·영 합계' 내역 복원(각주).
      ...(g._sumParts && typeof g._sumParts === 'object' ? { sumParts: g._sumParts as Pin['sumParts'] } : {}),
      // 도장비 합치기 요약핀이면 보관된 개별 원자 복원(있을 때만).
      ...(Array.isArray(g._dojangParts) ? { _dojangParts: g._dojangParts as Record<string, string>[] } : {}),
      // 행 합치기로 만든 행이면 합치기 전 원본 행 복원(되돌리기용).
      ...(g._qtyFixed ? { qtyFixed: true } : {}),
      ...(Array.isArray(g._mergeParts) && g._mergeParts.length ? { _mergeParts: g._mergeParts as Pin[] } : {}),
    };
  });
}

/** 보기 전용 표 한 줄의 글자 — 품목코드·품목·규격·수량·단가·공급가액 */
function viewCells(v: Record<string, string>): string[] {
  const u = num(v['단가']);
  return [
    v['품목코드'] || '', v['품목'] || '', v['규격'] || '', v['수량'] || '',
    u == null ? v['단가'] || '' : u.toLocaleString(),
    u == null ? '' : Math.round(u * (num(v['수량']) || 1)).toLocaleString(),
  ];
}

interface DialogButton {
  label: string;
  sec?: boolean;
  fn?: () => void;
}
interface DialogState {
  html: string;
  buttons: DialogButton[];
}

interface LookupRef {
  reason: string;
  src: string;
  price: number;
  evidence: Evidence | null;
  hitPrice: number;
  date?: string; // 후보 명세서 날짜
  cspec?: string; // 후보 규격
  est?: number | null; // 입력 사이즈 기준 예상 단가
}

/** 후보 단가(price, 후보규격 refSpec)를 입력규격(userSpec)으로 면적비 보정(√, 0.5~2.0 clamp). */
function estForSize(price: number, refSpec?: string, userSpec?: string): number | null {
  const rs = sizev(refSpec || '');
  const qs = sizev(userSpec || '');
  if (!rs || !qs || rs <= 0) return null;
  const f = Math.max(0.5, Math.min(2.0, Math.sqrt(qs / rs)));
  return Math.round(price * f);
}

const ROWS = 10;
const EASYFORM_MARKER = 'HDSIGN_EASYFORM_V1'; // scripts/easyform_to_web.py 와 같은 값

/** 사무 워처/명세서 자동작성 프로그램이 안 켜져 있을 때 안내(이지폼 입력·가져오기 공용). */
const EF_AGENT_MISSING_HTML =
  '<b>HD사인지시서(사무용)</b> 또는 <b>명세서 자동작성</b> 프로그램이 켜져 있지 않습니다.<br>' +
    '아래 중 하나를 실행한 뒤 다시 시도해주세요.' +
    '<div style="display:flex;gap:24px;justify-content:center;margin:18px 0 6px">' +
    '<div style="text-align:center;width:104px">' +
    '<div style="width:54px;height:54px;border-radius:13px;background:#0a9396;display:flex;align-items:center;justify-content:center;font-size:26px;margin:0 auto">🖥️</div>' +
    '<div style="font-size:11.5px;font-weight:700;margin-top:7px;line-height:1.3">HD사인지시서<br>(사무용)</div>' +
    '</div>' +
    '<div style="text-align:center;width:104px">' +
    '<div style="width:54px;height:54px;border-radius:13px;background:#F57C00;display:flex;align-items:center;justify-content:center;font-size:26px;margin:0 auto">📝</div>' +
    '<div style="font-size:11.5px;font-weight:700;margin-top:7px;color:#F57C00;line-height:1.3">명세서 자동작성</div>' +
    '<a href="/downloads/hdsign-easyform-agent.zip" download="HD사인_명세서작성.zip" ' +
    'style="display:inline-block;margin-top:6px;font-size:11.5px;color:#fff;background:#F57C00;padding:3px 11px;border-radius:6px;font-weight:700;text-decoration:none">다운로드 ↓</a>' +
    '</div></div>' +
    '<div style="font-size:11px;color:#6b7785;margin-top:8px">둘 중 하나만 켜져 있으면 됩니다. 프로그램이 없으면 위 주황(명세서 자동작성)에서 받아 압축을 풀고 실행하세요.</div>';

// 핀 색상 — 은은하고 보기 편한 중채도 팔레트. 핀 순서대로 순환(점·리더선·말풍선 동일색).
const PIN_COLORS = ['#0a7d8c', '#4f8a5b', '#b07d3a', '#8a5a7d', '#c06a52', '#5a73a8', '#6b8e4e', '#4a8c8c'];
function pinColor(i: number): string {
  return PIN_COLORS[i % PIN_COLORS.length];
}
/** '#rrggbb' → 'rgba(r,g,b,a)' — grid 행/박스 연한 틴트용. */
function hexToRgba(hex: string, a: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return `rgba(10,147,150,${a})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

// 단가 입력용 — 숫자만 남기고 천 단위 콤마(돈 입력처럼). 빈 값은 ''.
function formatWon(s: string): string {
  // 할인·취소 줄의 마이너스와 소수점은 그대로 둔다(치는 도중의 '-', '12.' 포함).
  const t = String(s ?? '').trim();
  const [int, ...frac] = t.replace(/[^0-9.]/g, '').split('.');
  return (t.startsWith('-') ? '-' : '') + (int ? Number(int).toLocaleString() + (frac.length ? '.' + frac.join('') : '') : '');
}

// 칩 한 칸 표시값: 수량→"N개", 단가→"15,000원", 그 외 원문.
function formatChip(f: string, v: string): string {
  if (f === '수량') return v + '개';
  if (f === '단가') {
    const n = num(v);
    return (n != null ? n.toLocaleString() : v) + '원';
  }
  return v;
}
export interface AutoPrice {
  unit: number;
  qty: number;
  /** 한글+영문 혼합 합산('한글+영문 합계') 등 — 있으면 수량까지 확정(수량=1)된 상태. */
  note?: string;
  /** 혼합 합산 내역(각주 표시용) — 한글/영문 텍스트와 각 소계. */
  parts?: { ko: string; koAmt: number; en: string; enAmt: number };
  /** 피스 단위(잔넬) — 수량은 사용자 입력(글자수로 덮지 않음). */
  perPiece?: boolean;
}

/** 한글만/영문만 추출(공백 정리). 혼합 합산용. */
const koOnly = (s: string) => s.replace(/[^가-힣\s]/g, '').replace(/\s+/g, ' ').trim();
const enOnly = (s: string) => s.replace(/[^A-Za-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();

/**
 * 품목코드가 계산기 버튼으로 산출 가능한 자재면 규격·품목으로 단가(+수량)를 자동 계산.
 *  - 아크릴/포맥스: 글자단위. 한글+영문 혼합이면 각 언어로 계산해 '합산 총가격'을 단가에, 수량=1.
 *  - 고무스카시: 글자단위.
 *  - 잔넬: 피스단위(종류=코드, 사이즈=규격). 단가만 채우고 수량은 사용자.
 *  - 에폭시: 획두께가 필요 → 여기서 안 하고 단가칸 드롭다운으로 처리(null).
 * 계산 대상이 아니거나 입력 부족이면 null.
 */
function computeAuto(code: string, item: string, spec: string): AutoPrice | null {
  const pc = parseCode(code);
  if (!pc) return null;
  if (pc.calc === 'gomu') {
    if (!item || !spec) return null;
    const r = computeGomu(CALC, pc.tk, item, spec);
    return r.ok ? { unit: r.unit, qty: r.qty } : null;
  }
  if (pc.calc === 'channel') {
    if (!spec) return null;
    const r = computeChannel(CALC, code, item, spec);
    return r.ok ? { unit: r.unit, qty: r.qty, perPiece: true } : null;
  }
  if (pc.calc === 'acryl') {
    if (!item || !spec) return null;
    const hasKo = /[가-힣]/.test(item);
    const hasEn = /[A-Za-z]/.test(item);
    if (hasKo && hasEn) {
      // 한글+영문 혼합 → 각 언어로 계산해 합산(총가격), 수량 1.
      const rKo = computeAcryl(CALC, pc.tk || '', '한글', koOnly(item), spec, 'ko');
      const rEn = computeAcryl(CALC, pc.tk || '', '영문', enOnly(item), spec, 'en');
      if (rKo.ok && rEn.ok) {
        const koAmt = rKo.unit * rKo.qty;
        const enAmt = rEn.unit * rEn.qty;
        return {
          unit: koAmt + enAmt,
          qty: 1,
          note: '한글+영문 합계',
          parts: { ko: koOnly(item), koAmt, en: enOnly(item), enAmt },
        };
      }
      return null;
    }
    const r = computeAcryl(CALC, pc.tk || '', hasKo ? '한글' : '영문', item, spec, hasKo ? 'ko' : 'en');
    return r.ok ? { unit: r.unit, qty: r.qty } : null;
  }
  return null; // epoxy(드롭다운)/led/frame/goldsilver
}

/** 품목코드가 에폭시인지(단가칸에 획두께 드롭다운을 띄울지) 판정. */
function isEpoxyCode(code: string): boolean {
  return parseCode(code)?.calc === 'epoxy';
}

// 공유 이미지용 한 줄 라벨 — "품목 규격 / 단가원 ×수량개 = 합계원".
function pinLabel(p: Pin): string {
  const top = [p.vals['품목'] ? `"${p.vals['품목']}"` : '', p.vals['규격']].filter(Boolean).join(' ');
  const dp = num(p.vals['단가']);
  const qty = num(p.vals['수량']) || 1;
  const sum = p.sumParts ? ' (한·영 합계)' : '';
  const priceLine = dp != null ? `${dp.toLocaleString()}원 ×${qty}개 = ${(dp * qty).toLocaleString()}원${sum}` : '';
  return [top, priceLine].filter(Boolean).join(' / ');
}

function todayMD(): string {
  const d = new Date();
  return ('0' + (d.getMonth() + 1)).slice(-2) + '.' + ('0' + d.getDate()).slice(-2);
}

/**
 * 글자AI(OCR)로 읽은 텍스트를 품목 칸에 넣을 때 길이 축약 — 한글/혼합은 10자, 순수 영문은 20자
 * 초과 시 … 부착(이지폼 품목 50Byte 미만 제한 회피). 수량(글자수)은 원문 전체 기준으로 따로 보존하고,
 * 단가 계산은 수량 기준이라 영향 없다. 수기 입력엔 적용 안 함(createPinFromOcr 에서만 호출).
 */
function ocrTruncItem(s: string): string {
  const t = (s || '').trim();
  const chars = Array.from(t);
  const max = /[가-힣]/.test(t) ? 10 : 20; // 한글 또는 한글+영문 혼합=10, 순수 영문=20
  return chars.length > max ? chars.slice(0, max).join('') + '…' : t;
}

/** 글자수 모드 연필·지우개 굵기(화면 px). 콘텐츠 lineWidth = 이 값 / zoom 으로 화면상 일정하게. */
const BRUSH_SCREEN_PX: Record<'s' | 'm' | 'l', number> = { s: 12, m: 26, l: 46 };

/** 굵기 선택 버튼 안에 그릴 원 아이콘 지름(px) — 작은원/중간원/큰원. */
const BRUSH_DOT_PX: Record<'s' | 'm' | 'l', number> = { s: 7, m: 12, l: 18 };

/**
 * 마스크 슈퍼샘플 배율 — 마스크 캔버스 백킹 해상도 = 표시(콘텐츠) px × 이 값. 확대(zoom)해도
 * 캔버스가 흐려지지 않게 사진과 비슷한 해상도로 칠한다. 그리기 좌표는 모두 ×MASK_SS 로 변환.
 */
const MASK_SS = 3;

/** 되돌리기 최대 보관 수. PNG dataURL(빈 마스크는 수 KB)이라 메모리 부담 작아 20 까지. */
const MAX_UNDO = 20;

/** 마스크에 칠(알파)이 남아있는지 다운샘플(200px)로 빠르게 확인. 우리 캔버스라 taint 없음. */
function maskHasAnyInk(m: HTMLCanvasElement | null): boolean {
  if (!m || m.width === 0) return false;
  const sc = document.createElement('canvas');
  sc.width = 200;
  sc.height = Math.max(1, Math.round((200 * m.height) / m.width));
  const sctx = sc.getContext('2d');
  if (!sctx) return false;
  sctx.drawImage(m, 0, 0, sc.width, sc.height);
  const dd = sctx.getImageData(0, 0, sc.width, sc.height).data;
  for (let i = 3; i < dd.length; i += 4) {
    if (dd[i] > 8) return true;
  }
  return false;
}

/**
 * 연필·지우개 커서 — 브러시 지름만 한 원 + 우측상단에 도구 로고(연필/지우개)가 따라다닌다(SVG data URI).
 * 핫스팟(실제 칠 지점) = 원 중심. 연필 테두리는 말풍선 색, 지우개는 빨강.
 */
function brushCursor(diam: number, tool: 'pencil' | 'eraser', color: string): string {
  const d = Math.max(8, Math.round(diam));
  const ICON = 15; // 우측상단 로고 칸.
  const D = d + ICON;
  const cx = d / 2; // 원 중심 = 핫스팟.
  const cy = D - d / 2;
  const r = d / 2 - 1.5;
  const stroke = tool === 'eraser' ? '#ff5d5d' : color;
  const fill = tool === 'eraser' ? 'none' : hexToRgba(color, 0.22);
  const icon =
    tool === 'eraser'
      ? `<g transform='translate(${d},0)'><rect x='1' y='5' width='12' height='6' rx='1.5' transform='rotate(-32 7 8)' fill='#ff9ab5' stroke='#9a3f5e' stroke-width='1'/></g>`
      : `<g transform='translate(${d},0)' stroke='#6f521a' stroke-width='1' stroke-linejoin='round'>` +
        `<path d='M11 1 L14 4 L5 13 L1 14 L2 10 Z' fill='#f4c542'/><path d='M9.5 2.5 L12.5 5.5'/></g>`;
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' width='${D}' height='${D}'>` +
    `<circle cx='${cx}' cy='${cy}' r='${r}' fill='${fill}' stroke='${stroke}' stroke-width='1.5'/>` +
    icon +
    `</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${cx} ${cy}, crosshair`;
}

/** keep-mask 캔버스에 한 선분을 칠하거나(연필) 지운다(지우개). 알파 채널이 곧 마스크. */
function paintMaskSegment(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  tool: 'pencil' | 'eraser',
  lineWidth: number,
  color: string,
) {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = lineWidth;
  if (tool === 'eraser') {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.strokeStyle = 'rgba(0,0,0,1)';
  } else {
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = color; // 말풍선 색(풀 알파). 표시 반투명은 CSS opacity 가 담당(겹침 누적 방지).
  }
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
  ctx.restore();
}

interface AutoQuoteProps {
  /** 모달 모드: 부모(주문 상세)가 주문 id 를 직접 주입. 없으면 ?order= 쿼리에서 읽음. */
  orderId?: number;
  /** 모달 닫기(상단 ✕). 주어지면 닫기 버튼 노출. */
  onClose?: () => void;
  /** 저장 성공 시 호출 — 부모가 주문 목록의 명세서 배지를 즉시 갱신. */
  onSaved?: () => void;
  /** [견적요청] 했거나 취소했을 때 — 부모가 카드 느낌표를 바로 맞춤 */
  onQuoteAsk?: (orderNumber: string, on: boolean, by: string) => void;
  /** 명세서를 비워 임시저장을 해제했을 때 호출 — 부모가 '임시저장' 배지를 즉시 제거. */
  onCleared?: () => void;
  /** 이지폼 입력(확정) 시 호출 — 부모가 목록 카드의 '명세서작성완료' 배지를 즉시 점등(작업중·작업완료 양쪽). */
  onEasyformUploaded?: () => void;
  /** 합친 명세서 — 같은 명세서를 쓰는 다른 지시서의 명세서작성으로 옮겨가기(부모가 열린 주문을 바꿈). */
  onOpenOrder?: (orderId: number) => void;
  /** 이지폼 저장 자동반영 — 저장된 명세서 대신 이지폼에서 읽은 줄로 표를 채워 **보여주기만**(저장 안 함).
   *  newRows(줄 번호들)는 '추가된 줄' 표시. 그 위에 '같은 지시서/다른 지시서' 고르기 카드가 뜬다. */
  efPreview?: { rows: Record<string, string>[]; newRows: number[] };
  /** 보기 전용(매출분석) — 표·지시서를 보고 공유만. 고치기·저장·이지폼 버튼은 없고 자동 임시저장도 안 한다. */
  viewOnly?: boolean;
  /** 휴대폰 보기 — 지시서를 손가락으로 확대하는 화면으로 */
  onWorksheet?: (orderNumber: string) => void;
  /** 보기 전용 — 이미 열려 있는 지시서(모바일 지시서 화면). 있으면 다시 받지 않고 바로 그린다. */
  sheetPdf?: PDFDocumentProxy | null;
  /** 보기 전용 — 사장님 견적서도 지시서 다음 장으로 보여준다(모바일 관리자모드). */
  showQuotes?: boolean;
}

export default function AutoQuote({ orderId: orderIdProp, onClose, onSaved, onQuoteAsk, onCleared, onEasyformUploaded, onOpenOrder, efPreview, viewOnly = false, onWorksheet, sheetPdf, showQuotes = false }: AutoQuoteProps = {}) {
  const efPreviewRef = useRef(efPreview);
  efPreviewRef.current = efPreview;
  const { token } = useAuth();
  const [searchParams] = useSearchParams();

  const [pins, setPins] = useState<Pin[]>([]);
  const [active, setActive] = useState<number | null>(null);
  const [selPin, setSelPin] = useState<number | null>(null);
  // 우측 명세서 표의 동그라미 숫자를 클릭하면 삭제 버튼을 띄운다(행 단위 삭제). 표가 좁아 잘리지 않도록
  // 화면 좌표(fixed) 포털로 동그라미 옆에 띄운다.
  const [gridDel, setGridDel] = useState<{ row: number; left: number; top: number } | null>(null);
  // 행 합치기 — Ctrl+클릭으로 공급가액 칸을 고른 행들 + [합치기] 버튼 위치(마지막 클릭 칸 옆, fixed).
  const [mergeSel, setMergeSel] = useState<number[]>([]);
  const [mergeBtn, setMergeBtn] = useState<{ right: number; top: number } | null>(null);
  // 행 재정렬 드래그 중 시각 피드백 — 출발 행(흐리게)·놓을 대상 행(강조).
  const [dragRow, setDragRow] = useState<number | null>(null);
  const [dragOverRow, setDragOverRow] = useState<number | null>(null);
  const [selectedPin, setSelectedPin] = useState<number | null>(null); // 복사용으로 클릭 선택된 말풍선.
  const [draft, setDraft] = useState('');
  const [acIdx, setAcIdx] = useState(-1); // 품목코드 자동완성 드롭다운 하이라이트(-1=없음)
  const [acAbove, setAcAbove] = useState(false); // 드롭다운을 입력칸 위로 열지(아래 공간 부족 시)
  const acDropRef = useRef<HTMLDivElement>(null);
  const gridAcRef = useRef<HTMLDivElement>(null); // 우측 표 품목코드 드롭다운(포털) — 키보드 탐색 스크롤용
  const [imgSrc, setImgSrc] = useState<string | null>(null); // 작업지시서 — 말풍선(핀)을 얹는 캔버스.
  // 참고사진 여러 장 — 보기 전용(붙여넣기). 지시서와 별개. 값 = data:(아직 서버에 안 올림) 또는 R2 URL(저장됨).
  // 임시저장/이지폼 입력 때 data: 인 것만 올리고 URL 로 바꿔 명세서 JSON(refPhotos)에 같이 저장 → 다시 열면 복원.
  const [refs, setRefs] = useState<string[]>([]);
  const refsRef = useRef<string[]>([]);
  const setRefList = useCallback((next: string[]) => {
    refsRef.current = next;
    setRefs(next);
  }, []);
  const pasteBusyRef = useRef(false); // 참고사진 불러오는 중(중복 붙여넣기 무시).
  // 사장님이 모바일·태블릿에서 지시서 위에 쓴 견적서(사용자 2026-12-29) — 지시서 바로 다음 장. 보기만 하고
  // 명세서의 참고사진(refPhotos)에는 섞지 않는다(고쳐 저장하면 늘 최신본이 보이게).
  const [quote, setQuote] = useState<{ images: string[]; by: string }>({ images: [], by: '' });
  const [quoteTipOff, setQuoteTipOff] = useState(false); // '견적서가 들어있어요' 말풍선을 닫음(지시서마다 다시 뜬다)
  const quoteCountRef = useRef(0);
  const [view, setView] = useState(0); // 스테이지 표시: 0=작업지시서, 그 뒤로 견적서들 → 참고사진들.
  const slides = [...quote.images, ...refs];
  const showRef = view > 0 && view <= slides.length; // 지시서가 아닌 사진을 보는 중
  const showQuote = view > 0 && view <= quote.images.length;
  const refSrc = showRef ? slides[view - 1] : null;
  const refNo = view - quote.images.length; // 참고사진 몇 번째(1부터)
  const showQuoteImages = useCallback((images: string[], by: string) => {
    const before = quoteCountRef.current;
    quoteCountRef.current = images.length;
    setQuote({ images, by });
    // 보던 참고사진이 밀리지 않게
    if (before !== images.length) setView((v) => (v > before ? v - before + images.length : v > images.length ? 0 : v));
  }, []);
  const [loadingImg, setLoadingImg] = useState(false); // 주문 진입 시 지시서 자동 로드 진행 중 — 빈화면에 "로딩중" 표시(붙여넣기 안내 대신).
  const [stageW, setStageW] = useState(0); // 표시 이미지 폭/높이 — 말풍선이 경계 넘치면 코너 기준 뒤집기.
  const [stageH, setStageH] = useState(0);
  const [zoom, setZoom] = useState(1); // 휠 확대 배율(1~10). 핀 좌표는 zoom 으로 나눠 변환.
  const [pan, setPan] = useState({ x: 0, y: 0 }); // 포커스 줌 시 이동(px, 화면좌표).
  const [mode, setMode] = useState<'hand' | 'ocr' | 'dim' | 'led'>('hand'); // 진입 기본=이동(1). 글자AI=영역 OCR(2). 치수=오브젝트 측정(3). led=LED 개수 계산. 지시서 위 말풍선 작성(옛 cursor)은 비활성화 — 우측 명세서로만 작성.
  const [ocrSel, setOcrSel] = useState<{ x: number; y: number; w: number; h: number } | null>(null); // 글자읽기 선택 박스(콘텐츠 좌표)
  const [confirmAt, setConfirmAt] = useState<{ x: number; y: number } | null>(null); // ✓/✕ 위치 — 마지막으로 그린 지점(콘텐츠 좌표). 우측상단에 띄움.
  const [ocrBusy, setOcrBusy] = useState(false); // 글자읽기 호출 진행 중
  const [ocrTool, setOcrTool] = useState<'box' | 'pencil' | 'eraser'>('box'); // 글자수 모드 하위 도구
  const [gridEditing, setGridEditing] = useState(false); // 우측 명세서 표를 수기 편집(셀 포커스) 중 — 다음행 하이라이트 끔
  const [visionQuota, setVisionQuota] = useState<VisionQuota | null>(null); // 글자AI 일일 한도(서버) — 버튼 옆 표시·사전 차단
  // 우측 표 품목코드 자동완성(말풍선과 동일) — 표는 overflow 클리핑이라 포털+fixed 로 띄운다.
  const [gridAc, setGridAc] = useState<{ row: number; idx: number; left: number; top: number; width: number } | null>(null);
  // 우측 표 단가칸 포커스 시 뜨는 계산기/단가찾아보기 툴바(말풍선과 동일). 포털+fixed.
  const [gridTool, setGridTool] = useState<{ row: number; right: number; top: number } | null>(null);
  // 수량AI — 수량칸 포커스 시 뜨는 툴바(🔢 수량AI). 누르면 박스/연필/지우개로 영역을 칠하고 ✓ 누르면
  // 읽은 글자 갯수가 그 행 수량에 적힌다(모달 없음). qtyAiRow = 현재 수량AI 대상 행(없으면 null).
  // right = 뷰포트 오른쪽에서의 거리(셀 오른쪽 끝 기준). 툴바가 왼쪽으로 펼쳐져 오른쪽이 안 잘리게.
  const [qtyTool, setQtyTool] = useState<{ row: number; right: number; top: number } | null>(null);
  const [qtyAiRow, setQtyAiRow] = useState<number | null>(null);
  const qtyAiRowRef = useRef<number | null>(null);
  qtyAiRowRef.current = qtyAiRow;
  const [brush, setBrush] = useState<'s' | 'm' | 'l'>('m'); // 연필·지우개 굵기(화면 px). S=12 M=26 L=46
  const [maskHasInk, setMaskHasInk] = useState(false); // 마스크에 칠한 영역이 있나 — [읽기] 버튼 활성 게이트
  const [order, setOrder] = useState<OrderContext | null>(null);
  // 합친 명세서 — 이지폼 명세서 1장에 지시서 여러 개(비고 주문번호 2개+)면 그 주문들이 이 명세서를 공유.
  const [linkedOrders, setLinkedOrders] = useState<{ id: number; orderNumber: string }[]>([]);
  // 저장본의 이지폼 동기화 정보 — efKey='거래처id|발행일|합계' 로 [이지폼 명세서 수정] 이 그 명세서를 바로 찾는다.
  const efSyncRef = useRef<{ efKey?: string; efClient?: string; efBiz?: string } | null>(null);
  // 이 거래처가 주로 끊는 이지폼(같은 거래처 다른 주문 기록) — 이 명세서 기록이 없을 때 그쪽부터 찾기
  const efPrefRef = useRef<{ biz?: 'corp' | 'personal'; client?: string } | null>(null);
  // 화면 '이지폼 거래처' 칸 — 이지폼에 등록된 거래처명(홈페이지 거래처명 아님)·주식회사/개인
  const [efWhere, setEfWhere] = useState<{ client?: string; biz?: string }>({});
  // [이지폼에서 찾기] 창(일괄 가져오기, 이 지시서 1건) — 저장하면 reloadKey 를 올려 명세서를 다시 불러온다.
  const [efBulkOpen, setEfBulkOpen] = useState(false);
  // 단가찾아보기 화면 — initial = 미리 넣을 키워드(행에서 열면 그 행 품목코드·규격), auto = 바로 찾기
  const [finder, setFinder] = useState<{ initial: string[]; auto: boolean } | null>(null);
  const [efMenu, setEfMenu] = useState(false); // [이지폼 불러오기 ▾] 드롭다운
  const efMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!efMenu) return;
    const close = (e: MouseEvent) => {
      if (!efMenuRef.current?.contains(e.target as Node)) setEfMenu(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setEfMenu(false);
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc);
    };
  }, [efMenu]);
  const [reloadKey, setReloadKey] = useState(0);
  // 이지폼 저장 자동반영이 이 주문(합친 명세서면 묶인 주문 포함) 명세서를 바꿨으면 다시 불러온다 — 상세 화면을 띄워 둔 채
  // 이지폼에서 저장했을 때 옛 내용이 남아 있다가 [임시저장]으로 덮어쓰는 일 방지(2026-11-23). 미리보기 화면은 제외.
  // 지시서 이미지·화면은 그대로 두고 명세서 표·이지폼 정보만 바꿔 끼운다(깜빡임 없음).
  useEffect(() => {
    if (!order || efPreviewRef.current) return;
    const mine = new Set<number>([order.id, ...linkedOrders.map((l) => l.id)]);
    const oid = order.id;
    const on = (e: Event) => {
      const ids: number[] = (e as CustomEvent).detail?.ids || [];
      if (!ids.some((x) => mine.has(Number(x)))) return;
      void (async () => {
        const est = await getEstimate(token, oid).catch(() => null);
        if (!est?.estimate) return;
        const lo = est.estimate.linkedOrders;
        setLinkedOrders(Array.isArray(lo) && lo.length > 1 ? lo : []);
        const sync = est.estimate.easyformSync;
        efSyncRef.current = sync && typeof sync === 'object' ? (sync as { efKey?: string }) : null;
        setEfWhere({ client: efSyncRef.current?.efClient || '', biz: efSyncRef.current?.efBiz || '' });
        setOrder((o) => (o ? { ...o, hasEstimate: true, easyformUploadedAt: o.easyformUploadedAt || est.easyformUploadedAt } : o));
        if (Array.isArray(est.estimate.grid) && est.estimate.grid.length) {
          setPins((prev) => estGridToPins(est.estimate.grid, prev));
          setMergeSel([]);
        }
        setStatus('이지폼에서 저장한 내용으로 명세서를 새로 불러왔어요');
        markCleanSoon();
      })();
    };
    const cut = (e: Event) => {
      const ids: number[] = (e as CustomEvent).detail?.ids || [];
      if (!ids.some((x) => Number(x) === oid)) return;
      setLinkedOrders([]);
      efSyncRef.current = null;
      setEfWhere({ client: '', biz: '' });
      setOrder((o) => (o ? { ...o, hasEstimate: false, easyformUploadedAt: null } : o));
      setStatus('이지폼에서 이 지시서의 명세서 연동을 풀었어요');
    };
    window.addEventListener('hd:efauto-saved', on);
    window.addEventListener('hd:efauto-unlinked', cut);
    return () => {
      window.removeEventListener('hd:efauto-saved', on);
      window.removeEventListener('hd:efauto-unlinked', cut);
    };
  }, [order, linkedOrders]);
  // 치수 오버레이 — 3번 모드(mode==='dim')일 때 지시서 위에 오브젝트별/구간 가로세로(mm) 표시.
  const dimMode = mode === 'dim';
  // LED 계산 오버레이 — 'LED계산' 버튼으로 켜는 모드. 치수와 같은 지오메트리(points)를 쓴다.
  const ledMode = mode === 'led';
  // LED 2단계(채우기) — true 면 지시서 사진을 숨기고 선택한 벡터 테두리만 보여준다(LedOverlay 가 알림).
  const [ledPlacing, setLedPlacing] = useState(false);
  const ledPlacingRef = useRef(false);
  ledPlacingRef.current = ledPlacing;
  // 둘 다 같은 워처 지오메트리(objects+points)를 로드해야 하므로 합쳐서 트리거.
  const overlayActive = dimMode || ledMode;
  const [dimGeom, setDimGeom] = useState<DimGeom | null>(null);
  // dimGeom 이 '어떤 worksheetObjectsUrl 로' 로드됐는지 기억 — 워처가 재업로드하면 이 URL(R2 키, UUID)이
  // 바뀌므로, 같은 URL 이면 재요청 안 하고 바뀌면 다시 로드한다(임시저장 상태여도 재업로드 반영).
  const dimGeomUrlRef = useRef<string | null>(null);
  // 치수 모드를 켤 때 서버에서 지오메트리(mm) 로드(공개 프록시). 부차 기능 — 실패 시 조용히.
  useEffect(() => {
    const objUrl = order?.worksheetObjectsUrl || null;
    if (!overlayActive || !objUrl || !order?.orderNumber) return;
    if (dimGeom && dimGeomUrlRef.current === objUrl) return; // 같은 버전 이미 로드됨 — 재요청 X
    let alive = true;
    (async () => {
      try {
        // ?v=objUrl 캐시버스터 — /objects 경로는 늘 같아 브라우저가 60s 캐시하므로, 재업로드 후에도
        // 옛 치수를 주던 것을 막는다(R2 키가 버전마다 달라 v 가 바뀌면 새로 받음).
        const res = await fetch(
          `${BASE_URL}/api/public/worksheets/${encodeURIComponent(order.orderNumber)}/objects?v=${encodeURIComponent(objUrl)}`,
        );
        if (!res.ok) return;
        const g = (await res.json()) as DimGeom;
        if (alive) {
          setDimGeom(g);
          dimGeomUrlRef.current = objUrl;
        }
      } catch {
        /* 부차 기능 — 무시 */
      }
    })();
    return () => {
      alive = false;
    };
  }, [overlayActive, dimGeom, order]);
  // 정렬용 — 렌더된 지시서 이미지의 '흰 여백 제외 내용 영역'(0..1)을 계산해, 도면 extent 를 이 영역에
  // 매핑(여백만큼 정확). imgSrc 는 pdf.js dataURL 이라 canvas 픽셀 읽기 가능(taint 없음).
  const [dimContentBox, setDimContentBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  useEffect(() => {
    if (!overlayActive || !imgSrc) return;
    let alive = true;
    const im = new Image();
    im.onload = () => {
      try {
        const W = im.naturalWidth;
        const H = im.naturalHeight;
        if (!W || !H) return;
        const scale = Math.min(1, 1100 / Math.max(W, H)); // 속도 위해 다운샘플
        const cw = Math.max(1, Math.round(W * scale));
        const ch = Math.max(1, Math.round(H * scale));
        const c = document.createElement('canvas');
        c.width = cw;
        c.height = ch;
        const ctx = c.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(im, 0, 0, cw, ch);
        const d = ctx.getImageData(0, 0, cw, ch).data;
        let minX = cw;
        let minY = ch;
        let maxX = -1;
        let maxY = -1;
        for (let y = 0; y < ch; y++) {
          for (let x = 0; x < cw; x++) {
            const i = (y * cw + x) * 4;
            if (d[i] < 240 || d[i + 1] < 240 || d[i + 2] < 240) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        if (alive && maxX >= minX && maxY >= minY) {
          setDimContentBox({
            x: minX / cw,
            y: minY / ch,
            w: (maxX - minX + 1) / cw,
            h: (maxY - minY + 1) / ch,
          });
        }
      } catch {
        /* 타이밍/taint 시 폴백(fit-가운데 매핑) */
      }
    };
    im.src = imgSrc;
    return () => {
      alive = false;
    };
  }, [overlayActive, imgSrc]);
  const [status, setStatus] = useState('작업지시서 사진을 붙여넣으세요 (Ctrl+V)');
  const [saving, setSaving] = useState(false);

  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [lookup, setLookup] = useState<{ refs: LookupRef[]; ri: number; q: string; total: number } | null>(null);
  const lookupSeq = useRef(0); // 검색 세대 — 늦게 온 백그라운드 사진이 새 검색을 덮어쓰지 않게.
  // 사진(근거)은 보이는 후보 주변 창(window)만 받는다 — 모달은 한 장씩 넘겨 보는데 30장을 한꺼번에
  // 받으면 대부분 안 보고 닫혀 서버·대역폭 낭비라서. lkPredsRef=후보 원본(idx/file 보유), lkEvReqRef=이미 요청한 인덱스.
  const lkPredsRef = useRef<Prediction[]>([]);
  const lkEvReqRef = useRef<Set<number>>(new Set());
  // 단가찾아보기를 연 '작성 중이던 행'(우측 명세서 인덱스). 작성중보기에서 그 행을 노란색으로 표시.
  const [lkTargetRow, setLkTargetRow] = useState<number | null>(null);
  const [lpi, setLpi] = useState(0); // 단가찾아보기 모달 — 현재 후보의 사진 인덱스(다장 갤러리)
  // 단가찾아보기 다중 코드 태그(같은 물건 다른 코드 함께 검색) — 행 코드로 시드, 추가 시 재검색.
  const [lkCodes, setLkCodes] = useState<string[]>([]);
  const [lkInput, setLkInput] = useState('');
  const lkInputRef = useRef<HTMLInputElement>(null); // 둘러보기 진입 시 검색창 자동 포커스
  const [lkSpec, setLkSpec] = useState(''); // 둘러보기 검색 — 규격(사이즈) 입력. lkCtxRef.spec 로 검색에 반영
  const [lkAcOpen, setLkAcOpen] = useState(false);
  const [lkAcIdx, setLkAcIdx] = useState(-1);
  const lkAcRef = useRef<HTMLDivElement>(null); // 단가찾아보기 검색창 드롭다운 — 키보드 탐색 스크롤용
  const [lkView, setLkView] = useState<'search' | 'working'>('search'); // 단가찾아보기 모달: 검색결과↔작성중 토글
  const [calcOpen, setCalcOpen] = useState(false); // 미니 단가계산기 창 토글(드래그 이동 가능, 헤더 🧮 버튼).


  // painting=true 면 '도장비 찾아보기' — 도장 포함 명세서 후보만. addLkTag 등 재검색에도 유지된다.
  const lkCtxRef = useRef<{ spec: string; qty: string; client: string; item: string; painting?: boolean }>({
    spec: '',
    qty: '',
    client: '',
    item: '',
    painting: false,
  });
  const [dojangPick, setDojangPick] = useState<{ left: number; top: number } | null>(null); // 도장비찾아보기 행 선택기 위치
  // 도장비 합치기 선택기 — sel = 합칠 행 인덱스(기본 전체). null = 닫힘.
  const [dojangMerge, setDojangMerge] = useState<{ left: number; top: number; sel: number[] } | null>(null);

  const stageRef = useRef<HTMLDivElement>(null);
  const stagewrapRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const zoomRef = useRef(1);
  zoomRef.current = zoom;

  // window 마우스 핸들러가 최신 상태를 읽도록 ref 미러.
  const pinsRef = useRef(pins);
  const activeRef = useRef(active);
  const selPinRef = useRef(selPin);
  const draftRef = useRef(draft);
  const selectedPinRef = useRef<number | null>(null);
  const copyBufRef = useRef<Record<string, string> | null>(null); // Ctrl+C 로 복사한 말풍선 값.
  const modeRef = useRef(mode);
  modeRef.current = mode;
  pinsRef.current = pins;
  activeRef.current = active;
  selPinRef.current = selPin;
  selectedPinRef.current = selectedPin;
  draftRef.current = draft;

  // 전역(stage 밖) 드래그 상태 — 렌더와 무관한 transient.
  const drag = useRef<{ ax: number; ay: number; moved: boolean } | null>(null);
  const pinDrag = useRef<
    { i: number; mx: number; my: number; ax: number; ay: number; lx: number; ly: number; moved: boolean } | null
  >(null);
  // 말풍선(텍스트박스) 자체를 잡아서 이동 — 태그를 핸들로. 점(앵커)은 고정, 말풍선 위치(lx,ly)만 이동.
  const bubbleDrag = useRef<{ i: number; mx: number; my: number; lx: number; ly: number; moved: boolean } | null>(null);
  // 화면 이동(팬) — 가운데 버튼 드래그 또는 손바닥 모드. 시작 시점 pan(px) 캡처.
  const panDrag = useRef<{ sx: number; sy: number; px: number; py: number; btn: number } | null>(null);
  const pointerRef = useRef<{ x: number; y: number } | null>(null); // 최신 마우스 화면좌표(가장자리 자동 팬용)
  const [ghost, setGhost] = useState<{ x: number; y: number; ax: number; ay: number } | null>(null);
  // 글자읽기 영역 드래그 — 시작점(콘텐츠 좌표). 최신 performOcr 는 ref 로 호출(전역 핸들러가 [] deps).
  const ocrDrag = useRef<{ x0: number; y0: number; moved: boolean } | null>(null);
  // 마스크 캔버스(읽을 영역 색칠 = keep-mask). 알파 채널이 곧 마스크. 콘텐츠 해상도(stageW×stageH).
  const maskRef = useRef<HTMLCanvasElement>(null);
  // 되돌리기 스택 — 각 그리기/박스/지우기 직전 마스크 상태(PNG dataURL). 최대 MAX_UNDO.
  const undoRef = useRef<string[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  // 전역 핸들러(스냅샷 push)·버튼/단축키(undo)에서 최신 함수를 ref 로 호출.
  const pushUndoRef = useRef<() => void>(() => {});
  const undoMaskRef = useRef<() => void>(() => {});
  // 연필·지우개 스트로크 진행 상태 — 마지막 점(콘텐츠 좌표) + 현재 스트로크 bbox(첫 영역 중앙 산출용).
  const paintRef = useRef<{
    active: boolean;
    lastX: number;
    lastY: number;
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  } | null>(null);
  // 이번 마스크 세션에서 '첫 번째로 칠한 영역'의 중앙(콘텐츠 좌표). 읽은 뒤 새 말풍선을 여기 만든다.
  const firstAnchorRef = useRef<{ x: number; y: number } | null>(null);
  // 최신 도구/굵기를 전역 핸들러가 읽도록 미러.
  const ocrToolRef = useRef(ocrTool);
  ocrToolRef.current = ocrTool;
  const brushRef = useRef(brush);
  brushRef.current = brush;
  const performOcrRef = useRef<() => void>(() => {});
  const maskHasInkRef = useRef(false);
  maskHasInkRef.current = maskHasInk;
  // 현재 OCR 타깃 말풍선의 색(박스·연필 색을 그 말풍선과 일치). 렌더에서 갱신.
  const ocrColorRef = useRef('#0a9396');

  const cdlg = useCallback((html: string, buttons: DialogButton[]) => setDialog({ html, buttons }), []);

  // ---- 이지폼 실패창 — [실패 원인 복사하기] → 담당자에게 카톡(사용자 2026-11-25). 로그는 화면에 안 띄우고 복사만.
  // 창을 띄울 때 워처 기록을 미리 받아 둔다(버튼 누른 순간 바로 복사되게 — 늦게 받으면 브라우저가 복사를 막음).
  const efLogRef = useRef<{ text: string } | null>(null);
  const efFail = (title: string, msg: string, note: string, buttons: DialogButton[]) => {
    // 못 찾음·취소 같은 정상 결과 → 그냥 안내만(복사 버튼·담당자 안내 없음). 시스템 오류일 때만 복사(사용자 2026-11-26)
    if (isExpectedMiss(title, msg)) {
      cdlg(
        `<b style="font-size:15px">${escH(title)}</b>` +
          `<div style="font-size:13px;margin-top:8px;line-height:1.6">${escH(msg)}</div>` +
          (note ? `<div style="font-size:12px;color:#6b7785;margin-top:6px">${note}</div>` : ''),
        buttons.length ? buttons : [{ label: '확인', sec: true }],
      );
      return;
    }
    efLogRef.current = prepareFailReport(title, msg, `주문: ${order?.orderNumber || '-'} · ${order?.clientCompanyName || ''}`);
    cdlg(
      `<b style="font-size:15px">${escH(title)}</b>` +
        `<div style="font-size:13px;margin-top:8px;line-height:1.6">${escH(msg)}</div>` +
        (note ? `<div style="font-size:12px;color:#6b7785;margin-top:6px">${note}</div>` : '') +
        `<div style="font-size:12px;color:#b45309;margin-top:10px;line-height:1.6">` +
        `<b>[실패 원인 복사하기]</b>를 눌러서 담당자(현우)에게 카톡으로 붙여넣어 전달해주세요.</div>`,
      [
        {
          label: '📋 실패 원인 복사하기',
          fn: () => {
            copyText(efLogRef.current?.text || '');
            cdlg('실패 원인을 복사했어요.<br><span style="font-size:12px;color:#6b7785">카톡 대화창에 붙여넣기(Ctrl+V) 해서 담당자(현우)에게 보내주세요.</span>', [
              { label: '확인' },
            ]);
          },
        },
        ...buttons,
      ],
    );
  };

  // 보기 전용 — 화면 배치·손가락 확대·지시서 그림(viewStage.ts)
  const lay = useViewLayout(viewOnly);
  const [tabletBar] = useState(() => lay.touch && isTabletScreen()); // 태블릿은 버튼을 아래 한 줄에(사용자 2026-12-30)
  const [sheetRatio, setSheetRatio] = useState(0);
  const [viewErr, setViewErr] = useState('');
  const [estReady, setEstReady] = useState(false);
  const fitW = useFitWidth(viewOnly, lay.touch, stagewrapRef, sheetRatio);
  const openSheet = useViewSheet(viewOnly, zoom, stageW, setImgSrc);
  useViewTouch(lay.touch, lay.turned, stagewrapRef, stageRef, zoom, pan, (z, p) => { setZoom(z); setPan(p); });
  useLayoutEffect(() => {
    if (!viewOnly) return;
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setStageW(imgRef.current?.clientWidth || 0);
    setStageH(imgRef.current?.clientHeight || 0);
  }, [viewOnly, fitW]);

  // ---- ?order=ID 진입 시 지시서 이미지 + 저장된 명세서 자동 로드 -----------
  useEffect(() => {
    const id = orderIdProp ?? Number(searchParams.get('order'));
    if (!Number.isFinite(id) || id <= 0) return;
    let alive = true;
    setLoadingImg(true); // 지시서 자동 로드 시작 — 빈화면에 "로딩중" 표시.
    // 보기 전용 — 명세서와 지시서를 같이 받기 시작하고, 지시서를 기다리지 않고 표부터 보여준다.
    const estEarly = viewOnly ? getEstimate(token, id) : null;
    estEarly?.catch(() => {});
    const showSheet = async (o: OrderContext) => {
      const thumb = o.worksheetThumbnailUrl;
      if (thumb) setImgSrc((prev) => prev || thumb); // 선명한 그림이 될 때까지 작은 미리보기
      if (!sheetPdf && !o.worksheetPdfUrl) return;
      try {
        await openSheet(sheetPdf || o.worksheetPdfUrl!);
      } catch (err) {
        console.error('PDF 렌더 실패 — 썸네일', err);
      }
    };
    (async () => {
      try {
        const o = await getOrder(token, id);
        if (!alive || !o) {
          if (alive) setLoadingImg(false);
          if (alive && viewOnly) setViewErr('지시서를 찾지 못했어요');
          return;
        }
        setOrder(o);
        setMode((m) => (m === 'dim' || m === 'led' ? 'hand' : m)); // 새 주문 — 치수/LED 오버레이 모드면 이동으로.
        setDimGeom(null);
        setDimContentBox(null);
        const label = `${o.clientCompanyName || ''} · ${o.title || o.orderNumber}`;
        if (viewOnly) {
          setStatus(label);
          void showSheet(o).finally(() => alive && setLoadingImg(false));
        } else if (o.worksheetPdfUrl) {
          // 화질 우선: 업로드 PDF 1페이지를 고해상 렌더. 실패(CORS 등) 시 썸네일 폴백.
          setStatus(`${label} — 지시서 PDF 고해상 변환 중…`);
          try {
            const dataUrl = await renderPdfFirstPage(o.worksheetPdfUrl);
            if (alive) {
              setImgSrc(dataUrl);
              setStatus(`${label} — 지시서 로드됨`);
            }
          } catch (err) {
            console.error('PDF 렌더 실패 — 썸네일 폴백', err);
            if (alive && o.worksheetThumbnailUrl) {
              setImgSrc(o.worksheetThumbnailUrl);
              setStatus(`${label} — 지시서 로드됨(썸네일)`);
            } else if (alive) {
              setStatus(`${label} — 지시서 이미지를 붙여넣으세요`);
            }
          }
        } else if (o.worksheetThumbnailUrl) {
          setImgSrc(o.worksheetThumbnailUrl);
          setStatus(`${label} — 지시서 로드됨`);
        } else {
          setStatus(`${label} — 지시서 이미지를 붙여넣으세요`);
        }
        if (alive && !viewOnly) setLoadingImg(false); // 이미지 로드 끝(성공/폴백/없음) — 빈화면이면 붙여넣기 안내로 전환.
        // 기존 명세서가 있으면 grid 를 핀(앵커 없는 grid 행)으로 복원.
        const est = await (estEarly ?? getEstimate(token, id));
        if (alive) setEstReady(true);
        // 합친 명세서(여러 주문이 1장 공유)면 상단 표시용으로 주문 목록 보관.
        if (alive) {
          const lo = est?.estimate?.linkedOrders;
          setLinkedOrders(Array.isArray(lo) && lo.length > 1 ? lo : []);
          const sync = est?.estimate?.easyformSync;
          efSyncRef.current = sync && typeof sync === 'object' ? (sync as { efKey?: string }) : null;
          setEfWhere({ client: efSyncRef.current?.efClient || '', biz: efSyncRef.current?.efBiz || '' });
          efPrefRef.current = null;
          if (!viewOnly && !efSyncRef.current?.efBiz) {
            void getEasyformPref(token, id).then((p) => {
              if (alive && p?.biz) efPrefRef.current = { biz: p.biz, client: p.client };
            });
          }
        }
        // 저장된 참고사진 복원(여러 장).
        if (alive && Array.isArray(est?.estimate?.refPhotos)) {
          const rp = (est.estimate.refPhotos as unknown[]).filter((u): u is string => typeof u === 'string' && !!u);
          if (rp.length) {
            setRefList(rp);
            if (!viewOnly || !(sheetPdf || o.worksheetPdfUrl || o.worksheetThumbnailUrl)) setImgSrc((prev) => prev || rp[0]);
          }
        }
        if (alive && est?.estimate?.grid?.length) {
          // 저장된 핀 위치(_ax…)가 있으면 원위치로, 없으면(옛 저장본) 좌상단 계단식 폴백.
          setPins(estGridToPins(est.estimate.grid));
        }
        // 이지폼 저장 자동반영 미리보기 — 저장본 대신 이지폼 줄(추가된 줄 포함)로 표를 채워 보여준다(저장 안 함).
        if (alive && efPreviewRef.current) applyEasyformRows(efPreviewRef.current.rows, 'replace');
        if (alive) markCleanSoon(); // 불러온 그대로 = 저장된 상태(자동 임시저장 기준)
      } catch (e) {
        console.error(e);
        if (alive) setLoadingImg(false);
        if (alive && viewOnly) setViewErr(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, [orderIdProp, searchParams, token, reloadKey]);

  // ---- 붙여넣기 ---------------------------------------------------------
  useEffect(() => {
    // 브라우저가 실제로 그릴 수 있는 이미지인지 확인 — 못 그리면(HEIC·빈 항목·깨진 데이터) X박스가 뜬다.
    const loadImg = (src: string) =>
      new Promise<HTMLImageElement | null>((res) => {
        const im = new Image();
        im.onload = () => res(im.naturalWidth > 0 ? im : null);
        im.onerror = () => res(null);
        im.src = src;
      });
    const canDecode = async (src: string) => !!(await loadImg(src));
    const readAsDataUrl = (f: File) =>
      new Promise<string>((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result));
        r.onerror = () => rej(r.error);
        r.readAsDataURL(f);
      });
    // 참고사진은 보기 전용 — 카톡 원본(3000×4000, PNG 15MB)처럼 큰 건 긴 변 2000px JPG 로 줄여 넣는다(보통 0.5~1MB).
    const REF_MAX_SIDE = 2000;
    const toRefDataUrl = async (f: File): Promise<string | null> => {
      const blobUrl = URL.createObjectURL(f);
      try {
        const im = await loadImg(blobUrl);
        if (!im) return null;
        const w = im.naturalWidth;
        const h = im.naturalHeight;
        const scale = Math.min(1, REF_MAX_SIDE / Math.max(w, h));
        // 이미 작고 가벼우면 원본 그대로(화질 손실 없음).
        if (scale === 1 && f.size <= 1.5 * 1024 * 1024) return await readAsDataUrl(f);
        const cw = Math.max(1, Math.round(w * scale));
        const ch = Math.max(1, Math.round(h * scale));
        const cv = document.createElement('canvas');
        cv.width = cw;
        cv.height = ch;
        const ctx = cv.getContext('2d');
        if (!ctx) return await readAsDataUrl(f);
        ctx.fillStyle = '#fff'; // 투명 PNG → JPG 시 검은 배경 방지.
        ctx.fillRect(0, 0, cw, ch);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(im, 0, 0, cw, ch);
        const out = cv.toDataURL('image/jpeg', 0.86);
        cv.width = cv.height = 0; // 큰 캔버스 메모리 바로 반납.
        return out;
      } finally {
        URL.revokeObjectURL(blobUrl);
      }
    };
    // 카톡처럼 '꺼낼 때 만들어 주는' 클립보드는 첫 번째에 덜 들어올 수 있어 — 한 번 더 비동기 API 로 읽는다.
    const readClipboardAgain = async (): Promise<File[]> => {
      try {
        const out: File[] = [];
        for (const ci of await navigator.clipboard.read()) {
          const t = ci.types.find((x) => x.startsWith('image/'));
          if (t) {
            const b = await ci.getType(t);
            if (b.size > 0) out.push(new File([b], 'clip', { type: t }));
          }
        }
        return out;
      } catch {
        return [];
      }
    };
    if (viewOnly) return;
    const onPaste = async (e: ClipboardEvent) => {
      const cd = e.clipboardData;
      if (!cd) return;
      // 이지폼 명세서(easyform_to_web.bat 결과) — 표식 있는 글자면 입력칸 안이어도 표 전체로 넣는다.
      const efRows = parseEasyformRef.current(cd.getData('text/plain') || '', true);
      if (efRows) {
        e.preventDefault();
        importEasyformRef.current(efRows);
        return;
      }
      // 후보: 이미지 항목 전부 + 파일(탐색기에서 복사한 사진) — 첫 항목이 못 읽는 형식이어도 다음 걸 시도.
      const files: File[] = [];
      for (const i of [...cd.items]) {
        if (i.kind === 'file' && i.type.startsWith('image')) {
          const f = i.getAsFile();
          if (f && f.size > 0) files.push(f);
        }
      }
      for (const f of [...cd.files]) {
        if (f.type.startsWith('image') && f.size > 0 && !files.some((x) => x.size === f.size && x.type === f.type)) files.push(f);
      }
      // 웹페이지에서 복사하면 이미지 대신 HTML(<img src>)만 오는 경우가 있다.
      const html = cd.getData('text/html');
      // (입력칸에 글자 붙여넣는 중이면 HTML 쪽은 건드리지 않음)
      const tg = e.target as HTMLElement | null;
      const inEditable = !!tg && (tg.tagName === 'INPUT' || tg.tagName === 'TEXTAREA' || tg.isContentEditable);
      const htmlSrc = html && !inEditable ? /<img[^>]+src=["']([^"']+)["']/i.exec(html)?.[1] : undefined;
      if (!files.length && !htmlSrc) return;

      // 붙여넣은 '순간' 바로 묻는다 — 큰 사진은 읽고 줄이는 데 1초쯤 걸려서, 다 끝난 뒤 창이 뜨면 렉인 줄 알고 또 붙여넣게 됨.
      // 무거운 작업(읽기·축소·검증)은 [추가하기]를 누른 뒤에.
      if (pasteBusyRef.current) return; // 불러오는 중 또 붙여넣기 → 무시.
      cdlg(
        `<b style="font-size:15px">참고사진을 추가하시겠습니까?</b>` +
          `<div style="font-size:12px;color:#6b7785;margin-top:6px">추가하면 이 사진을 보면서 명세서를 작성할 수 있어요. ` +
          `작성 후 상단 [지시서] 전환 → 표의 번호 동그라미를 사진 위로 드래그하면 그 칸 말풍선이 생깁니다.</div>`,
        [
          {
            label: '추가하기',
            fn: () => {
              void loadPasted(files, htmlSrc);
            },
          },
          { label: '취소', sec: true },
        ],
      );
    };

    const loadPasted = async (files: File[], htmlSrc: string | undefined) => {
      pasteBusyRef.current = true;
      cdlg(`<b style="font-size:15px">사진 불러오는 중…</b>` +
        `<div style="font-size:12px;color:#6b7785;margin-top:6px">큰 사진은 가볍게 줄여서 넣고 있어요. 잠시만요.</div>`, []);
      // 로딩 창이 먼저 그려지도록 한 프레임 양보.
      await new Promise((r) => setTimeout(r, 30));
      try {
        const tryFiles = async (fs: File[]) => {
          for (const f of fs) {
            try {
              const u = await toRefDataUrl(f);
              if (u && (await canDecode(u))) return u;
            } catch {
              /* 다음 후보 */
            }
          }
          return null;
        };
        let dataUrl = await tryFiles(files);
        if (!dataUrl && files.length) dataUrl = await tryFiles(await readClipboardAgain());
        if (!dataUrl && htmlSrc && /^(data:image|https?:)/i.test(htmlSrc) && (await canDecode(htmlSrc))) dataUrl = htmlSrc;
        if (!dataUrl) {
          const heic = files.some((f) => /heic|heif/i.test(f.type) || /\.(heic|heif)$/i.test(f.name));
          cdlg(
            `<b style="font-size:15px">이 사진은 붙여넣을 수 없어요</b>` +
              `<div style="font-size:12px;color:#6b7785;margin-top:6px">` +
              (heic
                ? '폰 사진(HEIC) 형식은 브라우저가 읽지 못합니다. 사진을 화면에 띄운 뒤 캡처(Win+Shift+S)해서 붙여넣거나 JPG로 저장해 주세요.'
                : '브라우저가 읽을 수 없는 이미지 형식이에요. 사진을 화면에 띄운 뒤 캡처(Win+Shift+S)해서 붙여넣어 주세요.') +
              `</div>`,
            [{ label: '확인' }],
          );
          return;
        }
        const pasted = dataUrl;
        setDialog(null);
        const next = [...refsRef.current, pasted]; // 기존 참고사진 뒤에 추가(덮어쓰지 않음).
        setRefList(next);
        setImgSrc((prev) => prev || pasted); // 지시서가 없으면 이 사진을 지시서로도 사용(말풍선 캔버스 확보).
        setView(quoteCountRef.current + next.length); // 방금 넣은 사진을 바로 띄워 보면서 작성.
        setStatus(`참고사진 ${next.length}장 · 좌우 화살표로 넘겨보기 · 임시저장/이지폼 입력 때 같이 저장돼요`);
      } finally {
        pasteBusyRef.current = false;
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  // ---- 전역 마우스 무브/업 (스테이지 드래그 + 핀 드래그) ------------------
  useEffect(() => {
    // 콘텐츠(이미지) 좌표 — 확대(zoom) 중이면 화면 px 를 zoom 으로 나눠 원본 좌표로 환산.
    const localXY = (e: MouseEvent) => {
      const st = stageRef.current?.getBoundingClientRect();
      const z = zoomRef.current || 1;
      return { x: (e.clientX - (st?.left ?? 0)) / z, y: (e.clientY - (st?.top ?? 0)) / z };
    };
    const onMove = (e: MouseEvent) => {
      const z = zoomRef.current || 1;
      pointerRef.current = { x: e.clientX, y: e.clientY };
      // 팬(가운데버튼/손바닥)을 최우선 — 좌클릭 박스/칠 드래그 중에도 가운데버튼으로 화면 이동.
      if (panDrag.current) {
        const pd = panDrag.current;
        setPan({ x: pd.px + (e.clientX - pd.sx), y: pd.py + (e.clientY - pd.sy) });
        return;
      }
      // 연필·지우개 — 마지막점→현재점 선분을 마스크에 칠한다(콘텐츠 좌표).
      if (paintRef.current?.active) {
        const { x, y } = localXY(e);
        const m = maskRef.current;
        const mctx = m?.getContext('2d');
        const pr = paintRef.current;
        if (mctx) {
          // 콘텐츠 굵기 = 화면px/zoom, 백킹 좌표·굵기는 ×MASK_SS(슈퍼샘플).
          const lw = ((BRUSH_SCREEN_PX[brushRef.current] || 26) / z) * MASK_SS;
          const tool = ocrToolRef.current === 'eraser' ? 'eraser' : 'pencil';
          paintMaskSegment(mctx, pr.lastX * MASK_SS, pr.lastY * MASK_SS, x * MASK_SS, y * MASK_SS, tool, lw, ocrColorRef.current);
        }
        pr.lastX = x;
        pr.lastY = y;
        if (x < pr.minX) pr.minX = x;
        if (x > pr.maxX) pr.maxX = x;
        if (y < pr.minY) pr.minY = y;
        if (y > pr.maxY) pr.maxY = y;
        return;
      }
      if (ocrDrag.current) {
        const { x, y } = localXY(e);
        const od = ocrDrag.current;
        if (Math.abs(x - od.x0) > 3 || Math.abs(y - od.y0) > 3) od.moved = true;
        setOcrSel({ x: Math.min(x, od.x0), y: Math.min(y, od.y0), w: Math.abs(x - od.x0), h: Math.abs(y - od.y0) });
        return;
      }
      if (drag.current) {
        const { x, y } = localXY(e);
        if (Math.abs(x - drag.current.ax) > 4 || Math.abs(y - drag.current.ay) > 4) drag.current.moved = true;
        if (drag.current.moved) setGhost({ x, y, ax: drag.current.ax, ay: drag.current.ay });
        else setGhost(null);
      } else if (pinDrag.current) {
        const dx = (e.clientX - pinDrag.current.mx) / z;
        const dy = (e.clientY - pinDrag.current.my) / z;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) pinDrag.current.moved = true;
        const pd = pinDrag.current;
        setPins((prev) =>
          prev.map((p, i) => {
            if (i !== pd.i) return p;
            const np = { ...p, ax: pd.ax + dx, ay: pd.ay + dy };
            if (!p.dragged) {
              np.lx = pd.lx + dx;
              np.ly = pd.ly + dy;
            }
            return np;
          }),
        );
      } else if (bubbleDrag.current) {
        const bd = bubbleDrag.current;
        const dx = (e.clientX - bd.mx) / z;
        const dy = (e.clientY - bd.my) / z;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) bd.moved = true;
        setPins((prev) =>
          prev.map((p, idx) => {
            if (idx !== bd.i) return p;
            // 말풍선만 이동(점 고정). 제자리 말풍선을 끌면 리더선 핀으로 전환.
            return { ...p, lx: bd.lx + dx, ly: bd.ly + dy, dragged: bd.moved ? true : p.dragged };
          }),
        );
      }
    };
    const onUp = (e: MouseEvent) => {
      // 팬 종료 — 팬을 시작한 그 버튼이 떼졌을 때만(좌클릭 박스/칠 드래그는 유지).
      if (panDrag.current && e.button === panDrag.current.btn) {
        panDrag.current = null;
        return;
      }
      if (e.button !== 0) return; // 이하 좌클릭 떼기만 — 박스/칠/핀 확정.
      // 연필·지우개 스트로크 종료.
      if (paintRef.current?.active) {
        const pr = paintRef.current;
        paintRef.current = null;
        if (ocrToolRef.current === 'eraser') {
          // 지우개는 칠을 더하지 않는다 → 지운 뒤 남은 칠이 있을 때만 ✓/✕ 활성.
          const ink = maskHasAnyInk(maskRef.current);
          setMaskHasInk(ink);
          if (!ink) setConfirmAt(null);
        } else {
          // 연필 = 칠 추가. 이번 세션 첫 영역이면 그 스트로크 bbox 중앙을 앵커로(새 말풍선 위치).
          if (!firstAnchorRef.current) {
            firstAnchorRef.current = { x: (pr.minX + pr.maxX) / 2, y: (pr.minY + pr.maxY) / 2 };
          }
          setMaskHasInk(true);
          setConfirmAt({ x: pr.lastX, y: pr.lastY }); // 펜 뗀 지점 = 마지막 칠한 점
        }
        return;
      }
      if (ocrDrag.current) {
        const { x, y } = localXY(e);
        const od = ocrDrag.current;
        ocrDrag.current = null;
        setOcrSel(null);
        const rect = { x: Math.min(x, od.x0), y: Math.min(y, od.y0), w: Math.abs(x - od.x0), h: Math.abs(y - od.y0) };
        // 박스 = 그 영역을 '읽을 영역'으로 마스크에 채움(즉시 읽지 않음). 너무 작으면 무시.
        if (od.moved && rect.w > 8 && rect.h > 8) {
          const m = maskRef.current;
          const mctx = m?.getContext('2d');
          if (mctx) {
            pushUndoRef.current(); // 박스 채우기 직전 상태 저장(되돌리기).
            mctx.save();
            mctx.globalCompositeOperation = 'source-over';
            mctx.fillStyle = ocrColorRef.current; // 말풍선 색.
            mctx.fillRect(rect.x * MASK_SS, rect.y * MASK_SS, rect.w * MASK_SS, rect.h * MASK_SS);
            mctx.restore();
            // 이번 세션 첫 영역이면 박스 중앙을 앵커로(새 말풍선 위치).
            if (!firstAnchorRef.current) {
              firstAnchorRef.current = { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
            }
            setMaskHasInk(true);
            setConfirmAt({ x, y }); // 박스 뗀 지점(끝 모서리) 기준 우측상단
          }
        }
        return;
      }
      if (drag.current) {
        const { x, y } = localXY(e);
        const dr = drag.current.moved;
        const ax = drag.current.ax;
        const ay = drag.current.ay;
        setGhost(null);
        drag.current = null;
        // 클릭만으로는 핀 생성 안 함 — 드래그(리더선)로만 생성. (제자리 말풍선 경계 문제 회피.)
        if (!dr) return;
        setSelPin(null);
        // 생성 즉시 입력칸 열기(품목코드부터). 이후 말풍선 더블클릭으로 다시 편집 가능.
        setPins((prev) => {
          const next = [...prev, { ax, ay, lx: x, ly: y, dragged: true, vals: {}, fi: 0 }];
          setActive(next.length - 1);
          return next;
        });
        setDraft('');
      } else if (pinDrag.current) {
        const pd = pinDrag.current;
        if (!pd.moved) {
          // 입력 중인 핀의 점을 클릭하면 입력을 닫고 삭제버튼을 띄운다(삭제버튼은 active 핀엔 안 뜨므로).
          if (activeRef.current === pd.i) setActive(null);
          setSelPin((s) => (s === pd.i ? null : pd.i));
        } else {
          // 점을 끌어다 놓음 → 아직 말풍선이 없던(수기) 핀이면 그때 말풍선을 펼친다.
          // 점 '우상단'에, 우측 공간이 부족하면 '좌상단'에(번호 동그라미 드롭과 동일 규칙).
          setPins((prev) =>
            prev.map((p, i) => {
              if (i !== pd.i || p.dragged) return p;
              const z2 = zoomRef.current || 1;
              const off = 70 / z2;
              const halfW = 180 / z2;
              const dw = imgRef.current?.clientWidth ?? 0;
              let lx = p.ax + off;
              const ly = p.ay - off;
              if (dw && lx + halfW > dw) lx = p.ax - off;
              return { ...p, lx, ly, dragged: true };
            }),
          );
        }
        pinDrag.current = null;
      } else if (bubbleDrag.current) {
        if (!bubbleDrag.current.moved) setSelectedPin(bubbleDrag.current.i); // 클릭=복사용 선택
        bubbleDrag.current = null;
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  // 입력 단계(active 핀의 fi)가 바뀌면 그 필드 기존값을 입력칸에 prefill + 전체선택/포커스 → 타자 즉시 교체.
  // deps 는 [active, activeFi] 만 — 우측 grid 편집(vals 변경)으로는 fi 가 안 변해 포커스를 빼앗지 않는다.
  const activeFi = active != null ? pins[active]?.fi : undefined;
  useEffect(() => {
    if (active == null) return;
    const p = pinsRef.current[active];
    if (!p || p.fi >= FIELDS.length) return;
    const cur = p.vals[FIELDS[p.fi]] || '';
    setDraft(FIELDS[p.fi] === '단가' ? formatWon(cur) : cur);
    setAcIdx(-1); // 단계 바뀌면 자동완성 하이라이트 리셋.
    const id = requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) {
        // preventScroll — 입력칸이 화면 밖(확대/가장자리)에 생겨도 브라우저가 그걸 보이게
        // 모달/페이지를 스크롤해 툴바가 밀려나가지 않게 한다.
        el.focus({ preventScroll: true });
        el.select();
      }
    });
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, activeFi]);

  // 자동완성 하이라이트가 바뀌면 그 항목을 드롭다운 안에 보이게 스크롤(키보드 ↓ 로 5개 너머 탐색).
  useEffect(() => {
    if (acIdx < 0) return;
    acDropRef.current?.querySelector('.aq-acitem.on')?.scrollIntoView({ block: 'nearest' });
  }, [acIdx]);

  // 우측 표 품목코드 드롭다운도 동일 — 키보드 ↓↑ 로 하이라이트가 5개 너머로 가면 따라 스크롤.
  useEffect(() => {
    if (!gridAc || gridAc.idx < 0) return;
    gridAcRef.current?.querySelector('.aq-acitem.on')?.scrollIntoView({ block: 'nearest' });
  }, [gridAc?.idx]);

  // 단가찾아보기 모달 검색창 드롭다운도 동일 — 품목코드 칸처럼 키보드 ↓↑ 로 5개 너머 탐색 시
  // 하이라이트(.on)를 따라 리스트가 스크롤되게(예전엔 ref 가 없어 5행 아래로는 못 봤다).
  useEffect(() => {
    if (lkAcIdx < 0) return;
    lkAcRef.current?.querySelector('.aq-acitem.on')?.scrollIntoView({ block: 'nearest' });
  }, [lkAcIdx]);

  // 드롭다운은 입력칸을 밀지 않고 아래로 연다(절대배치). 단, 사진 영역 아래 공간이 부족하면 위로.
  // 입력칸/스테이지의 화면 좌표를 재 비교 — 말풍선 scale(1/zoom) 까지 반영된 실측값을 쓴다.
  useLayoutEffect(() => {
    const inp = inputRef.current,
      stage = stagewrapRef.current;
    if (!inp || !stage) return;
    const ir = inp.getBoundingClientRect(),
      sr = stage.getBoundingClientRect();
    const dh = acDropRef.current?.offsetHeight || 210; // 펼친 드롭다운 높이(없으면 추정).
    const below = sr.bottom - ir.bottom,
      above = ir.top - sr.top;
    setAcAbove(below < dh + 10 && above > below);
  }, [active, draft]);

  // 창 크기 변경 시 표시 이미지 폭 갱신(말풍선 flip 판정용).
  useEffect(() => {
    const onResize = () => {
      setStageW(imgRef.current?.clientWidth || 0);
      setStageH(imgRef.current?.clientHeight || 0);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // 새 이미지 로드 시 줌/이동 초기화.
  useEffect(() => {
    if (viewOnly) return; // 보기 전용은 같은 지시서가 더 선명한 그림으로 바뀔 뿐 — 확대한 자리 그대로
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [imgSrc, viewOnly]);

  // 휠 = 포커스 확대/축소(커서 지점 고정). 핀 드래그는 그대로(좌표는 zoom 으로 변환).
  useEffect(() => {
    const el = stagewrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!imgSrc) return;
      // 품목코드 자동완성 드롭다운 위에서 휠 = 드롭다운 스크롤(줌 아님). preventDefault 전에 양보.
      if ((e.target as HTMLElement | null)?.closest?.('.aq-acdrop')) return;
      e.preventDefault();
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect) return;
      const z = zoomRef.current;
      const cux = (e.clientX - rect.left) / z; // 커서 아래 콘텐츠 좌표
      const cuy = (e.clientY - rect.top) / z;
      // LED 2단계(빈 캔버스)에선 1배 밑으로도 축소 허용 — 여백 흰색으로 더 멀리 볼 수 있게.
      const minZ = ledPlacingRef.current ? 0.15 : 1;
      const z2 = Math.max(minZ, Math.min(10, z * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
      if (z2 === z) return;
      if (z2 === 1 && !ledPlacingRef.current) setPan({ x: 0, y: 0 });
      else setPan((prev) => ({ x: prev.x + cux * (z - z2), y: prev.y + cuy * (z - z2) }));
      setZoom(z2);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [imgSrc]);

  // LED 2단계 진입 시 줌/팬 리셋 — 선택 벡터는 LedOverlay 가 빈 캔버스(stageW×stageH) 정중앙에 새로 배치하므로,
  // 스테이지 변형(확대/이동)을 1/0 으로 되돌려 그 중앙 배치가 화면 중앙에 그대로 보이게 한다.
  useEffect(() => {
    if (ledPlacing) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
    }
  }, [ledPlacing]);

  // 가장자리 자동 팬 — 확대 상태에서 박스/칠을 그리다 마우스를 지시서(뷰포트) 끝에 대면
  // 그 방향으로 조금씩 화면을 이동(좌클릭 유지한 채). 박스를 화면 밖까지 이어 그릴 수 있게.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const drawing = !!ocrDrag.current || !!paintRef.current?.active;
      if (!drawing || panDrag.current || zoomRef.current <= 1) return; // 가운데버튼 팬 중이면 양보.
      const wrap = stagewrapRef.current?.getBoundingClientRect();
      const p = pointerRef.current;
      if (!wrap || !p) return;
      const EDGE = 48,
        STEP = 16; // 가장자리 48px 안에 들어오면 프레임당 16px 씩 그 방향으로.
      let dx = 0,
        dy = 0;
      if (p.x > wrap.right - EDGE) dx = -STEP;
      else if (p.x < wrap.left + EDGE) dx = STEP;
      if (p.y > wrap.bottom - EDGE) dy = -STEP;
      else if (p.y < wrap.top + EDGE) dy = STEP;
      if (!dx && !dy) return;
      setPan((prev) => ({ x: prev.x + dx, y: prev.y + dy }));
      // 팬 후(다음 프레임 stage 이동)를 미리 반영해 커서 아래 콘텐츠 좌표로 박스/스트로크를 이어붙인다.
      const st = stageRef.current?.getBoundingClientRect();
      const z = zoomRef.current || 1;
      const x = (p.x - ((st?.left ?? 0) + dx)) / z;
      const y = (p.y - ((st?.top ?? 0) + dy)) / z;
      if (ocrDrag.current) {
        const od = ocrDrag.current;
        od.moved = true;
        setOcrSel({ x: Math.min(x, od.x0), y: Math.min(y, od.y0), w: Math.abs(x - od.x0), h: Math.abs(y - od.y0) });
      } else if (paintRef.current?.active) {
        const pr = paintRef.current;
        const mctx = maskRef.current?.getContext('2d');
        if (mctx) {
          const lw = ((BRUSH_SCREEN_PX[brushRef.current] || 26) / z) * MASK_SS;
          const tool = ocrToolRef.current === 'eraser' ? 'eraser' : 'pencil';
          paintMaskSegment(mctx, pr.lastX * MASK_SS, pr.lastY * MASK_SS, x * MASK_SS, y * MASK_SS, tool, lw, ocrColorRef.current);
        }
        pr.lastX = x;
        pr.lastY = y;
        if (x < pr.minX) pr.minX = x;
        if (x > pr.maxX) pr.maxX = x;
        if (y < pr.minY) pr.minY = y;
        if (y > pr.maxY) pr.maxY = y;
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // 말풍선 복사/붙여넣기 — 말풍선 클릭(선택) 후 Ctrl+C 로 값 복사, 다른 말풍선(선택/활성)에서 Ctrl+V 로 붙여넣기.
  // grid 등 다른 입력칸(텍스트박스)에서는 기본 복사/붙여넣기 동작을 유지.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      // Ctrl+Z = 글자수 마스크 되돌리기(입력칸 타이핑 중이 아닐 때).
      if (k === 'z' && modeRef.current === 'ocr') {
        const ae0 = document.activeElement as HTMLElement | null;
        if (ae0 && (ae0.tagName === 'INPUT' || ae0.tagName === 'TEXTAREA')) return;
        e.preventDefault();
        undoMaskRef.current();
        return;
      }
      if (k !== 'c' && k !== 'v') return;
      const ae = document.activeElement as HTMLElement | null;
      const isPinInput = ae === inputRef.current;
      const isOtherInput = !!ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA') && !isPinInput;
      if (isOtherInput) return; // grid 등은 기본 복붙.
      if (k === 'c') {
        const src = activeRef.current != null ? activeRef.current : selectedPinRef.current;
        const p = src != null ? pinsRef.current[src] : null;
        if (p) {
          copyBufRef.current = { ...p.vals };
          e.preventDefault();
        }
      } else {
        const target = activeRef.current != null ? activeRef.current : selectedPinRef.current;
        if (copyBufRef.current && target != null) {
          e.preventDefault();
          const buf = copyBufRef.current;
          setPins((prev) => prev.map((p, idx) => (idx === target ? { ...p, vals: { ...buf }, fi: FIELDS.length } : p)));
          setActive(null);
          setDraft('');
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // 글자AI 일일 한도 — 진입 시(마운트) + 모드 전환 시 서버에서 '오늘 남은 횟수'를 새로 받아온다.
  useEffect(() => {
    getVisionQuota(token).then((q) => q && setVisionQuota(q));
  }, [token, mode]);

  // 마스크 캔버스 크기를 표시 이미지(콘텐츠)에 맞춘다. 캔버스 width/height 변경은 내용을 비우므로
  // 새 이미지/리사이즈 시 마스크가 초기화된다.
  useEffect(() => {
    const m = maskRef.current;
    if (!m) return;
    // 백킹 해상도 = 표시 px × MASK_SS (확대해도 선명). CSS 표시 크기는 인라인 style 로 표시 px.
    const bw = Math.round(stageW * MASK_SS);
    const bh = Math.round(stageH * MASK_SS);
    if (m.width !== bw || m.height !== bh) {
      m.width = bw;
      m.height = bh;
    }
    undoRef.current = [];
    firstAnchorRef.current = null;
    setCanUndo(false);
    setMaskHasInk(false);
  }, [stageW, stageH]);

  // 글자수 모드에서 Enter = [읽기]. 입력칸에 포커스 중이면 무시(말풍선 입력 방해 방지).
  useEffect(() => {
    if (mode !== 'ocr') return undefined;
    const onEnter = (e: KeyboardEvent) => {
      if (e.key !== 'Enter') return;
      const ae = document.activeElement as HTMLElement | null;
      if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')) return;
      if (!maskHasInkRef.current) return;
      e.preventDefault();
      performOcrRef.current();
    };
    window.addEventListener('keydown', onEnter);
    return () => window.removeEventListener('keydown', onEnter);
  }, [mode]);

  // 단축키 1/2 = 지시서이동 / 글자AI 모드. 입력칸에 타이핑 중이면 무시(숫자 입력 보존).
  // (옛 2=말풍선 작성은 비활성화 — 말풍선은 우측 명세서의 번호를 끌어다 놓을 때만 생긴다.)
  useEffect(() => {
    const onNum = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key !== '1' && e.key !== '2' && e.key !== '3') return;
      const ae = document.activeElement as HTMLElement | null;
      if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable)) return;
      if (viewOnly && e.key === '3') return; // 글자AI 는 말풍선·수량을 적는 기능
      e.preventDefault();
      if (e.key === '1') {
        setMode('hand'); // 1 = 지시서 이동
      } else if (e.key === '2') {
        setMode((m) => (m === 'dim' ? 'hand' : 'dim')); // 2 = 치수(토글)
      } else if (modeRef.current === 'ocr') {
        // 3 = 글자AI. 이미 글자AI 모드면 재입력 = 박스→연필→지우개 순환.
        setOcrTool((t) => (t === 'box' ? 'pencil' : t === 'pencil' ? 'eraser' : 'box'));
      } else {
        setMode('ocr'); // 3 = 글자AI
      }
    };
    window.addEventListener('keydown', onNum);
    return () => window.removeEventListener('keydown', onNum);
  }, []);

  // 삭제버튼(selPin)이 열린 상태에서 점/삭제버튼 외 다른 곳을 누르면 닫는다.
  // 점·삭제버튼은 onMouseDown 에서 stopPropagation 하므로 이 window 리스너에 안 잡힌다.
  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (selPinRef.current == null) return;
      const t = e.target as HTMLElement | null;
      if (t && t.closest && t.closest('.aq-dot, .aq-pindel')) return;
      setSelPin(null);
    };
    window.addEventListener('mousedown', onDocDown);
    return () => window.removeEventListener('mousedown', onDocDown);
  }, []);

  // 표 동그라미 삭제버튼이 열린 상태에서 그 숫자/삭제버튼 외 다른 곳을 누르면 닫는다.
  useEffect(() => {
    if (gridDel == null) return undefined;
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && t.closest && t.closest('.rnum, .rnum-del')) return;
      setGridDel(null);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [gridDel]);

  const startStageDrag = (e: React.MouseEvent) => {
    if (!imgSrc) return;
    // 지시서를 클릭하면 명세서(grid 등) 텍스트박스의 포커스를 푼다. preventDefault 로 기본 blur 가
    // 막히므로 명시적으로 처리. 단, 말풍선 입력칸(inputRef)은 유지(작성 흐름 보존).
    const ae = document.activeElement as HTMLElement | null;
    if (ae && ae !== inputRef.current && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable)) {
      ae.blur();
    }
    // 참고사진 보기 중 — 지시서 편집(핀 생성·칠하기) 금지. 확대 상태면 팬만 허용(참고사진 둘러보기).
    if (showRef) {
      if (zoomRef.current > 1 && (e.button === 1 || mode === 'hand')) {
        e.preventDefault();
        panDrag.current = { sx: e.clientX, sy: e.clientY, px: pan.x, py: pan.y, btn: e.button };
      }
      return;
    }
    // 가운데(휠) 버튼 = 모든 모드(커서·손바닥·글자수)에서 화면 이동(확대 상태에서만).
    // 글자수의 박스/연필/지우개로 작업하면서도 휠버튼 드래그로 패닝할 수 있게 최상단에서 처리.
    if (e.button === 1) {
      // LED 계산 모드는 빈 캔버스를 1배 이하로도 축소해 보므로 줌 상관없이 휠클릭 팬 허용.
      if (zoomRef.current > 1 || modeRef.current === 'led') {
        e.preventDefault();
        panDrag.current = { sx: e.clientX, sy: e.clientY, px: pan.x, py: pan.y, btn: e.button };
      }
      return;
    }
    // 글자수 모드 = 박스(읽을영역 채움) / 연필(칠) / 지우개(빼기). 떼는 즉시 읽지 않고 [읽기] 로 호출.
    if (mode === 'ocr') {
      if (e.button !== 0) return;
      e.preventDefault();
      const st = stageRef.current?.getBoundingClientRect();
      const z = zoomRef.current || 1;
      const x = (e.clientX - (st?.left ?? 0)) / z;
      const y = (e.clientY - (st?.top ?? 0)) / z;
      if (ocrTool === 'pencil' || ocrTool === 'eraser') {
        pushUndoRef.current(); // 스트로크 직전 상태 저장(되돌리기).
        // 시작점에 점 하나(선분 길이 0) 찍어 클릭만으로도 칠해지게.
        const mctx = maskRef.current?.getContext('2d');
        if (mctx) {
          const lw = ((BRUSH_SCREEN_PX[brushRef.current] || 26) / z) * MASK_SS;
          paintMaskSegment(mctx, x * MASK_SS, y * MASK_SS, x * MASK_SS, y * MASK_SS, ocrTool === 'eraser' ? 'eraser' : 'pencil', lw, ocrColorRef.current);
        }
        paintRef.current = { active: true, lastX: x, lastY: y, minX: x, minY: y, maxX: x, maxY: y };
        return;
      }
      ocrDrag.current = { x0: x, y0: y, moved: false };
      return;
    }
    // 가운데(휠) 버튼 드래그 또는 손바닥 모드 = 화면 이동(팬). 확대 상태에서만.
    if (e.button === 1 || mode === 'hand') {
      if (zoomRef.current > 1) {
        e.preventDefault();
        panDrag.current = { sx: e.clientX, sy: e.clientY, px: pan.x, py: pan.y, btn: e.button };
      }
      return;
    }
    if (e.button !== 0) return;
    // 삭제버튼(selPin)이 열려 있으면 사진 클릭은 "삭제버튼 닫기"로만.
    if (selPinRef.current != null) {
      setSelPin(null);
      return;
    }
    // 지시서 위 좌클릭/드래그로 새 핀·말풍선을 만드는 기능은 비활성화 — 작성은 우측 명세서로만 하고,
    // 그 행의 번호 동그라미를 끌어다 지시서에 놓을 때만(onBadgeDrop) 핀+말풍선이 생긴다.
  };

  const startPinDrag = (e: React.MouseEvent, i: number) => {
    if (viewOnly) return;
    e.preventDefault();
    e.stopPropagation();
    const p = pins[i];
    pinDrag.current = { i, mx: e.clientX, my: e.clientY, ax: p.ax, ay: p.ay, lx: p.lx, ly: p.ly, moved: false };
  };

  // 말풍선(텍스트박스) 잡아서 이동 — 태그가 핸들. 점은 고정, 말풍선 위치만 이동.
  const startBubbleDrag = (e: React.MouseEvent, i: number) => {
    if (viewOnly) return;
    e.preventDefault();
    e.stopPropagation();
    const p = pins[i];
    bubbleDrag.current = { i, mx: e.clientX, my: e.clientY, lx: p.lx, ly: p.ly, moved: false };
  };

  const closeActive = () => {
    setActive(null);
    setDraft('');
  };

  // 현재 필드(fi)를 커밋하고 다음 필드로. 마지막이면 닫는다. (다음 필드 기존값 prefill+선택은 포커스 effect 가.)
  const commitDraft = (override?: string) => {
    if (active == null) return;
    const cur = pinsRef.current[active];
    const val = efClip(cur ? FIELDS[cur.fi] : '', (override ?? draft).trim()); // 이지폼 칸 바이트 제한
    // 규격을 막 입력했고 계산 가능한 품목코드(아크릴·포맥스·고무스카시)면 → 단가만 자동 채우고
    // 수량 단계로 진행. 수량(글자수)은 사용자가 직접 입력(품목을 줄여 쓰는 경우가 많아 자동계산 금지).
    // OCR(글자수)로 만든 핀은 수량이 이미 채워져 있어 그 단계에서 Enter 로 확인만 하면 된다.
    if (cur && FIELDS[cur.fi] === '규격') {
      const auto = computeAuto(cur.vals['품목코드'] || '', cur.vals['품목'] || '', val);
      if (auto) {
        // 혼합 합산(note)은 수량까지 1로 확정 → 행 완료. 그 외는 단가만 채우고 수량 입력으로.
        setPins((prev) =>
          prev.map((p, i) =>
            i === active
              ? {
                  ...p,
                  vals: {
                    ...p.vals,
                    규격: val,
                    단가: String(auto.unit),
                    ...(auto.note ? { 수량: String(auto.qty) } : {}),
                  },
                  fi: auto.note ? FIELDS.length : p.fi + 1,
                  sumParts: auto.parts,
                }
              : p,
          ),
        );
        if (auto.note) setActive(null);
        return;
      }
    }
    setPins((prev) => {
      const next = prev.map((p, i) => {
        if (i !== active) return p;
        // 품목을 고쳐도 수량은 그대로(사용자 지시 2026-11-09 — 가격을 다 적은 뒤 품목만 고치면 수량이
        // 글자수로 바뀌어 금액이 틀어졌음). 수량은 직접 입력하거나 품목 글자를 수량칸에 붙여넣어 센다.
        const nv = { ...p.vals, [FIELDS[p.fi]]: val };
        const np = { ...p, vals: nv, fi: p.fi + 1 };
        if (np.splitPending && FIELDS[np.fi - 1] === '품목') {
          np.fi = FIELDS.indexOf('단가');
          np.splitPending = false;
        }
        return np;
      });
      if (next[active] && next[active].fi >= FIELDS.length) setActive(null);
      return next;
    });
  };

  const onInputKey = (e: React.KeyboardEvent) => {
    const p = active != null ? pins[active] : null;
    const isCode = !!p && FIELDS[p.fi] === '품목코드';
    // 품목코드 자동완성 — 드롭다운 탐색(↓↑) / 제안 적용(Enter) / 그대로(→).
    if (isCode) {
      const ms = matchCodes(draft);
      if (e.key === 'ArrowDown' && ms.length) {
        e.preventDefault();
        setAcIdx((i) => Math.min(i + 1, ms.length - 1));
        return;
      }
      if (e.key === 'ArrowUp' && ms.length) {
        e.preventDefault();
        setAcIdx((i) => Math.max(i - 1, -1));
        return;
      }
      if (e.key === 'ArrowRight' && acIdx >= 0) {
        // 제안 무시하고 그대로 작성 — 커서가 맨 끝일 때만(중간 편집 방해 안 함).
        const el = e.target as HTMLInputElement;
        if (el.selectionStart === el.value.length && el.selectionEnd === el.value.length) {
          e.preventDefault();
          setAcIdx(-1);
          return;
        }
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        if (acIdx >= 0 && ms[acIdx]) commitDraft(ms[acIdx]); // 하이라이트된 표준코드로
        else commitDraft(); // 그대로(강제 안 함)
        setAcIdx(-1);
        return;
      }
      if (e.key === 'Escape') {
        if (acIdx >= 0) {
          setAcIdx(-1); // 1차 Esc: 드롭다운만 닫기
          return;
        }
        closeActive();
        return;
      }
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      commitDraft();
    } else if (e.key === 'Escape') {
      closeActive();
    }
  };

  // ---- 행 합치기 ------------------------------------------------------
  // 공급가액 칸 Ctrl+클릭 = 그 행 선택 토글, 그냥 클릭 = 선택 해제.
  const onSupplyClick = (e: React.MouseEvent<HTMLInputElement>, i: number) => {
    if (!(e.ctrlKey || e.metaKey)) {
      setMergeSel([]);
      setMergeBtn(null);
      return;
    }
    e.preventDefault();
    if (!pinsRef.current[i]) return;
    const r = e.currentTarget.getBoundingClientRect();
    setMergeSel((sel) => (sel.includes(i) ? sel.filter((x) => x !== i) : [...sel, i]));
    // 공급가액 칸 왼쪽에 세로 가운데 맞춤(왼쪽으로 자람) — 아래에 두면 다음 행 공급가액을 가려 연속 선택이 막힌다.
    setMergeBtn({ right: Math.max(6, window.innerWidth - r.left + 6), top: r.top + r.height / 2 });
  };
  /** 앞에서 n글자(공백 제외해 셈) — '지킴이의 안전한하루' → '지킴이의 안'. */
  const headChars = (s: string, n: number) => {
    let c = 0;
    for (let k = 0; k < s.length; k++) {
      if (!/\s/.test(s[k]) && ++c === n) return s.slice(0, k + 1);
    }
    return s;
  };
  /** 뒤에서 n글자(공백 제외해 셈) — '서다,보다,걷다' → '보다,걷다'. */
  const tailChars = (s: string, n: number) => {
    let c = 0;
    for (let k = s.length - 1; k >= 0; k--) {
      if (!/\s/.test(s[k]) && ++c === n) return s.slice(k);
    }
    return s;
  };
  // 선택 행들을 첫 행 자리에 한 행으로 합친다: 품목='첫행 앞5글자...끝행 뒤5글자', 수량 1,
  // 단가=선택 행 공급가액(단가×수량) 합, 품목코드·규격·나머지=첫 행 값. 나머지 행은 제거(아래 행이 위로).
  const mergeRows = () => {
    const ps = pinsRef.current;
    const rows = [...new Set(mergeSel)].filter((i) => ps[i]).sort((a, b) => a - b);
    setMergeSel([]);
    setMergeBtn(null);
    if (rows.length < 2) return;
    const first = ps[rows[0]];
    const lastItem = (ps[rows[rows.length - 1]].vals['품목'] || '').trim();
    const firstItem = (first.vals['품목'] || '').trim();
    const item = `${headChars(firstItem, 5)}...${tailChars(lastItem, 5)}`;
    const sum = rows.reduce((s, i) => {
      const u = num(ps[i].vals['단가']);
      return s + (u != null ? u * (num(ps[i].vals['수량']) || 1) : 0);
    }, 0);
    const merged: Pin = {
      ...first,
      vals: { ...first.vals, 품목: item, 수량: '1', 단가: formatWon(String(sum)) },
      sumParts: undefined,
      _dojangParts: undefined,
      _mergeParts: rows.map((i) => ps[i]), // 되돌리기용 원본(핀 위치·내역 그대로)
    };
    const drop = new Set(rows.slice(1));
    const apply = () => {
      setPins((prev) => prev.map((p, i) => (i === rows[0] ? merged : p)).filter((_, i) => !drop.has(i)));
      setActive(null);
      setSelPin(null);
      setGridDel(null);
    };
    // 확인창 — 합친 뒤 표에 실제로 들어갈 한 행을 명세서 표(.aq-tbl)와 같은 마크업·클래스로 그대로 보여준다.
    const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] || c);
    const n = rows[0];
    const mv = merged.vals;
    const sumU = num(mv['단가']);
    const ro = (v: string) => `<input value="${esc(v)}" readonly tabindex="-1" />`;
    cdlg(
      `<b>${rows.length}개 행을 합치시겠습니까?</b>` +
        `<table class="aq-tbl" style="margin-top:12px;text-align:left;width:500px;max-width:100%">` +
        `<colgroup><col style="width:24px"/><col style="width:58px"/><col/><col style="width:56px"/>` +
        `<col style="width:34px"/><col style="width:78px"/><col style="width:86px"/></colgroup>` +
        `<thead><tr><th></th><th>품목코드</th><th>품목</th><th>규격</th><th>수량</th>` +
        `<th class="p">단가</th><th class="p">공급가액</th></tr></thead>` +
        `<tbody><tr>` +
        `<td class="rn"><span class="rnum" style="background:${pinColor(n)};cursor:default">${n + 1}</span></td>` +
        `<td>${ro(mv['품목코드'] || '')}</td>` +
        `<td class="it">${ro(mv['품목'] || '')}</td>` +
        `<td>${ro(mv['규격'] || '')}</td>` +
        `<td>${ro(mv['수량'] || '')}</td>` +
        `<td class="p">${ro(mv['단가'] || '')}</td>` +
        `<td class="p"><input class="ro" value="${sumU != null ? sumU.toLocaleString() : ''}" readonly tabindex="-1" /></td>` +
        `</tr></tbody></table>`,
      [
        { label: '취소', sec: true },
        { label: '합치기', fn: apply },
      ],
    );
  };

  // 합치기 되돌리기 — 합친 행 자리에 원본 행들을 다시 펼친다(아래 행들은 그만큼 밀림).
  const unmergeRow = (i: number) => {
    const parts = pinsRef.current[i]?._mergeParts;
    if (!parts?.length) return;
    setPins((prev) => [...prev.slice(0, i), ...parts.map((p) => ({ ...p, vals: { ...p.vals } })), ...prev.slice(i + 1)]);
    setMergeSel([]);
    setMergeBtn(null);
    setActive(null);
    setSelPin(null);
    setGridDel(null);
  };

  const deletePin = (i: number) => {
    setPins((prev) => prev.filter((_, j) => j !== i)); // 행 제거 + 아래 행이 위로 한 칸씩(빈 행 없이 압축).
    setMergeSel([]); // 행 번호가 밀리므로 합치기 선택 초기화
    setMergeBtn(null);
    setActive((a) => (a != null && a > i ? a - 1 : a === i ? null : a));
    setSelPin(null);
    setGridDel(null);
  };

  // 지시서 위 점/말풍선만 떼어낸다 — 명세서 행(값)은 그대로 남김. 다시 번호를 끌어다 놓으면 재배치.
  const unplacePin = (i: number) => {
    setPins((prev) => prev.map((p, j) => (j === i ? { ...p, dragged: false } : p)));
    setSelPin(null);
    setSelectedPin((s) => (s === i ? null : s));
  };

  // 표의 동그라미 숫자를 다른 숫자 칸으로 끌어다 놓으면 그 자리로 옮기고 사이 행들은 한 칸씩 밀린다
  // (예: 4번을 1번 칸에 → 4,1,2,3 / 1번을 4번 칸에 → 2,3,4,1). 맞바꾸기 아님.
  const moveRow = (a: number, b: number) => {
    setPins((prev) => {
      if (a === b || a < 0 || b < 0 || a >= prev.length || b >= prev.length || !prev[a] || !prev[b]) return prev;
      const next = [...prev];
      const [moved] = next.splice(a, 1);
      next.splice(b, 0, moved);
      return next;
    });
    setGridDel(null);
    setMergeSel([]);
    setMergeBtn(null);
  };

  // 말풍선 더블클릭 → 품목코드(fi=0)부터 입력/수정. Enter 로 다음 필드 진행.
  const startEdit = (i: number) => {
    setSelPin(null);
    setActive(i);
    setPins((prev) => prev.map((p, j) => (j === i ? { ...p, fi: 0, splitPending: false } : p)));
    // draft(기존값) prefill + 포커스/전체선택은 포커스 effect 가 처리.
  };

  // ---- grid 편집 -------------------------------------------------------
  const setCell = (i: number, key: string, value: string) => {
    if (key === '단가') value = formatWon(value); // 단가 셀도 천 단위 콤마.
    value = efClip(key, value); // 이지폼 칸 바이트 제한(품목코드 20·품목 50 …) 넘게는 안 들어감(사용자 2026-11-26)
    setPins((prev) => {
      const next = [...prev];
      // 중간 빈 행(예: 2행까지 있는데 5행에 입력)도 빈 핀으로 채운다 — 구멍(undefined)이 남으면
      // pins.find/map 에서 p.vals 접근이 터져 화면 전체가 하얗게 죽는다.
      for (let j = 0; j <= i; j++) {
        if (!next[j]) {
          next[j] = { ax: 30, ay: 30 + j * 30, lx: 30, ly: 30 + j * 30, dragged: false, vals: {}, fi: FIELDS.length };
        }
      }
      // 품목을 고쳐도 수량은 자동으로 안 바뀐다(사용자 지시 2026-11-09). 수량칸 붙여넣기 = 글자수(onQtyPaste).
      next[i] = {
        ...next[i],
        vals: { ...next[i].vals, [key]: value },
        // 단가를 직접 고치면 '한·영 합계' 내역은 의미가 없어지므로 제거.
        ...(key === '단가' ? { sumParts: undefined } : {}),
      };
      return next;
    });
  };

  // 수량칸에 글자를 붙여넣으면 그 글자수(공백 제외)를 수량으로 — 품목 글자를 복사해 붙여넣어 세는 용도.
  // 숫자('3', '1,200')를 붙여넣으면 평소처럼 그대로 들어간다.
  const onQtyPaste = (e: React.ClipboardEvent<HTMLInputElement>, row: number) => {
    const text = e.clipboardData.getData('text/plain') || '';
    if (!text.trim() || /^-?[\d,.\s]+$/.test(text.trim())) return; // 숫자면 기본 붙여넣기
    e.preventDefault();
    const n = charCount(text, 'all');
    setCell(row, '수량', String(n));
    setStatus(`붙여넣은 글자 "${text.trim().slice(0, 20)}" → 수량 ${n}개`);
  };

  /**
   * 표 직접입력 자동단가 — 품목코드·규격(·품목)이 채워지면 단가가 비어 있을 때 계산기로 단가를 채운다.
   * 수기로 넣은 단가는 절대 덮지 않는다(단가 빈 칸일 때만). 한·영 혼합이면 합계 단가+수량 1.
   * 에폭시는 획두께 선택이 필요해 computeAuto 가 null → 단가칸 드롭다운이 대신 처리.
   */
  const autoPriceRow = (row: number) => {
    const v = pinsRef.current[row]?.vals;
    if (!v || num(v['단가'])) return; // 단가가 이미 있으면(수기 포함) 건드리지 않음
    const auto = computeAuto(v['품목코드'] || '', v['품목'] || '', v['규격'] || '');
    if (!auto) return;
    setPins((prev) =>
      prev.map((p, i) =>
        i === row
          ? {
              ...p,
              vals: { ...p.vals, 단가: String(auto.unit), ...(auto.note ? { 수량: String(auto.qty) } : {}) },
              sumParts: auto.parts,
            }
          : p,
      ),
    );
  };

  /** 에폭시 단가칸에서 획두께를 고르면 그 행 단가(+수량)를 채운다. 한·영 혼합은 합계·수량 1. */
  const applyEpoxy = (row: number, stroke: number) => {
    const v = pinsRef.current[row]?.vals;
    if (!v) return;
    const code = v['품목코드'] || '';
    const item = v['품목'] || '';
    const spec = v['규격'] || '';
    const hasKo = /[가-힣]/.test(item);
    const hasEn = /[A-Za-z]/.test(item);
    let unit: number | null = null;
    let qty = 1;
    let parts: { ko: string; koAmt: number; en: string; enAmt: number } | undefined;
    if (hasKo && hasEn) {
      const rKo = computeEpoxy(CALC, code, koOnly(item), spec, stroke, 'ko');
      const rEn = computeEpoxy(CALC, code, enOnly(item), spec, stroke, 'en');
      if (rKo.ok && rEn.ok) {
        const koAmt = rKo.unit * rKo.qty;
        const enAmt = rEn.unit * rEn.qty;
        unit = koAmt + enAmt;
        qty = 1;
        parts = { ko: koOnly(item), koAmt, en: enOnly(item), enAmt };
      }
    } else if (item) {
      const r = computeEpoxy(CALC, code, item, spec, stroke, hasKo ? 'ko' : 'en');
      if (r.ok) {
        unit = r.unit;
        qty = r.qty;
      }
    }
    if (unit == null) {
      cdlg('이 조합의 에폭시 단가가 표에 없어요. 품목(글자)·규격(높이)을 확인하세요.', [{ label: '확인', sec: true }]);
      return;
    }
    setCell(row, '단가', String(unit));
    setCell(row, '수량', String(qty));
    setPins((prev) => prev.map((p, i) => (i === row ? { ...p, sumParts: parts } : p)));
    setGridTool(null);
  };

  // 미니 계산기 '채우기' 대상 = 위에서부터 첫 빈 행(품목코드·품목·단가 모두 비어있는 행). 없으면 맨 끝에 추가.
  const isEmptyRowVals = (v?: Record<string, string>) =>
    !v || (!v['품목코드'] && !v['품목'] && !v['단가']);
  const firstEmptyGridRow = (ps: typeof pins) => {
    const scan = Math.max(ROWS, ps.length + 1);
    for (let i = 0; i < scan; i++) {
      if (isEmptyRowVals(ps[i]?.vals)) return i;
    }
    return ps.length;
  };
  // 미니 계산기 결과를 빈 행에 채운다 — 품목코드/규격/수량/단가. 품목(글자)은 사용자가 직접 입력.
  const onCalcFill = (r: { code?: string; spec?: string; qty?: number; unit?: number | null; item?: string }) => {
    const row = firstEmptyGridRow(pinsRef.current);
    if (r.code) setCell(row, '품목코드', r.code);
    if (r.item) setCell(row, '품목', r.item);
    if (r.spec) setCell(row, '규격', r.spec);
    // 품목칸 텍스트가 있으면 수량 = 글자수(공백 제외), 없으면 계산기 수량.
    const itemQty = r.item ? charCount(r.item, 'all') : 0;
    if (itemQty > 0) setCell(row, '수량', String(itemQty));
    else if (r.qty != null && Number.isFinite(r.qty)) setCell(row, '수량', String(r.qty));
    if (r.unit != null && Number.isFinite(r.unit)) setCell(row, '단가', String(r.unit));
    // 이후 품목 글씨를 고쳐도 수량은 그대로(계산기로 정한 수량 유지).
    setPins((prev) => prev.map((p, i) => (i === row && p ? { ...p, qtyFixed: true } : p)));
    // 채운 뒤 안내 모달은 띄우지 않는다 — 행에 값이 바로 보이므로 불필요.
  };

  // ---- 이지폼 붙여넣기 — scripts/easyform_to_web.bat 이 클립보드에 넣은 표(1건)를 명세서 표로 -----
  // 형식: 첫 줄 EASYFORM_MARKER, 이후 탭 구분 '품목코드 품목 규격 수량 단가'. 표식 없는 5칸 TSV 도 [버튼]으로는 허용.
  const parseEasyformText = (text: string, requireMarker: boolean): Record<string, string>[] | null => {
    const lines = text.replace(/\r/g, '').split('\n');
    const marked = lines[0]?.trim() === EASYFORM_MARKER;
    if (requireMarker && !marked) return null;
    const body = (marked ? lines.slice(1) : lines).filter((l) => l.trim());
    if (!body.length) return null;
    if (!marked && !body.every((l) => l.split('\t').length >= 4)) return null; // 일반 글자는 표로 안 봄
    return body.map((l) => {
      let c = l.split('\t').map((s) => s.trim());
      // 이지폼 9칸(월일·품목코드·품목·규격·수량·단가·공급가액·세액·비고)이 통째로 오면 월일 떼고 5칸만.
      // 공급가액은 홈페이지가 단가×수량으로 다시 계산, 월일·세액·비고는 홈페이지에 칸이 없어 버림.
      if (c.length >= 9) c = c.slice(1, 6);
      return { 품목코드: c[0] || '', 품목: c[1] || '', 규격: c[2] || '', 수량: c[3] || '', 단가: formatWon(c[4] || '') };
    });
  };
  const applyEasyformRows = (rows: Record<string, string>[], mode: 'replace' | 'append') => {
    setPins((prev) => {
      const keep = mode === 'append' ? prev.filter((p) => p && !isEmptyRowVals(p.vals)) : [];
      const added: Pin[] = rows.map((vals, k) => {
        const j = keep.length + k;
        // 수량은 이지폼 값 그대로 — 품목 글씨를 고쳐도 글자수로 바뀌지 않게 qtyFixed.
        return { ax: 30, ay: 30 + j * 30, lx: 30, ly: 30 + j * 30, dragged: false, vals, fi: FIELDS.length, qtyFixed: true };
      });
      return [...keep, ...added];
    });
    setMergeSel([]);
    setStatus(`이지폼 명세서 ${rows.length}줄을 표에 넣었어요 — 확인 후 필요한 칸만 고치세요`);
  };
  // 이지폼은 빈 수량을 '0' 으로 보여준다 → 단가 없는 줄(제목줄 등)의 수량 0 은 빈칸으로,
  // 그러고도 아무 글자 없는 줄(표 끝 빈 줄)은 버린다. 중간 빈칸 위치는 그대로.
  const normEfRows = (raw: Record<string, string>[]) =>
    raw
      .map((r) => (!r.단가 && /^0+$/.test((r.수량 || '').trim()) ? { ...r, 수량: '' } : r))
      .filter((r) => Object.values(r).some((v) => (v || '').trim()));
  // 가져온 줄 → 저장용 grid(buildGrid 와 같은 모양, 핀 위치 없음).
  const efRowsToGrid = (rows: Record<string, string>[]) =>
    rows.map((r) => {
      const dp = num(r.단가 || '');
      const qty = num(r.수량 || '') || 1;
      const supply = dp != null ? Math.round(dp * qty) : null;
      return {
        월일: '',
        품목코드: r.품목코드 || '',
        품목: r.품목 || '',
        규격: r.규격 || '',
        수량: r.수량 || '',
        단가: r.단가 || '',
        공급가액: supply != null ? String(supply) : '',
        세액: supply != null ? String(Math.round(supply * 0.1)) : '',
        비고: r.비고 || '',
        _qtyFixed: true,
      };
    });
  const importEasyform = (raw: Record<string, string>[]) => {
    const rows = normEfRows(raw);
    if (!rows.length) {
      cdlg('가져온 줄이 없어요.', [{ label: '확인', sec: true }]);
      return;
    }
    const has = pinsRef.current.some((p) => p && !isEmptyRowVals(p.vals));
    const head = `<b style="font-size:15px">이지폼 명세서 ${rows.length}줄을 넣을까요?</b>`;
    if (!has) {
      applyEasyformRows(rows, 'replace');
      return;
    }
    cdlg(
      head + `<div style="font-size:12px;color:#6b7785;margin-top:6px">표에 이미 입력한 줄이 있어요.</div>`,
      [
        { label: '지우고 새로 넣기', fn: () => applyEasyformRows(rows, 'replace') },
        { label: '아래에 이어 붙이기', fn: () => applyEasyformRows(rows, 'append') },
        { label: '취소', sec: true },
      ],
    );
  };
  const importEasyformRef = useRef(importEasyform);
  importEasyformRef.current = importEasyform;
  const parseEasyformRef = useRef(parseEasyformText);
  parseEasyformRef.current = parseEasyformText;
  // [이지폼에서 가져오기] — 워처에 대기 요청 → 사용자가 이지폼 상세명세서를 열고 워처 코너 버튼
  // '이지폼에서 가져오기 ▶' → 워처가 5칸을 읽음 → 여기서 폴링해 받아 표에 넣는다([이지폼 입력]의 반대 방향).
  const pullRef = useRef<{ id: number; stop: boolean } | null>(null);
  useEffect(() => () => {
    if (pullRef.current) pullRef.current.stop = true;
  }, []);
  // 가져온 이지폼 명세서 처리 — 비고에 홈페이지 주문번호가 있으면 그 주문(들)의 명세서를 이지폼 기준으로
  // 맞춰 바로 저장(여러 개면 합친 명세서 1장 공유). 없으면 예전처럼 표에만 넣는다. 이지폼은 안 건드림.
  type EfMeta = { date?: string; total?: string };
  // 먼저 '같은 이지폼 명세서가 이미 다른 주문에 저장돼 있나'(거래처·발행일·합계 지문) 확인 → 있으면
  // 합친 명세서로 묶을지 묻는다(한 이지폼 명세서에 지시서 2개). 없으면 평소 흐름.
  // confirmed=true: 비교 창에서 이미 '맞아요'를 눌렀음 → 저장 확인을 다시 묻지 않는다(합치기 질문만).
  const onEasyformPulled = async (raw: Record<string, string>[], foundNos: string[], meta?: EfMeta, confirmed = false) => {
    const own = orderNoCore(order?.orderNumber);
    if (order && own && meta?.date && meta?.total) {
      const groups = await findEasyformMatch(token, order.id, meta.date, meta.total);
      const g = groups.find((x) => x.orders.some((o) => !foundNos.includes(orderNoCore(o.orderNumber))));
      if (g) {
        const others = g.orders.map((o) => orderNoCore(o.orderNumber));
        const merged = [...others, ...foundNos, own].filter((n, i, a) => n && a.indexOf(n) === i);
        cdlg(
          `<b style="font-size:15px">이미 다른 주문에 저장된 이지폼 명세서예요</b>` +
            `<div style="font-size:13px;margin-top:8px;line-height:1.6">이 이지폼 명세서(${meta.date} · ${meta.total}원)는 ` +
            `<b>주문 ${others.join(' + ')}</b> 에 저장돼 있어요.<br>한 명세서에 지시서가 같이 적힌 거라면 <b>합친 명세서</b>로 묶으세요.</div>` +
            `<div style="font-size:12px;color:#6b7785;margin-top:6px">묶으면 두 주문이 명세서 1장을 같이 쓰고, 매출은 한 번만 잡혀요.</div>`,
          [
            { label: `합친 명세서로 묶기 (${merged.join(' + ')})`, fn: () => onEasyformPulledInner(raw, merged, meta, true) },
            { label: '이 주문에만 따로 저장', sec: true, fn: () => onEasyformPulledInner(raw, foundNos, meta, confirmed, true) },
            { label: '취소', sec: true },
          ],
        );
        return;
      }
    }
    onEasyformPulledInner(raw, foundNos, meta, confirmed);
  };
  const onEasyformPulledInner = (
    raw: Record<string, string>[],
    foundNos: string[],
    meta?: EfMeta,
    directSync = false,
    separate = false, // '이 주문에만 따로 저장' — 기존 합친 명세서 묶음을 푼다
  ) => {
    const own = orderNoCore(order?.orderNumber);
    if (!foundNos.length && !own) {
      importEasyform(raw);
      return;
    }
    // 비고에 주문번호가 없는 예전 명세서 → 지금 열린 주문으로 맞춘다(이지폼 비고는 손대지 않음).
    const noRemark = !foundNos.length;
    const nos = noRemark ? [own] : foundNos;
    const rows = normEfRows(raw);
    const label = nos.join(' + ');
    const doSync = async (applyHere: boolean) => {
      if (applyHere) applyEasyformRows(rows, 'replace');
      try {
        const grid = efRowsToGrid(rows);
        const sum = grid.reduce((a, g) => a + (Number(g.공급가액) || 0), 0);
        const res = await syncEstimateFromEasyform(token, {
          orderNumbers: nos,
          grid,
          total: sum,
          source: 'pull',
          efDate: meta?.date,
          efTotal: meta?.total,
          keepLinked: !separate,
        });
        const linkedLabel = res.linked.map((l) => orderNoCore(l.orderNumber)).join(' + ');
        if (applyHere) {
          setLinkedOrders(res.linked.length > 1 ? res.linked : []);
          setOrder((o) =>
            o ? { ...o, hasEstimate: true, easyformUploadedAt: o.easyformUploadedAt || new Date().toISOString() } : o,
          );
          onSaved?.();
          onEasyformUploaded?.();
        }
        cdlg(
          `<b style="font-size:15px">이지폼 기준으로 맞췄어요</b>` +
            `<div style="font-size:13px;margin-top:8px">주문 <b>${linkedLabel}</b>` +
            `${res.linked.length > 1 ? ' — 합친 명세서 1장으로 저장' : ''}${res.changed ? '' : ' (내용은 이미 같았어요)'}</div>` +
            (res.notFound.length
              ? `<div style="font-size:12px;color:#b45309;margin-top:6px">홈페이지에 없는 주문번호: ${res.notFound.join(', ')}</div>`
              : ''),
          [{ label: '확인' }],
        );
      } catch (e) {
        console.error(e);
        cdlg(
          `홈페이지 명세서에 저장하지 못했어요.<br><span style="font-size:12px;color:#6b7785">${(e as Error).message}</span>`,
          [{ label: '확인', sec: true }],
        );
      }
    };
    if (directSync) {
      // [합친 명세서로 묶기] 를 이미 눌렀음 — 다시 묻지 않고 이 화면에 넣고 저장.
      void doSync(nos.includes(own));
      return;
    }
    if (noRemark) {
      cdlg(
        `<b style="font-size:15px">이지폼 명세서 ${rows.length}줄 · 비고에 주문번호 없음</b>` +
          `<div style="font-size:13px;margin-top:8px;line-height:1.6">이 주문(<b>${own}</b>) 명세서를 <b>이지폼 내용으로 맞추고 바로 저장</b>할까요?</div>` +
          `<div style="font-size:12px;color:#6b7785;margin-top:6px">이지폼 비고는 그대로 둡니다(나중에 이지폼만 고치면 다시 가져오기 해주세요).</div>`,
        [
          { label: '이지폼 기준으로 맞추기', fn: () => void doSync(true) },
          { label: '표에만 넣기(저장 안 함)', sec: true, fn: () => importEasyform(raw) },
          { label: '취소', sec: true },
        ],
      );
      return;
    }
    const head = `<b style="font-size:15px">이지폼 명세서 ${rows.length}줄 · 비고 주문번호 ${label}</b>`;
    if (own && nos.includes(own)) {
      cdlg(
        head +
          `<div style="font-size:13px;margin-top:8px;line-height:1.6">이 명세서를 <b>이지폼 내용으로 맞추고 바로 저장</b>할까요?` +
          (nos.length > 1 ? `<br>주문 ${nos.length}건이 <b>합친 명세서 1장</b>을 같이 쓰게 됩니다.` : '') +
          `</div><div style="font-size:12px;color:#6b7785;margin-top:6px">지금 표 내용은 이지폼 내용으로 바뀝니다. 이지폼은 그대로예요.</div>`,
        [
          { label: '이지폼 기준으로 맞추기', fn: () => void doSync(true) },
          { label: '표에만 넣기(저장 안 함)', sec: true, fn: () => importEasyform(raw) },
          { label: '취소', sec: true },
        ],
      );
    } else {
      cdlg(
        head + `<div style="font-size:13px;margin-top:8px;line-height:1.6">이 이지폼 명세서는 <b>다른 주문(${label})</b> 거예요.</div>`,
        [
          { label: `${label} 명세서로 저장`, fn: () => void doSync(false) },
          { label: '이 화면 표에 넣기', sec: true, fn: () => importEasyform(raw) },
          { label: '취소', sec: true },
        ],
      );
    }
  };
  // [이지폼에서 찾기] 결과 — 비고에 이 주문번호가 있던 명세서 1건 → 확인 후 이지폼 기준으로 맞춘다.
  const scannedToRows = (s: EasyformScannedStatement) =>
    (s.rows || []).map((r) => ({
      품목코드: r.item_code || '',
      품목: r.item || '',
      규격: r.spec || '',
      수량: r.qty || '',
      단가: formatWon(r.unit_price || ''),
      비고: r.remark || '',
    }));
  // 단서로 찾기 — 지시서 사진 옆에서 훑은 명세서를 ◀ ▶ 로 넘겨 보는 위치.
  const [cluePos, setCluePos] = useState(0);
  // 키워드로 찾기 — 주문번호 찾기 없이 바로: 지시서 보며 키워드 입력 → [품목·규격 훑기] → 넘겨 보며 고르기.
  const openKeywordFind = () => {
    setClueList([]);
    setClueDraft('');
    setCluePos(0);
    setEfClue({ scanned: [], message: '', withItems: false });
  };
  const pickScanned = (s: EasyformScannedStatement) => {
    void onEasyformPulled(scannedToRows(s), s.orderNos, { date: s.date, total: s.total });
  };
  // 주문번호로 못 찾았을 때 — 훑은 명세서들(품목·규격)에서 사람이 넣은 단서로 고른다(이지폼 다시 안 뒤짐).
  // withItems=false: 1차(비고만)로 훑은 상태 → [품목·규격 훑기] 2차를 해야 단서 점수 계산 가능.
  const [efClue, setEfClue] = useState<{ scanned: EasyformScannedStatement[]; message: string; withItems: boolean } | null>(null);
  // 단서 = 칩 목록(Enter 로 한 단어씩) + 아직 Enter 안 친 입력칸 글자.
  const [clueList, setClueList] = useState<string[]>([]);
  const [clueDraft, setClueDraft] = useState('');
  // 빈 입력칸에서 Backspace 1번 = 마지막 키워드 반투명(지울 준비), 한 번 더 = 지움. 다른 키·클릭이면 취소.
  const [clueDelArmed, setClueDelArmed] = useState(false);
  const pullFromEasyform = async (scan = false, pick?: EasyformScannedStatement, clues = false, keywords: string[] = []) => {
    if (pullRef.current && !pullRef.current.stop) return; // 이미 대기 중
    const probe = await probeEasyformAgent();
    if (!probe || !probe.easyform) {
      cdlg(EF_AGENT_MISSING_HTML, [{ label: '확인', sec: true }]);
      return;
    }
    // 찾기(scan) — 이 주문번호를 비고에서 찾는다. 범위 = 마감일(없으면 주문번호 날짜)로부터 2개월 전까지:
    // 그보다 오래된 발행일이 나오면 멈춘다(1년치를 다 열면 너무 오래 걸림).
    const own = orderNoCore(order?.orderNumber);
    if (scan && !own) {
      cdlg('주문번호가 없는 화면이라 찾을 수 없어요. 주문 상세에서 “명세서작성”으로 들어오세요.', [{ label: '확인', sec: true }]);
      return;
    }
    let stopBefore = '';
    if (scan) {
      const due = (order?.dueDate || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
      const m6 = own.match(/^(\d{2})(\d{2})(\d{2})-/);
      const base = due
        ? new Date(Number(due[1]), Number(due[2]) - 1, Number(due[3]))
        : m6
          ? new Date(2000 + Number(m6[1]), Number(m6[2]) - 1, Number(m6[3]))
          : null;
      if (base) {
        base.setMonth(base.getMonth() - 2);
        stopBefore = `${base.getFullYear()}.${String(base.getMonth() + 1).padStart(2, '0')}.${String(base.getDate()).padStart(2, '0')}`;
      }
    }
    let id: number;
    try {
      const r = await startEasyformPull(
        pick
          ? { mode: 'scan', openIdx: pick.idx, expectDate: pick.date, expectTotal: pick.total, auto: true }
          : scan
            ? { mode: 'scan', stopBefore, findOrderNo: own, max: 300, clientName: order?.clientCompanyName || '', clues, keywords: clues ? keywords : undefined }
            : undefined,
      );
      if (!r.armed || r.id == null) {
        cdlg(r.message || '이지폼 가져오기를 시작하지 못했습니다.', [{ label: '확인', sec: true }]);
        return;
      }
      id = r.id;
    } catch (e) {
      console.error(e);
      cdlg('이지폼 가져오기를 시작하지 못했습니다. 프로그램을 다시 켜고 시도해주세요.', [{ label: '확인', sec: true }]);
      return;
    }
    const job = { id, stop: false };
    pullRef.current = job;
    const cancel = () => {
      job.stop = true;
      void cancelEasyformPull(id);
    };
    if (pick) {
      cdlg(
        `<b style="font-size:15px">이지폼에서 ${pick.date} 명세서를 여는 중…</b>` +
          `<div style="font-size:12px;color:#6b7785;margin-top:6px">이지폼 목록을 그대로 두세요. 끝날 때까지 마우스를 잠시 놓아주세요. (중단: ESC)</div>`,
        [{ label: '취소', sec: true, fn: cancel }],
      );
    } else if (scan && clues) {
      cdlg(
        `<b style="font-size:15px">이지폼에서 키워드 찾기</b>` +
          `<div style="font-size:13px;margin-top:8px;line-height:1.8">` +
          `1. 매출처별 조회에서 <b>'${order?.clientCompanyName || '이 거래처'}'</b>를 검색해주세요<br>` +
          `2. 날짜를 <b>1/1~12/31</b>로 설정해주세요 (최신순)<br>` +
          `3. <b>'이지폼 목록에서 찾기 ▶'</b> 버튼을 눌러주세요</div>` +
          `<div style="font-size:12px;color:#6b7785;margin-top:6px">이미 목록이 떠 있으면 3번만 누르면 돼요.</div>`,
        [{ label: '취소', sec: true, fn: cancel }],
      );
    } else if (scan) {
      cdlg(
        `<b style="font-size:15px">이지폼에서 찾기</b>` +
          `<div style="font-size:13px;margin-top:8px;line-height:1.8">` +
          `1. 매출처별 조회에서 <b>'${order?.clientCompanyName || '이 거래처'}'</b>를 검색해주세요<br>` +
          `2. 날짜를 <b>1/1~12/31</b>로 설정해주세요 (최신순)<br>` +
          `3. <b>'이지폼 목록에서 찾기 ▶'</b> 버튼을 눌러주세요</div>`,
        [{ label: '취소', sec: true, fn: cancel }],
      );
    } else {
      cdlg(
        `<b style="font-size:15px">이지폼에서 직접가져오기</b>` +
          `<div style="font-size:13px;margin-top:8px;line-height:1.6">이지폼에서 옮길 <b>상세명세서를 열어 둔 뒤</b>,<br>` +
          `화면 오른쪽 아래 <b>'이지폼에서 가져오기 ▶'</b> 버튼을 눌러주세요.</div>` +
          `<div style="font-size:12px;color:#6b7785;margin-top:8px">품목코드·품목·규격·수량·단가만 가져와요. 다 읽으면 여기 표에 바로 들어갑니다.</div>`,
        [{ label: '취소', sec: true, fn: cancel }],
      );
    }
    const started = Date.now();
    let running = false;
    let lastProg = '';
    while (!job.stop) {
      await new Promise((r) => setTimeout(r, 700));
      if (job.stop) break;
      if (Date.now() - started > 30 * 60 * 1000) {
        cancel();
        setDialog(null);
        break;
      }
      let st;
      try {
        st = await pollEasyformPull(id);
      } catch {
        continue; // 일시 오류 — 계속 기다림
      }
      if (st.state === 'running' && (!running || (st.progress || '') !== lastProg)) {
        running = true;
        lastProg = st.progress || '';
        cdlg(
          `<b style="font-size:15px">이지폼에서 읽는 중…</b>` +
            (lastProg ? `<div style="font-size:14px;color:#b45309;font-weight:700;margin-top:6px">${lastProg}</div>` : '') +
            `<div style="font-size:12px;color:#6b7785;margin-top:6px">끝날 때까지 마우스를 잠시 놓아주세요. (중단: 이지폼 화면에서 ESC)</div>`,
          [],
        );
      } else if (st.state === 'done' && st.mode === 'scan') {
        job.stop = true;
        setDialog(null);
        const all = st.statements || [];
        const hit = all.find((s) => s.match);
        if (hit && pick) {
          // 단서 창에서 지시서 사진과 넘겨 보며 이미 골랐음 → 다시 묻지 않고 가져온다(합치기만 확인).
          void onEasyformPulled(scannedToRows(hit), hit.orderNos, { date: hit.date, total: hit.total }, true);
        } else if (hit) pickScanned(hit);
        else {
          const scanned = all.filter((s) => s.light);
          if (scanned.length) {
            // 못 찾음 → 단서 입력창. 1차(비고만)면 단서 먼저 받고 [품목·규격 훑기], 2차 끝이면 바로 점수 순.
            if (!clues) {
              setClueList([]); // 2차는 입력해 둔 단서 유지
              setClueDraft('');
            }
            setCluePos(0);
            setEfClue({ scanned, message: st.message || '', withItems: clues });
          } else {
            cdlg(
              `<b style="font-size:15px">이지폼에서 못 찾았어요</b>` +
                `<div style="font-size:13px;margin-top:8px">${st.message || ''}</div>`,
              [{ label: '확인', sec: true }],
            );
          }
        }
      } else if (st.state === 'done') {
        job.stop = true;
        setDialog(null);
        const pulled = st.rows || [];
        const rows = pulled.map((r) => ({
          품목코드: r.item_code || '',
          품목: r.item || '',
          규격: r.spec || '',
          수량: r.qty || '',
          단가: formatWon(r.unit_price || ''),
          비고: r.remark || '',
        }));
        const nos = extractOrderNos(pulled.map((r) => r.remark || '').join(' '));
        if (rows.length) void onEasyformPulled(rows, nos, { date: st.date, total: st.total });
        else cdlg('가져온 줄이 없어요.', [{ label: '확인', sec: true }]);
      } else if (st.state === 'error') {
        job.stop = true;
        cdlg(st.message || '이지폼에서 가져오지 못했습니다.', [{ label: '확인', sec: true }]);
      } else if (st.state === 'idle' || st.state === 'gone') {
        job.stop = true; // 워처 창에서 닫음/만료
        setDialog(null);
        setStatus('이지폼 가져오기를 취소했어요');
      }
    }
  };

  // 우측 명세서 표 Enter 이동 — 편집칸 품목코드(0)·품목(1)·규격(2)·수량(3)·단가(4). 공급가액=읽기전용 제외.
  // Enter 시 그 행의 다른 칸이 비어 있어도 '오른쪽으로만' 이동, 마지막(단가)에서는 다음 줄 품목코드로.
  const GRID_COLS = 5;
  const onGridKey = (e: React.KeyboardEvent, row: number, col: number) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    // 품목(1)·규격(2)·수량(3) 칸을 Enter 로 떠날 때 자동단가 시도(단가 빈 칸일 때만 채움).
    if (col >= 1 && col <= 3) autoPriceRow(row);
    let nr = row;
    let nc = col + 1;
    if (nc >= GRID_COLS) {
      nr = row + 1;
      nc = 0;
    }
    const next = document.querySelector<HTMLInputElement>(`input[data-gr="${nr}"][data-gc="${nc}"]`);
    if (next) {
      next.focus();
      next.select();
    }
  };

  // ---- 우측 표 품목코드 자동완성(말풍선과 동일 동작) -----------------------
  const focusGridCell = (row: number, col: number) => {
    (document.querySelector(`input[data-gr="${row}"][data-gc="${col}"]`) as HTMLInputElement | null)?.focus();
  };
  // 입력칸 위치(fixed) + 초기 하이라이트(혹시-인가요면 그 항목) 잡기.
  const openGridAc = (row: number, inputEl: HTMLInputElement) => {
    const r = inputEl.getBoundingClientRect();
    const ms = matchCodes(inputEl.value);
    const dym = didYouMean(inputEl.value, ms);
    setGridAc({
      row,
      idx: dym ? ms.indexOf(dym) : -1,
      left: r.left,
      top: r.bottom,
      width: Math.max(r.width, 200),
    });
  };
  const applyGridCode = (row: number, code: string) => {
    setCell(row, '품목코드', code);
    setGridAc(null);
    setTimeout(() => focusGridCell(row, 1), 0); // 품목 칸으로
  };
  // 품목코드 칸 키 — 드롭다운 탐색(↓↑)/적용(Enter)/닫기(Esc). 선택 없으면 Enter=오른쪽 이동.
  const onGridCodeKey = (e: React.KeyboardEvent, row: number) => {
    const cur = pinsRef.current[row]?.vals['품목코드'] || '';
    const ms = cur.trim() ? matchCodes(cur) : ITEM_CODES; // 빈 칸이면 전체 코드 목록을 ↓↑로 탐색
    if (e.key === 'ArrowDown' && ms.length) {
      e.preventDefault();
      setGridAc((g) => (g ? { ...g, idx: Math.min(g.idx + 1, ms.length - 1) } : g));
      return;
    }
    if (e.key === 'ArrowUp' && ms.length) {
      e.preventDefault();
      setGridAc((g) => (g ? { ...g, idx: Math.max(g.idx - 1, -1) } : g));
      return;
    }
    if (e.key === 'Escape') {
      setGridAc(null);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const idx = gridAc && gridAc.row === row ? gridAc.idx : -1;
      const dym = didYouMean(cur, ms);
      if (idx >= 0 && ms[idx]) {
        applyGridCode(row, ms[idx]); // 하이라이트(또는 혹시-인가요)된 표준코드 적용
      } else if (dym) {
        applyGridCode(row, dym);
      } else {
        setGridAc(null);
        focusGridCell(row, 1); // 그대로 두고 다음 칸
      }
      return;
    }
  };

  // 표의 번호 동그라미를 사진(지시서) 위로 드롭 → 그 행(핀)을 드롭 지점에 배치(제자리 말풍선). 역방향 작성.
  const onBadgeDrop = (e: React.DragEvent) => {
    if (showRef) return; // 참고사진 보기 중엔 무시 — 말풍선은 지시서에 얹는다.
    const raw = e.dataTransfer.getData('application/x-aq-pin');
    if (!raw) return;
    e.preventDefault();
    const i = parseInt(raw, 10);
    if (Number.isNaN(i)) return;
    const st = stageRef.current?.getBoundingClientRect();
    const z = zoomRef.current || 1;
    const x = (e.clientX - (st?.left ?? 0)) / z; // 화면→콘텐츠(지시서) 좌표.
    const y = (e.clientY - (st?.top ?? 0)) / z;
    // 점은 드롭 지점에, 말풍선은 점 '우상단'에(자리 없으면 좌상단). 점→말풍선 리더선(dragged).
    const off = 70 / z; // 화면상 ~70px 만큼 우상단으로
    const halfW = 180 / z; // 말풍선 화면폭(~360px)의 절반 — 우측 경계 판정용
    const dw = imgRef.current?.clientWidth ?? 0;
    let lx = x + off;
    const ly = y - off;
    if (dw && lx + halfW > dw) lx = x - off; // 우측 공간 부족 → 좌상단
    setPins((prev) => prev.map((p, idx) => (idx === i ? { ...p, ax: x, ay: y, lx, ly, dragged: true } : p)));
    setSelPin(null); // 드롭 시 삭제버튼 열지 않음 — 핀+말풍선만 생성
  };

  const total = pins.reduce((s, p) => s + Math.round((num(p.vals['단가']) || 0) * (num(p.vals['수량']) || 1)), 0);

  // ---- 계산기 ----------------------------------------------------------
  // 계산기/단가찾아보기 결과를 적용할 대상. null=말풍선 active 핀 흐름, 숫자=우측 표 그 행.
  const priceTargetRef = useRef<number | null>(null);

  const applyResult = (
    unit: number,
    qty: number,
    desc: string,
    unitWord = '자',
    parts?: { ko: string; koAmt: number; en: string; enAmt: number },
  ) => {
    const tgt = priceTargetRef.current != null ? priceTargetRef.current : active;
    if (tgt == null) return;
    setPins((prev) =>
      prev.map((p, i) =>
        i === tgt
          ? { ...p, vals: { ...p.vals, 수량: String(qty), 단가: String(unit) }, fi: FIELDS.length, sumParts: parts }
          : p,
      ),
    );
    if (priceTargetRef.current == null) {
      setActive(null);
      setDraft('');
    }
    priceTargetRef.current = null;
    cdlg(
      `${desc}<br><b>${unit.toLocaleString()}원</b> × ${qty}${unitWord} = <b>${(unit * qty).toLocaleString()}원</b><br>` +
        `<span style="font-size:12px;color:#6b7785">수량·단가가 채워졌어요</span>`,
      [{ label: '확인' }],
    );
  };

  const splitMixed = (p: Pin, item: string, idx: number) => {
    // 한글/영문을 두 '완성' 행으로 분리. runCalc(계산)에서 호출되므로 규격은 이미 입력돼 있어
    // 각 언어 단가·수량까지 바로 계산해 채운다. 기존행=한글만, 새 행=영문만.
    const ko = item.replace(/[^가-힣\s]/g, '').replace(/\s+/g, ' ').trim();
    const en = item.replace(/[^A-Za-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
    const code = p.vals['품목코드'] || '';
    const spec = p.vals['규격'] || '';
    setPins((prev) => {
      const autoKo = computeAuto(code, ko, spec); // {unit, qty} | null
      const autoEn = computeAuto(code, en, spec);
      const koVals: Record<string, string> = { ...prev[idx].vals, 품목: ko };
      koVals['수량'] = String(autoKo ? autoKo.qty : charCount(ko, 'all'));
      if (autoKo) koVals['단가'] = String(autoKo.unit);
      const enVals: Record<string, string> = { 품목코드: code, 품목: en, 규격: spec };
      enVals['수량'] = String(autoEn ? autoEn.qty : charCount(en, 'all'));
      if (autoEn) enVals['단가'] = String(autoEn.unit);
      const cur: Pin = { ...prev[idx], vals: koVals, fi: FIELDS.length, splitPending: false };
      const np: Pin = {
        ax: p.ax,
        ay: p.ay,
        lx: p.lx + 18,
        ly: p.ly + (p.dragged ? 46 : 36),
        dragged: p.dragged,
        vals: enVals,
        fi: FIELDS.length, // 다 채워진 완성행 — 입력 안 열고 표/말풍선에 바로 표시
        splitPending: false,
      };
      const next = [...prev];
      next[idx] = cur;
      next.splice(idx + 1, 0, np);
      return next;
    });
    setActive(null);
    setDraft('');
  };

  const runCalc = (row?: number) => {
    const tgt = row != null ? row : active;
    if (tgt == null) return;
    priceTargetRef.current = row != null ? row : null; // 표 행이면 그 행에, 아니면 말풍선 흐름
    const p = pins[tgt];
    const code = p?.vals['품목코드'] || '';
    const item = p?.vals['품목'] || '';
    const spec = p?.vals['규격'] || '';
    if (!code) {
      cdlg('먼저 품목코드를 입력해주세요.', [{ label: '확인', sec: true }]);
      return;
    }
    const pc = parseCode(code);
    // 지원 자재: 아크릴/포맥스·고무스카시·잔넬·에폭시. 그 외(파싱 실패 포함)는 통일 안내. HTML 이스케이프.
    if (!pc || !['acryl', 'gomu', 'channel', 'epoxy'].includes(pc.calc)) {
      const codeLabel = code.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] || c);
      cdlg(
        `<b>${codeLabel}</b>는 계산기로 계산할수 없습니다.<br>아크릴·포맥스·고무스카시·잔넬·에폭시(갈바/스텐)만 자동 계산됩니다.`,
        [{ label: '확인', sec: true }],
      );
      return;
    }
    if (pc.calc === 'epoxy') {
      cdlg('에폭시는 <b>단가 칸</b>의 “획두께” 드롭다운에서 줄수를 고르면 단가가 채워집니다.', [{ label: '확인', sec: true }]);
      return;
    }
    if (pc.calc === 'channel') {
      // 잔넬 — 피스 단위. 종류=코드, 사이즈=규격(품목 글자는 한/영 구분에만).
      const r = computeChannel(CALC, code, item, spec);
      if (r.ok) applyResult(r.unit, r.qty, r.desc, '개');
      else cdlg((r as { message: string }).message, [{ label: '확인', sec: true }]);
      return;
    }
    if (!item) {
      cdlg('먼저 품목(글자)을 입력해주세요.', [{ label: '확인', sec: true }]);
      return;
    }
    if (pc.calc === 'acryl') {
      const tk = pc.tk;
      const hasKo = /[가-힣]/.test(item);
      const hasEn = /[A-Za-z]/.test(item);
      const doApply = (tt: '한글' | '영문', cmode: 'ko' | 'en' | 'all') => {
        const r = computeAcryl(CALC, tk || '', tt, item, spec, cmode);
        if (r.ok) applyResult(r.unit, r.qty, r.desc);
        else cdlg((r as { message: string }).message, [{ label: '확인', sec: true }]);
      };
      if (hasKo && hasEn) {
        // 한글+영문 혼합 — 기본은 합계(한·영 글자수 각 단가 합)로 한 줄. 원하면 두 줄 분리.
        cdlg('품목에 한글과 영문이 함께 있어요.<br><b>한글+영문 합계</b>로 한 줄에 넣을까요?', [
          {
            label: '합계로 넣기',
            fn: () => {
              const a = computeAuto(code, item, spec);
              if (a) applyResult(a.unit, a.qty, a.note || '한글+영문 합계', '건', a.parts);
              else cdlg('합계 계산에 실패했어요. 두께·규격을 확인하세요.', [{ label: '확인', sec: true }]);
            },
          },
          { label: '한/영 분리', sec: true, fn: () => splitMixed(p, item, tgt) },
        ]);
        return;
      }
      doApply(hasKo ? '한글' : '영문', hasKo ? 'ko' : 'en');
    } else {
      // gomu — 위에서 걸러졌으므로 여기는 고무스카시.
      const r = computeGomu(CALC, pc.tk, item, spec);
      if (r.ok) applyResult(r.unit, r.qty, r.desc);
      else cdlg((r as { message: string }).message, [{ label: '확인', sec: true }]);
    }
  };

  /**
   * 보이는 후보(ri) 주변 창의 근거(사진+grid)만 받아 refs 에 채운다. 모달은 ‹ › 로 한 장씩 넘겨 보므로
   * 30장을 한꺼번에 받을 필요가 없다 — 현재 ±몇 칸만 미리 받고 나머지는 넘길 때 받는다(서버·대역폭 절감,
   * 첫 사진도 더 빨리 뜸). 이미 요청한 인덱스는 건너뛰고, 늦게 온 응답이 새 검색을 덮지 않게 seq 로 가드.
   */
  const prefetchEvAround = (ri: number, seq: number) => {
    const preds = lkPredsRef.current;
    const AHEAD = 3;
    const BEHIND = 1;
    const lo = Math.max(0, ri - BEHIND);
    const hi = Math.min(preds.length - 1, ri + AHEAD);
    for (let i = lo; i <= hi; i++) {
      if (lkEvReqRef.current.has(i)) continue;
      lkEvReqRef.current.add(i);
      const pr = preds[i];
      fetchEvidence(token, pr.ref_invoice_idx, pr.ref_file)
        .then((ev) => {
          if (seq !== lookupSeq.current) return;
          setLookup((l) => {
            if (!l) return l;
            const next = l.refs.slice();
            if (next[i]) next[i] = { ...next[i], evidence: ev };
            return { ...l, refs: next };
          });
        })
        .catch(() => {
          // 실패는 evidence=null 유지(모달이 '불러오는 중' 표시) + 요청기록에서 빼 재시도 가능하게.
          if (seq === lookupSeq.current) lkEvReqRef.current.delete(i);
        });
    }
  };

  // ---- 단가 찾아보기 (slice-11 predict + evidence) ----------------------
  // 태그된 코드들로 병합 검색(공용 헬퍼) → 후보별 근거(사진+명세서 grid) 로드 → 모달 갱신.
  const runLookup = async (codes: string[]) => {
    const { spec, qty, client, item, painting } = lkCtxRef.current;
    const mySeq = ++lookupSeq.current;
    setStatus(painting ? '도장 포함 과거 명세서 조회 중…' : '과거 단가 조회 중…');
    try {
      const preds = await lookupPricesMerged(token, client, codes, spec, qty, {
        fallbackText: `${codes[0] || ''} ${item}`.trim(),
        limit: 100,
        paintingOnly: !!painting,
      });
      if (mySeq !== lookupSeq.current) return; // 더 새로운 검색이 시작됨 → 폐기
      if (preds == null) {
        cdlg('학습 데이터(코퍼스)가 서버에 아직 없습니다. 관리자에게 R2 업로드를 요청하세요.', [{ label: '확인', sec: true }]);
        setStatus('');
        return;
      }
      // 사진 있는 후보만(백엔드가 싼 존재확인으로 photo_available 채움. 구버전이라 전부 undefined 면 필터 생략).
      const withPhoto = <T extends { photo_available?: boolean }>(list: T[]): T[] => {
        const hasFlag = list.some((p) => p.photo_available !== undefined);
        return hasFlag ? list.filter((p) => p.photo_available) : list;
      };
      const dnum = (d?: string) => {
        const m = String(d || '').match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
        return m ? +m[1] * 10000 + +m[2] * 100 + +m[3] : 0;
      };
      // 연관(유사) 코드 확장은 백엔드 lookup 이 한 번에 처리한다(왕복 1번) — 프론트 2차 호출 없음.
      // 사이즈 근접도(score) 우선 → 동률은 최신순. (연관코드까지 한 풀에서 가장 비슷한 사이즈가 위로)
      const sorted = withPhoto(preds).sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || dnum(b.date) - dnum(a.date));
      const total = sorted.length;
      const top = sorted.slice(0, 30);
      const refs: LookupRef[] = top.map((pr) => ({
        reason: pr.reason,
        src: pr.src,
        price: pr.price,
        evidence: null,
        hitPrice: pr.price,
        date: pr.date,
        cspec: pr.size,
        est: estForSize(pr.price, pr.size, spec),
      }));
      const codeLabel = codes.length ? codes.join(' + ') : item || '품목';
      const q =
        (painting ? '🎨 도장비 · ' : '') +
        `"${codeLabel}${spec ? ' / ' + spec : ''}"${client ? ' · ' + client : ''}` +
        (painting ? ' (도장 포함 명세서)' : '');
      // 빠른 렌더: 사진(무거움)을 기다리지 않고 모달을 즉시 띄운 뒤, 사진은 백그라운드로 채운다
      // (보이는 후보부터 — evidence=null 이면 모달이 "사진 불러오는 중" 표시).
      setLpi(0);
      setLkView('search'); // 새 검색 → 검색결과 보기로 복귀
      setLookup({ refs, ri: 0, q, total });
      setStatus('');
      // 후보 원본 보관 + 요청기록 초기화 → 보이는 첫 후보 주변만 미리 받고, 나머지는 넘길 때 받는다.
      lkPredsRef.current = top;
      lkEvReqRef.current = new Set();
      prefetchEvAround(0, mySeq);
    } catch (e) {
      console.error(e);
      cdlg('단가 조회에 실패했습니다.', [{ label: '확인', sec: true }]);
      setStatus('');
    }
  };

  const openLookup = async (row?: number, painting = false) => {
    const tgt = row != null ? row : active;
    if (tgt == null) return;
    if (!painting) {
      // 표 행에서 연 단가찾아보기 — 그 행 품목코드·규격을 키워드로 넣고 바로 찾는다(새 화면).
      const v = pins[tgt]?.vals || {};
      const seed = [v['품목코드'] || v['품목'] || '', v['규격'] || ''].map((x) => x.trim()).filter(Boolean);
      setFinder({ initial: seed, auto: seed.length > 0 });
      return;
    }
    priceTargetRef.current = row != null ? row : null; // 표 행이면 그 행 단가에 적용
    setLkTargetRow(tgt); // 작성중보기에서 노란색으로 강조할 '작성 중이던 행'
    const p = pins[tgt];
    const code = p?.vals['품목코드'] || '';
    const item = p?.vals['품목'] || '';
    if (!code && !item) {
      cdlg('먼저 품목코드를 입력해주세요.', [{ label: '확인', sec: true }]);
      return;
    }
    const spec = p?.vals['규격'] || '';
    const qty = p?.vals['수량'] || '';
    const client = order?.clientCompanyName || '';
    lkCtxRef.current = { spec, qty, client, item, painting };
    const seed = code ? [code] : [];
    setLkCodes(seed);
    setLkInput('');
    setLkSpec(spec); // 규격 입력칸에 그 행 사이즈 표시(사용자가 조정 가능)
    setLkAcOpen(false);
    setLkAcIdx(-1);
    await runLookup(seed);
  };

  // 태그 추가/삭제 시 즉시 재검색(현재 행 규격·거래처 컨텍스트 유지).
  const addLkTag = (c: string) => {
    const t = c.trim();
    setLkInput('');
    setLkAcOpen(false);
    setLkAcIdx(-1);
    if (!t || lkCodes.includes(t)) return;
    const next = [...lkCodes, t];
    setLkCodes(next);
    runLookup(next);
  };
  const removeLkTag = (t: string) => {
    const next = lkCodes.filter((x) => x !== t);
    setLkCodes(next);
    runLookup(next);
  };
  const onLkKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Backspace' && !lkInput && lkCodes.length) {
      removeLkTag(lkCodes[lkCodes.length - 1]);
      return;
    }
    const m = matchCodes(lkInput).filter((c) => !lkCodes.includes(c));
    if (lkAcOpen && m.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setLkAcIdx((i) => Math.min(i + 1, m.length - 1));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setLkAcIdx((i) => Math.max(i - 1, -1));
        return;
      }
      if (e.key === 'Escape') {
        setLkAcOpen(false);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        const d = didYouMean(lkInput, m);
        addLkTag(lkAcIdx >= 0 && m[lkAcIdx] ? m[lkAcIdx] : d || lkInput);
        return;
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (lkInput.trim()) addLkTag(lkInput);
    }
  };

  const applyPrice = (price: number | string) => {
    if (priceTargetRef.current != null) {
      setCell(priceTargetRef.current, '단가', String(price)); // 우측 표 그 행 단가에 채움
      priceTargetRef.current = null;
      setLookup(null);
      return;
    }
    setDraft(String(price));
    setLookup(null);
    setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 0);
  };

  // 다중선택(명세서작성) — 단가찾아보기에서 체크한 행들을 명세서 맨 아래에 새 행으로 추가.
  // 도장비 행은 품목코드를 '도장비'로 통일하고, 규격엔 모달이 채운 짝 가공행 사이즈가 들어온다.
  // 지시서엔 점을 안 찍는다(dragged:false) — OCR 행 추가와 동일.
  const applyPickedRows = (rows: PickedRow[]) => {
    if (!rows.length) {
      setLookup(null);
      return;
    }
    setPins((prev) => [
      ...prev,
      ...rows.map((r, k) => {
        const fee = r.isDojangFee;
        const ay = 30 + (prev.length + k) * 30;
        const vals: Record<string, string> = {
          품목코드: fee ? '도장비' : r.item_code,
          품목: fee ? r.item || '도장비' : r.item,
          규격: r.spec,
          수량: fee ? '1' : r.qty || '',
          단가: formatWon(r.unit_price),
        };
        return { ax: 30, ay, lx: 30, ly: ay, dragged: false, vals, fi: FIELDS.length };
      }),
    ]);
    setLookup(null);
  };

  // ---- 도장비 합치기/펼치기 (비파괴) -----------------------------------
  // 품목코드 '도장비' 개별 행들을 맨 아래 요약행 하나(전체도장비(N건)·수량1·합산단가)로 접는다.
  // 개별 원자는 요약핀 _dojangParts 에 보관 → 펼치기로 복원, 이지폼엔 요약 한 줄만 나간다.
  const dojangSummary = pins.find((p) => p._dojangParts);
  const dojangAtoms = pins.filter((p) => p.vals['품목코드'] === '도장비' && !p._dojangParts);
  // 선택된 행 인덱스만 합친다(+기존 요약핀 있으면 그 원자들도 함께). 비선택 도장비 행은 개별로 남는다.
  const mergeDojang = (selIdx: number[]) => {
    setPins((prev) => {
      const selSet = new Set(selIdx);
      const isAtom = (p: Pin) => p.vals['품목코드'] === '도장비' && !p._dojangParts;
      const selectedAtoms = prev.filter((p, i) => selSet.has(i) && isAtom(p));
      const existing = prev.find((p) => p._dojangParts);
      const parts = [...(existing?._dojangParts || []), ...selectedAtoms.map((a) => ({ ...a.vals }))];
      if (parts.length < 2) return prev;
      // 제거: 기존 요약핀 + 선택된 원자. (비선택 도장비 원자·나머지 행은 유지)
      const others = prev.filter((p, i) => p !== existing && !(selSet.has(i) && isAtom(p)));
      const sum = parts.reduce((s, v) => s + (num(v['단가']) || 0), 0);
      const ay = 30 + others.length * 30;
      const summary: Pin = {
        ax: 30,
        ay,
        lx: 30,
        ly: ay,
        dragged: false,
        fi: FIELDS.length,
        vals: { 품목코드: '도장비', 품목: `전체도장비(${parts.length}건)`, 수량: '1', 단가: formatWon(String(sum)) },
        _dojangParts: parts,
      };
      return [...others, summary];
    });
  };
  const expandDojang = () => {
    setPins((prev) => {
      const summary = prev.find((p) => p._dojangParts);
      if (!summary) return prev;
      const others = prev.filter((p) => p !== summary);
      const atoms: Pin[] = summary._dojangParts!.map((vals, k) => {
        const ay = 30 + (others.length + k) * 30;
        return { ax: 30, ay, lx: 30, ly: ay, dragged: false, fi: FIELDS.length, vals: { ...vals } };
      });
      return [...others, ...atoms];
    });
  };

  // 헤더 [🔎 단가찾아보기] 글로벌 버튼 — 빈 검색 모달을 열고 검색창에 바로 입력받는다.
  // (특정 행/코드로 시드하지 않음 — 사용자가 품목코드를 쳐서 찾는다. 거래처 컨텍스트만 유지.)
  const openLookupBrowse = () => {
    setFinder({ initial: [], auto: false }); // 새 단가찾아보기 — 키워드 입력 화면부터
  };
  // (옛 둘러보기 모달 — 이제 안 씀. 도장비찾아보기는 아직 옛 모달을 쓴다.)
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const openLookupBrowseOld = () => {
    priceTargetRef.current = null;
    setLkTargetRow(null);
    const client = order?.clientCompanyName || '';
    lkCtxRef.current = { spec: '', qty: '', client, item: '' };
    setLkCodes([]);
    setLkInput('');
    setLkSpec('');
    setLkAcOpen(false);
    setLkAcIdx(-1);
    setLookup({ refs: [], ri: 0, q: '', total: 0 }); // 빈 모달 — 검색창 입력 시 검색
    setTimeout(() => lkInputRef.current?.focus(), 60); // 모달 렌더 후 검색창 포커스
  };

  // ---- 저장 (slice-12 estimate API) ------------------------------------
  const buildGrid = () => {
    const today = todayMD();
    return pins.map((p) => {
      const dp = num(p.vals['단가']);
      const qty = num(p.vals['수량']) || 1;
      const supply = dp != null ? Math.round(dp * qty) : null; // 공급가액 = 단가 × 수량(총액).
      return {
        월일: p.vals['월일'] || today,
        품목코드: p.vals['품목코드'] || '',
        품목: p.vals['품목'] || '',
        규격: p.vals['규격'] || '',
        수량: p.vals['수량'] || '',
        단가: p.vals['단가'] || '',
        공급가액: supply != null ? String(supply) : '',
        세액: supply != null ? String(Math.round(supply * 0.1)) : '',
        비고: p.vals['비고'] || '',
        // 핀 위치(말풍선 ax,ay / 리더선 lx,ly / 드래그여부) — 재오픈 시 원위치 복원용.
        // _ 접두사라 이지폼 셀(7키)·공유 합성과 무관(에이전트/매핑이 무시). 옛 저장본엔 없어 복원 시 폴백.
        _ax: p.ax, _ay: p.ay, _lx: p.lx, _ly: p.ly, _dragged: p.dragged,
        // 단가 '한·영 합계' 내역 — 재오픈 시 각주 복원. _ 접두사라 이지폼엔 안 나간다.
        ...(p.sumParts ? { _sumParts: p.sumParts } : {}),
        // 도장비 합치기 요약핀이면 개별 도장비 원자를 함께 저장(비파괴) — 재오픈 시 펼치기 가능.
        ...(p._dojangParts ? { _dojangParts: p._dojangParts } : {}),
        // 행 합치기 원본 — 재오픈 후에도 되돌리기 가능. _ 접두사라 이지폼엔 안 나간다.
        ...(p._mergeParts ? { _mergeParts: p._mergeParts } : {}),
        ...(p.qtyFixed ? { _qtyFixed: true } : {}),
      };
    });
  };

  // 아직 서버에 안 올라간(data:) 참고사진만 올려 URL 로 바꾼다 → 명세서 JSON 의 refPhotos 로 저장.
  const persistRefs = async (orderId: number | string): Promise<string[]> => {
    const src = refsRef.current;
    const out: string[] = [];
    for (const u of src) {
      if (u.startsWith('data:')) {
        const b = await (await fetch(u)).blob();
        out.push(await uploadEstimateRefPhoto(token, orderId, b));
      } else out.push(u);
    }
    // 저장 도중 사진이 추가/삭제되지 않았을 때만 교체(그 사이 바뀌었으면 다음 저장 때 올림).
    if (refsRef.current === src) setRefList(out);
    return out;
  };

  // ---- 자동 임시저장(사용자 2026-12-15) ---------------------------------
  // 저장 안 하고 떠나면(닫기 X·다른 지시서·다른 화면·워처 '작업 완료'로 이동·탭/창 닫기) 거기까지 서버에 임시저장 →
  // 다른 PC 에서도 이어서 봄. 마지막 저장(또는 불러온) 상태와 달라졌을 때만. 비워 둔 건 자동으로 지우지 않음.
  // 이지폼 자동반영 미리보기(efPreview)는 저장 안 하는 화면이라 제외.
  const cleanSigRef = useRef<string | null>(null);
  const [cleanTick, setCleanTick] = useState(0);
  const needCleanRef = useRef(false);
  const markCleanSoon = () => {
    needCleanRef.current = true;
    setCleanTick((t) => t + 1);
  };
  const sigNow = () => JSON.stringify({ g: buildGrid(), r: refsRef.current });
  useEffect(() => {
    if (!needCleanRef.current) return;
    needCleanRef.current = false;
    cleanSigRef.current = sigNow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cleanTick, pins]);
  const leaveSaveRef = useRef<() => void>(() => {});
  // 저장 안 한 변경이 있나 — 비워 둔 건 제외(자동으로 지우지 않음)
  const isDirty = () => {
    if (!order || viewOnly || efPreviewRef.current || cleanSigRef.current == null || needCleanRef.current) return false;
    if (buildGrid().length === 0) return false;
    return sigNow() !== cleanSigRef.current;
  };
  leaveSaveRef.current = () => {
    if (!isDirty() || !order) return;
    const grid = buildGrid();
    cleanSigRef.current = sigNow();
    const refPhotos = refsRef.current.filter((u) => !u.startsWith('data:')); // 아직 안 올린 사진은 못 보냄
    putEstimateOnLeave(token, order.id, { grid, total, savedFrom: 'autoquote', refPhotos, autoSaved: true });
    onSaved?.(); // 카드에 '임시저장' 라벨(화면이 아직 살아 있으면)
  };
  useEffect(() => {
    const onHide = () => leaveSaveRef.current();
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      leaveSaveRef.current(); // 닫기·다른 화면으로 이동(언마운트)
    };
  }, []);

  // 닫기(X)를 직접 누름 → 저장 안 한 게 있으면 물어봄(사용자 2026-12-15). 워처 알림 등으로 화면이 바뀌어
  // 닫히는 건 묻지 않고 강제 임시저장(위 언마운트). 브라우저 탭/창을 닫는 건 브라우저가 묻게 못 해서 자동 임시저장.
  const requestClose = () => {
    if (!onClose) return;
    if (!isDirty()) {
      onClose();
      return;
    }
    cdlg(
      '<b style="font-size:15px">임시저장 하시겠습니까?</b>' +
        '<div style="font-size:13px;margin-top:8px;line-height:1.6">저장하지 않은 내용이 있어요.</div>',
      [
        { label: '임시저장하고 닫기', fn: () => { leaveSaveRef.current(); onClose(); } },
        { label: '저장 안 하고 닫기', sec: true, fn: () => { cleanSigRef.current = sigNow(); onClose(); } },
        { label: '취소', sec: true },
      ],
    );
  };

  // [견적요청](사용자 2026-12-29, [확인요청] 대신) — 명세서 탭과 모바일·태블릿 관리자모드 카드에 빨간 느낌표,
  // 'ㅇㅇㅇ님이 견적을 요청했어요'가 뜬다. 모바일의 [견적 요청하기]와 같은 기록이라 어느 쪽에서든 켜고 끈다.
  const [quoteAsk, setQuoteAsk] = useState<{ on: boolean; by: string }>({ on: false, by: '' });
  const [quoteBusy, setQuoteBusy] = useState(false);
  const quoteNo = viewOnly && !showQuotes ? '' : order?.orderNumber || '';
  useEffect(() => {
    setQuoteAsk({ on: false, by: '' });
    showQuoteImages([], '');
    setQuoteTipOff(false);
    if (!token || !quoteNo) return;
    let alive = true;
    const load = () =>
      fetchQuoteImages(token, quoteNo)
        .then((n) => {
          if (!alive) return;
          setQuoteAsk({ on: !!n.quoteRequested, by: n.quoteRequestedBy || '' });
          showQuoteImages(n.images || [], n.quoteWrittenBy || '');
        })
        .catch(() => { /* 표시만 못 함 — 누르면 그때 오류를 알린다 */ });
    void load();
    window.addEventListener('focus', load); // 그새 모바일에서 견적서를 썼거나 취소했을 수 있다
    return () => {
      alive = false;
      window.removeEventListener('focus', load);
    };
  }, [token, quoteNo, showQuoteImages]);
  const askQuote = () => {
    const on = !quoteAsk.on;
    cdlg(on ? '사장님께 견적작성을 요청해둘까요?' : '견적요청을 취소할까요?', [
      { label: '예', fn: () => void setQuoteRequest(on) },
      { label: '아니오', sec: true },
    ]);
  };
  const setQuoteRequest = async (on: boolean) => {
    if (!quoteNo || quoteBusy) return;
    let me = '';
    try { me = (localStorage.getItem('hdsign_statement_editor_name') || '').trim(); } catch { /* 이름 없이 */ }
    setQuoteBusy(true);
    try {
      const n = await requestQuote(token, quoteNo, on, me);
      setQuoteAsk({ on: !!n.quoteRequested, by: n.quoteRequestedBy || '' });
      onQuoteAsk?.(quoteNo, !!n.quoteRequested, n.quoteRequestedBy || '');
      setStatus(on ? '견적을 요청했어요 — 카드에 빨간 느낌표가 떠요' : '견적요청을 취소했어요');
    } catch (e) {
      efFail(on ? '견적요청을 못 했어요' : '견적요청을 취소하지 못했어요', (e as Error).message, '', [{ label: '닫기', sec: true }]);
    } finally {
      setQuoteBusy(false);
    }
  };
  const save = async () => {
    if (!order) {
      cdlg('주문 컨텍스트가 없습니다. 주문 상세에서 “명세서작성”으로 들어오세요.', [{ label: '확인', sec: true }]);
      return;
    }
    setSaving(true);
    try {
      const grid = buildGrid();
      if (grid.length === 0 && refsRef.current.length === 0) {
        // 행을 전부 지운 채 임시저장 → 임시저장 자체를 해제(원래 빈 상태로). 기존 임시저장이 있으면
        // 서버에서 지우고 '임시저장' 라벨을 뗀다. 없으면 deleteEstimate 가 404 를 조용히 흡수.
        await deleteEstimate(token, order.id);
        markCleanSoon();
        // 새 명세서로 완전히 초기화(사용자 2026-11-25) — 서버는 명세서 행(이지폼 연결 지문·거래처·합친 명세서·
        // 작성완료 시각)을 통째로 지웠으니 화면에 남은 연결도 다 뗀다. 안 떼면 이지폼 거래처 칩·[이지폼에 적용하기]가
        // 그대로 남아 옛 이지폼 명세서를 찾아감.
        efSyncRef.current = null;
        efPrefRef.current = null;
        setEfWhere({});
        setLinkedOrders([]);
        setOrder((o) => (o ? { ...o, hasEstimate: false, easyformUploadedAt: null } : o));
        onCleared?.();
        cdlg(
          '명세서가 비어 있어 새 명세서로 초기화했어요.' +
            '<br><span style="font-size:12px;color:#6b7785">임시저장·작성완료 표시, 이지폼 거래처 연결, 합친 명세서 묶음이 모두 풀렸어요. 이지폼에 있는 명세서는 그대로예요.</span>',
          [{ label: '확인' }],
        );
        return;
      }
      let refPhotos: string[];
      try {
        refPhotos = await persistRefs(order.id);
      } catch (e) {
        console.error(e);
        cdlg('참고사진 업로드에 실패해 저장하지 않았어요. 잠시 후 다시 임시저장해 주세요.', [{ label: '확인', sec: true }]);
        return;
      }
      await putEstimate(token, order.id, { grid, total, savedFrom: 'autoquote', refPhotos });
      markCleanSoon();
      setOrder((o) => (o ? { ...o, hasEstimate: true } : o));
      onSaved?.();
      cdlg(
        '임시저장됐어요. 주문 카드가 노란색으로 바뀌어요.' +
          (refPhotos.length ? `<br><span style="font-size:12px;color:#6b7785">참고사진 ${refPhotos.length}장도 같이 저장했어요.</span>` : ''),
        [{ label: '확인' }],
      );
    } catch (e) {
      console.error(e);
      cdlg('저장에 실패했습니다.', [{ label: '확인', sec: true }]);
    } finally {
      setSaving(false);
    }
  };

  // ---- 이지폼 자동기입 ----------------------------------------------------
  // 워처 manual_fill: 사람이 이지폼 '매출 거래명세서' 새로작성 → 거래처 선택 후 워처 코너 [작성 시작하기 ▶] →
  // 워처가 줄을 넣고 다시 읽어 같으면 저장까지(2026-11-24, 예전엔 저장을 사람이 눌러 '홈페이지에 반영할까요?'가 또 떴음).
  const [efBusy, setEfBusy] = useState(false);
  // [직접 고를게요] — 이 주문의 주문번호를 이지폼 첫 줄 비고에 자동으로 적는다(묻지 않음).
  // 합친 명세서면 같이 묶인 주문번호들도 함께. 나중에 [이지폼에서 열기] 가 이 번호로 찾는다.
  const doSendToEasyform = async (extras: string[]) => {
    if (!order) return;
    const grid = buildGrid();
    const rows = gridToEasyformRows(grid as unknown as Parameters<typeof gridToEasyformRows>[0]);
    if (rows.length === 0) {
      cdlg('기입할 행이 없습니다. 먼저 명세서를 작성하세요.', [{ label: '확인', sec: true }]);
      return;
    }
    if (!(await agentReady())) return;
    const allNos = [orderNoCore(order.orderNumber), ...extras];
    // 첫 줄 비고 = 주문번호들(+ 원래 적힌 메모는 뒤에 유지, 예전 주문번호는 중복 안 되게 뺌).
    const restMemo = (rows[0].remark || '').replace(/(주문-|견적-)?\d{6}-\d{1,4}[,\s]*/g, '').trim();
    rows[0] = { ...rows[0], remark: [allNos.join(', '), restMemo].filter(Boolean).join(' ') };
    setEfBusy(true);
    try {
      // 이지폼 입력 = 확정 명세서. 임시저장을 안 했어도 서버(MySQL autoquote_estimate)에 저장해
      // 매출 데이터로 남긴다. 저장 실패해도 이지폼 입력은 계속(이후 markEasyformUploaded 가 완료시각).
      try {
        // 참고사진 업로드가 실패해도 명세서는 저장 — refPhotos 를 빼고 보내면 서버의 기존 사진은 그대로 남는다.
        let refPhotos: string[] | undefined;
        try {
          refPhotos = await persistRefs(order.id);
        } catch (e) {
          console.error('이지폼 입력 시 참고사진 업로드 실패', e);
        }
        await putEstimate(token, order.id, { grid, total, savedFrom: 'easyform', ...(refPhotos ? { refPhotos } : {}) });
        markCleanSoon();
        // 다른 주문도 같이 → 합친 명세서로 연결(이 주문이 대표, 나머지는 공유).
        if (extras.length) {
          try {
            const res = await syncEstimateFromEasyform(token, { orderNumbers: allNos, grid, total, source: 'fill' });
            setLinkedOrders(res.linked.length > 1 ? res.linked : []);
            if (res.notFound.length) setStatus(`홈페이지에 없는 주문번호: ${res.notFound.join(', ')} — 비고에는 그대로 적혀요`);
          } catch (e) {
            console.error('합친 명세서 연결 실패', e);
          }
        }
        setOrder((o) => (o ? { ...o, hasEstimate: true } : o));
        onSaved?.();
      } catch (e) {
        console.error('이지폼 입력 시 명세서 저장 실패', e);
      }
      const probe = await probeEasyformAgent();
      if (!probe || !probe.easyform) {
        cdlg(EF_AGENT_MISSING_HTML, [{ label: '확인', sec: true }]);
        return;
      }
      // 사람이 이지폼에서 새로작성 → 거래처 선택 → 워처 코너 [작성 시작하기 ▶] → 워처가 입력하고 **저장까지**
      // (사용자 2026-11-24). 이지폼에 실제로 저장된 게 확인됐을 때만 '작성완료'로 바꾼다 — 취소·창 닫기면 그대로.
      const target: EfPushRow[] = rows.map((r) => ({
        item_code: r.item_code,
        item: r.item,
        spec: r.spec,
        qty: r.qty,
        unit_price: r.unit_price,
        remark: r.remark,
      }));
      // 안내(2단계 + 예시 사진)는 화면 오른쪽 아래 워처 안내창에 뜬다(사용자 2026-11-24). 여기는 짧게만.
      const steps =
        `<div style="font-size:13px;margin-top:10px;line-height:1.7">화면 <b>오른쪽 아래 안내창</b>을 보고 진행해주세요.</div>`;
      let done: EfBulkResult | null;
      try {
        done = await runEfPush(
          { phase: 'manual_fill', nos: allNos, target },
          '이지폼에 작성 중',
          (p) =>
            p === 'wait' || !p
              ? `<b style="font-size:15px">이지폼 새로작성</b>` + steps
              : efJobHtml('이지폼에 작성하고 있어요', p),
          '취소',
        );
      } catch (e) {
        efFail(
          '이지폼에 작성하지 못했어요',
          (e as Error).message,
          '홈페이지 명세서는 저장돼 있어요. 저장 버튼까지 눌렀다면 이지폼에 저장됐을 수 있으니 이지폼에서 한 번 확인해주세요.',
          [{ label: '확인', sec: true }],
        );
        return;
      }
      setDialog(null);
      if (!done || done.cancelled) {
        setStatus('이지폼 작성을 취소했어요 — 이지폼엔 저장 안 했어요');
        return;
      }
      if (!done.date) {
        cdlg('이지폼 작업 결과를 못 받았어요. 이 PC 워처가 옛 버전일 수 있어요 — 바로가기를 껐다 다시 켠 뒤 해주세요.', [
          { label: '확인', sec: true },
        ]);
        return;
      }
      const dig = (s: string) => String(s || '').replace(/[^0-9-]/g, '');
      try {
        const res = await syncEstimateFromEasyform(token, {
          orderNumbers: allNos,
          grid,
          total,
          source: 'fill',
          efDate: done.date,
          efTotal: done.total,
          efClient: done.client,
          efBiz: done.biz,
          exact: true,
        });
        window.dispatchEvent(new CustomEvent('hd:efpending-changed'));
        setLinkedOrders(res.linked.length > 1 ? res.linked : []);
        efSyncRef.current = {
          ...(efSyncRef.current || {}),
          efKey: `x|${done.date}|${dig(done.total || '')}`,
          efClient: done.client,
          efBiz: done.biz,
        };
        if (done.client) {
          setEfWhere({ client: done.client, biz: done.biz });
          rememberClientAlias(order.clientCompanyName, done.client);
        }
      } catch (e) {
        console.error('이지폼 작성 후 홈페이지 동기화 실패', e);
      }
      try {
        await markEasyformUploaded(token, order.id);
      } catch (e) {
        console.error(e);
      }
      setOrder((o) => (o ? { ...o, hasEstimate: true, easyformUploadedAt: o.easyformUploadedAt || new Date().toISOString() } : o));
      onSaved?.();
      onEasyformUploaded?.(); // 목록 카드 '명세서작성완료' 배지 즉시 점등(작업중·작업완료 양쪽)
      cdlg(
        `<b style="font-size:16px">작성하고 저장했어요</b>` +
          `<div style="font-size:13px;margin-top:8px;line-height:1.6">이지폼 <b>[${done.biz === 'corp' ? '주식회사' : '개인'}] ${escH(done.client || '')}</b><br>` +
          `${escH(done.date)} · ${target.length}줄 · 합계 <b>${Number(dig(done.total || '')).toLocaleString()}원</b></div>` +
          `<div style="font-size:12px;color:#6b7785;margin-top:6px">비고에 주문번호 ${escH(allNos.join(', '))} 도 적었어요.</div>`,
        [{ label: '확인' }],
      );
    } catch (e) {
      console.error(e);
      cdlg('이지폼 전송에 실패했습니다.', [{ label: '확인', sec: true }]);
    } finally {
      setEfBusy(false);
    }
  };

  // ---- [✏️ 이지폼에 적용하기] — 이미 이지폼에 있는 명세서(초록 '명세서작성완료')를 찾아 바뀐 줄만 고친다 ----
  // 사용자 원칙(2026-11-23): 마지막에 저장 누른 쪽이 덮어쓴다. 이지폼엔 바뀐 줄만(한 줄 추가면 그 한 줄만).
  // 1) 홈페이지 저장 → 2) 워처 push_read: 지문(발행일·합계)으로 그날 하루치 목록에서 열어 읽고 비교 → 3) 바뀔 내용 확인
  // → 4) push_apply: 다시 열어 그대로인지 확인 → 고치기 → 다시 읽어 홈페이지와 같을 때만 [저장] → 5) 지문 갱신.
  const escH = (s: string) =>
    String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] || c);
  const runEfPush = async (
    body: Parameters<typeof startEfBulk>[0],
    title: string,
    render?: (p: string) => string,
    stopLabel?: string,
  ): Promise<EfBulkResult | null> =>
    (await runEfJob(body, title, render, stopLabel)).results?.find((r) => r.key === 'push') || null;
  // 진행 창 — 돌아가는 🔄 + 제목 한 줄 + 진행(워처가 'k / n' 을 보내면 크게). 간결하게(사용자 2026-11-24).
  const efJobHtml = (title: string, p: string) => {
    const n = /^(\d+) \/ (\d+)$/.exec(p);
    return (
      `<div class="aq-efjob"><span class="aq-efjob-spin" aria-hidden="true">🔄</span><b>${title}</b></div>` +
      (n
        ? `<div class="aq-efjob-n">${n[1]} <span>/ ${n[2]}</span></div>`
        : p
          ? `<div class="aq-efjob-p">${escH(p)}</div>`
          : '') +
      `<div class="aq-efjob-lock">이지폼을 확인하는 동안엔 잠시 마우스·키보드를 멈춰 둘게요. (멈추려면 ESC)</div>`
    );
  };
  const runEfJob = async (
    body: Parameters<typeof startEfBulk>[0],
    title: string,
    render?: (p: string) => string,
    stopLabel = '정지',
  ): Promise<EfBulkStatus> => {
    const st0 = await startEfBulk(body);
    if (!st0.started || !st0.id) throw new Error(st0.message || '이지폼 작업을 시작하지 못했어요.');
    const id = st0.id;
    let last: string | null = null;
    const show = (p: string) =>
      cdlg((render || ((x: string) => efJobHtml(title, x)))(p), [
        { label: stopLabel, sec: true, fn: () => void cancelEfBulk(id) },
      ]);
    show('');
    const t0 = Date.now();
    for (;;) {
      await new Promise((r) => setTimeout(r, 600));
      let st: EfBulkStatus;
      try {
        st = await pollEfBulk(id);
      } catch {
        if (Date.now() - t0 > 10 * 60 * 1000) throw new Error('워처가 응답하지 않아요.');
        continue;
      }
      if (st.state === 'running') {
        if ((st.progress || '') !== last) {
          last = st.progress || '';
          show(last);
        }
        continue;
      }
      if (st.state === 'done') return st;
      throw new Error(st.message || '이지폼 작업이 멈췄어요.');
    }
  };
  const efDay = (d: Date) =>
    `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
  // 이지폼에서 이 명세서를 어디서 찾을지 — 지문(실제 발행일·합계)이 있으면 그날 하루치(빠름, 못 찾으면 워처가 앞뒤 7일로
  // 넓힘). 지문이 없으면 납기·이지폼 입력일 중 이른 날 7일 전 ~ 오늘을 거래처 이름 + 비고 주문번호로(발행일은 납기와
  // 다를 수 있음 — 사용자 2026-11-23). 거래처 이름은 이지폼 쪽 이름을 알면 그걸로.
  const efFindWhere = () => {
    const [, kDate, kTotal] = (efSyncRef.current?.efKey || '').split('|');
    const pref = efPrefRef.current;
    const client = efSyncRef.current?.efClient || pref?.client || order?.clientCompanyName || '';
    const biz = efSyncRef.current?.efBiz || pref?.biz || undefined;
    // 이 거래처 명세서만 본다 — 홈페이지 이름 + 이지폼에서 끊는 이름들(사용자 2026-11-24: 다른 업체까지 다 열어 느렸음)
    const clients = [order?.clientCompanyName, efSyncRef.current?.efClient, pref?.client, ...clientAliases(order?.clientCompanyName)]
      .map((s) => String(s || '').trim())
      .filter((s, i, a) => s && a.indexOf(s) === i);
    const dueM = String(order?.dueDate || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    const due = dueM ? `${dueM[1]}.${dueM[2]}.${dueM[3]}` : undefined;
    if (kDate && kTotal) return { date: kDate, total: kTotal, client, biz, clients, due };
    const times = [order?.easyformUploadedAt, order?.dueDate]
      .map((s) => (s ? new Date(s).getTime() : NaN))
      .filter((t) => Number.isFinite(t));
    const base = times.length ? Math.min(...times) : Date.now();
    // 끝 = 오늘 + 한 달 — 발행일을 미래 날짜로 끊은 명세서도 찾게(사용자 2026-11-23)
    return {
      from: efDay(new Date(base - 7 * 86400000)),
      to: efDay(new Date(Date.now() + 31 * 86400000)),
      client,
      biz,
      clients,
      due,
    };
  };
  // 이지폼에서 명세서를 찾은 순간 — 최신 발행일·합계·이지폼 거래처를 홈페이지에 기억(명세서 본문은 그대로).
  // 지문 합계가 옛 값이면 매번 같은 날 명세서를 다 열어 찾게 되므로(2026-11-23 실제로 못 찾음) 찾을 때마다 맞춘다.
  const rememberEfLocation = async (date: string, total: string, client?: string, biz?: string) => {
    if (!order || !date || !total) return;
    const r = await locateEasyform(token, order.id, { efDate: date, efTotal: total, efClient: client, efBiz: biz });
    const c = r?.efClient || client || '';
    const bz = r?.efBiz || biz || '';
    efSyncRef.current = {
      ...(efSyncRef.current || {}),
      ...(r?.efKey ? { efKey: r.efKey } : {}),
      ...(c ? { efClient: c } : {}),
      ...(bz ? { efBiz: bz } : {}),
    };
    if (c) setEfWhere({ client: c, biz: bz });
  };
  // 워처(또는 명세서 자동작성)가 꺼져 있으면 아무것도 하기 전에 먼저 켜라고 알린다(사용자 2026-11-24).
  const agentReady = async (): Promise<boolean> => {
    const p = await probeEasyformAgent();
    if (p?.easyform) return true;
    cdlg(EF_AGENT_MISSING_HTML, [{ label: '확인', sec: true }]);
    return false;
  };
  // 연동 안 된 명세서의 [이지폼에서 열기] — 먼저 '이지폼에서 명세서를 찾고 있어요'(k / n)를 띄우고 워처가 그 거래처의
  // 납기 앞뒤 1일 명세서만 빠르게 열어 본다. 찾으면 이지폼에 띄움, 못 찾으면 '찾지 못했어요' → 키워드로 찾기 화면(사용자 2026-11-24).
  const quickOpen = async (nos: string[]) => {
    if (!order) return;
    const where = efFindWhere();
    // 납기 없으면 주문번호 날짜(yyMMdd-n)
    const m6 = orderNoCore(order.orderNumber).match(/^(\d{2})(\d{2})(\d{2})-/);
    const due = where.due || (m6 ? `20${m6[1]}.${m6[2]}.${m6[3]}` : '');
    const toKeyword = async (why = '이지폼에서 이 명세서를 찾지 못했어요') => {
      cdlg(
        `<b style="font-size:15px">${escH(why)}</b>` +
          `<div style="font-size:13px;margin-top:8px">키워드로 찾아볼게요.</div>`,
        [],
      );
      await new Promise((r) => setTimeout(r, 1200));
      setDialog(null);
      setEfBulkOpen(true);
    };
    if (!due) {
      setEfBulkOpen(true);
      return;
    }
    setEfBusy(true);
    try {
      const probe = await probeEasyformAgent();
      if (!probe || !probe.easyform) {
        cdlg(EF_AGENT_MISSING_HTML, [{ label: '확인', sec: true }]);
        return;
      }
      let r: EfBulkResult | null = null;
      try {
        r = await runEfPush(
          { phase: 'open_quick', nos, due, days: 1, client: where.client, clients: where.clients, biz: where.biz },
          '이지폼에서 명세서를 찾고 있어요',
        );
      } catch (e) {
        console.error('이지폼 빠른 찾기 멈춤', e);
      }
      if (r?.found && r.date) {
        setDialog(null);
        void rememberEfLocation(r.date, r.total || '', r.client || undefined, r.biz);
        return;
      }
      await toKeyword();
    } finally {
      setEfBusy(false);
    }
  };
  // [이지폼에서 열기] — 그 명세서를 찾아서 이지폼 화면에 띄운다(읽기만, 저장 없음).
  const openInEasyform = async () => {
    if (!order) return;
    const own = orderNoCore(order.orderNumber);
    const nos = (linkedOrders.length > 1 ? linkedOrders.map((l) => orderNoCore(l.orderNumber)) : [own]).filter(Boolean);
    if (own && !nos.includes(own)) nos.push(own);
    if (!(await agentReady())) return;
    const [, kDate, kTotal] = (efSyncRef.current?.efKey || '').split('|');
    if (!order.easyformUploadedAt && !(kDate && kTotal)) {
      void quickOpen(nos); // 아직 홈페이지와 연동 안 된 명세서 → 먼저 빠르게 찾고, 없으면 키워드 화면
      return;
    }
    setEfBusy(true);
    try {
      const probe = await probeEasyformAgent();
      if (!probe || !probe.easyform) {
        cdlg(EF_AGENT_MISSING_HTML, [{ label: '확인', sec: true }]);
        return;
      }
      const r = await runEfPush({ phase: 'open_show', nos, ...efFindWhere() }, '이지폼에서 명세서를 찾고 있어요');
      setDialog(null);
      if (!r?.date) throw new Error('이 PC 워처가 옛 버전일 수 있어요 — 바로가기를 껐다 다시 켠 뒤 해주세요.');
      void rememberEfLocation(r.date, r.total || '', r.client, r.biz);
    } catch (e) {
      efFail('이지폼에서 못 열었어요', (e as Error).message, '', [
          { label: '이지폼에서 찾아 가져오기', fn: () => setEfBulkOpen(true) },
          { label: '닫기', sec: true },
        ],
      );
    } finally {
      setEfBusy(false);
    }
  };
  const editInEasyform = async () => {
    if (!order) return;
    const grid = buildGrid();
    const target: EfPushRow[] = gridToEasyformRows(grid as unknown as Parameters<typeof gridToEasyformRows>[0]).map(
      (r) => ({ item_code: r.item_code, item: r.item, spec: r.spec, qty: r.qty, unit_price: r.unit_price, remark: r.remark }),
    );
    if (!target.length) {
      cdlg('반영할 줄이 없어요. 명세서를 먼저 작성하세요.', [{ label: '확인', sec: true }]);
      return;
    }
    const own = orderNoCore(order.orderNumber);
    // 합친 명세서면 대표 주문이 먼저(동기화 때 대표 유지)
    const nos = (linkedOrders.length > 1 ? linkedOrders.map((l) => orderNoCore(l.orderNumber)) : [own]).filter(Boolean);
    if (own && !nos.includes(own)) nos.push(own);
    const fail = (msg: string, offerNew = false) =>
      efFail(
        '이지폼에 반영하지 못했어요',
        msg,
        '홈페이지 명세서는 저장돼 있어요. 이지폼은 바뀌지 않았어요.',
        offerNew
          ? [
              { label: '이지폼에 새로 작성하기', fn: () => newFillDirect() },
              { label: '닫기', sec: true },
            ]
          : [{ label: '확인', sec: true }],
      );
    const fail2 = (e: Error) =>
      efFail('이지폼엔 저장했는데 홈페이지 상태를 못 바꿨어요', e.message, '인터넷을 확인하고 [이지폼에 적용하기]를 한 번 더 눌러주세요.', [
        { label: '확인', sec: true },
      ]);
    setEfBusy(true);
    try {
      const probe = await probeEasyformAgent();
      if (!probe || !probe.easyform) {
        cdlg(EF_AGENT_MISSING_HTML, [{ label: '확인', sec: true }]);
        return;
      }
      // 1) 홈페이지 먼저 저장(저장 누른 쪽 = 최종본)
      let refPhotos: string[] | undefined;
      try {
        refPhotos = await persistRefs(order.id);
      } catch (e) {
        console.error('참고사진 업로드 실패', e);
      }
      await putEstimate(token, order.id, { grid, total, savedFrom: 'autoquote', ...(refPhotos ? { refPhotos } : {}) });
      markCleanSoon();
      setOrder((o) => (o ? { ...o, hasEstimate: true } : o));
      onSaved?.();
      // 2) 이지폼에 그 명세서를 띄우고 워처 카드 "이 명세서가 맞나요?"(네/아니오) — 사용자 2026-11-23.
      //    네 = 바뀐 줄만 고치고 홈페이지와 같을 때만 저장, 아니오 = 아무것도 안 바꾸고 홈페이지로 돌아옴.
      let done: EfBulkResult | null;
      try {
        done = await runEfPush(
          { phase: 'push_confirm', nos, target, ...efFindWhere() },
          '이지폼에서 명세서를 찾고 있어요',
        );
      } catch (e) {
        fail((e as Error).message, /못 찾았/.test((e as Error).message));
        return;
      }
      setDialog(null);
      if (!done?.date) {
        fail('이지폼 명세서를 읽지 못했어요. 이 PC 워처가 옛 버전일 수 있어요 — 바로가기를 껐다 다시 켠 뒤 해주세요.');
        return;
      }
      if (done.cancelled) {
        // 아니오 = 이 명세서가 아님 → 위치는 기억하지 않음. 사람이 맞는 명세서를 직접 고쳐 저장하면
        // 저장 감지(자동반영)가 지시서를 고르게 해서 연동한다(사용자 2026-11-23).
        cdlg(
          `<b style="font-size:15px">맞는 명세서를 찾지 못했어요</b>` +
            `<div style="font-size:13px;margin-top:8px;line-height:1.6">이지폼에서 맞는 명세서를 직접 열어 고친 뒤 <b>[저장]</b>을 눌러 주세요.<br>` +
            `저장하면 지시서를 골라서 홈페이지에 반영할 수 있어요.</div>`,
          [{ label: '확인' }],
        );
        return;
      }
      // 내용이 이미 같아도(done.same) 완료·연동 상태와 위치는 저장한 그대로 덮어쓴다(사용자 2026-12-24)
      const newDate = done.date;
      const newTotal = done.total || '';
      // 3) 지문 갱신 — 다음 수정·이지폼 저장 자동반영이 이 명세서를 바로 알아보게
      try {
        await syncEstimateFromEasyform(token, {
          orderNumbers: nos,
          grid,
          total,
          source: 'push',
          exact: true,
          efDate: newDate,
          efTotal: newTotal,
          efClient: done.client,
          efBiz: done.biz,
        });
        const [kClient] = (efSyncRef.current?.efKey || 'none').split('|');
        efSyncRef.current = {
          ...(efSyncRef.current || {}),
          efKey: `${kClient}|${newDate}|${String(newTotal).replace(/[^0-9-]/g, '')}`,
          efClient: done.client || efSyncRef.current?.efClient,
          efBiz: done.biz,
        };
        if (done.client) setEfWhere({ client: done.client, biz: done.biz });
        setOrder((o) => (o ? { ...o, hasEstimate: true, easyformUploadedAt: o.easyformUploadedAt || new Date().toISOString() } : o));
        window.dispatchEvent(new CustomEvent('hd:efpending-changed'));
        onSaved?.();
        onEasyformUploaded?.();
      } catch (e) {
        console.error('이지폼 반영 후 지문 갱신 실패', e);
        fail2(e as Error);
        return;
      }
      setStatus(done.same ? '이지폼 명세서가 이미 홈페이지와 같아요 — 완료 상태로 맞췄어요' : `이지폼에 적용하고 저장했어요 — ${newDate} · 합계 ${Number(String(newTotal).replace(/[^0-9-]/g, '')).toLocaleString()}원`);
    } catch (e) {
      console.error(e);
      fail((e as Error).message || '알 수 없는 오류');
    } finally {
      setEfBusy(false);
    }
  };

  // ---- [이지폼 새로 작성] — 거래처를 미리 골라 두고(예전에 끊은 이지폼 거래처) 워처가 새로작성→거래처→입력→저장 ----
  // 사용자 요청(2026-11-23): 지시서 거래처와 명세서 거래처가 다를 때가 있고(A로 나가 B로 끊음), 개인/주식회사를 번갈아
  // 끊기도 → 지문(이 거래처 주문들의 발행일·합계) × 이지폼 목록(올해)으로 예전에 끊은 곳을 찾아 먼저 골라 둔다.
  const [efNew, setEfNew] = useState<null | {
    webClient: string;
    rowsCount: number;
    total: number;
    history: EfClientChoice[];
    similar: EfClientChoice[];
    resolve: (c: EfClientChoice | 'manual' | null) => void;
  }>(null);
  // [이지폼 새로 작성] = 묻거나 찾지 않고 바로 워처 새로작성 안내(사람이 새로작성·거래처 고름 → 워처가 입력·저장).
  // 예전엔 이지폼 목록을 먼저 뽑아 거래처·기존 명세서를 확인했는데, 없는 걸 아는 경우엔 오히려 번거로움 →
  // 있는지는 사람이 [이지폼에서 열기]로 직접 확인(사용자 2026-11-25). 아래 newFillEasyform(자동 거래처 선택)은 지금 안 씀.
  const newFillDirect = () => {
    if (!order) {
      cdlg('주문 컨텍스트가 없습니다. 주문 상세에서 “명세서작성”으로 들어오세요.', [{ label: '확인', sec: true }]);
      return;
    }
    const own = orderNoCore(order.orderNumber);
    void doSendToEasyform(linkedOrders.map((l) => orderNoCore(l.orderNumber)).filter((n) => n && n !== own));
  };
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const newFillEasyform = async () => {
    if (!order) {
      cdlg('주문 컨텍스트가 없습니다. 주문 상세에서 “명세서작성”으로 들어오세요.', [{ label: '확인', sec: true }]);
      return;
    }
    const own = orderNoCore(order.orderNumber);
    const extras = linkedOrders.map((l) => orderNoCore(l.orderNumber)).filter((n) => n && n !== own);
    const grid = buildGrid();
    const rows = gridToEasyformRows(grid as unknown as Parameters<typeof gridToEasyformRows>[0]);
    if (!rows.length) {
      cdlg('입력할 줄이 없습니다. 먼저 명세서를 작성하세요.', [{ label: '확인', sec: true }]);
      return;
    }
    const allNos = [own, ...extras].filter(Boolean);
    const restMemo = (rows[0].remark || '').replace(/(주문-|견적-)?\d{6}-\d{1,4}[,\s]*/g, '').trim();
    rows[0] = { ...rows[0], remark: [allNos.join(', '), restMemo].filter(Boolean).join(' ') };
    const target: EfPushRow[] = rows.map((r) => ({
      item_code: r.item_code,
      item: r.item,
      spec: r.spec,
      qty: r.qty,
      unit_price: r.unit_price,
      remark: r.remark,
    }));
    const fail = (msg: string) =>
      efFail('이지폼에 작성하지 못했어요', msg, '홈페이지 명세서는 저장돼 있어요.', [
          { label: '직접 고를게요', fn: () => void doSendToEasyform(extras) },
          { label: '닫기', sec: true },
        ],
      );
    let manual = false;
    setEfBusy(true);
    try {
      const probe = await probeEasyformAgent();
      if (!probe || !probe.easyform) {
        cdlg(EF_AGENT_MISSING_HTML, [{ label: '확인', sec: true }]);
        return;
      }
      // 홈페이지 먼저 저장
      let refPhotos: string[] | undefined;
      try {
        refPhotos = await persistRefs(order.id);
      } catch (e) {
        console.error('참고사진 업로드 실패', e);
      }
      await putEstimate(token, order.id, { grid, total, savedFrom: 'easyform', ...(refPhotos ? { refPhotos } : {}) });
      markCleanSoon();
      setOrder((o) => (o ? { ...o, hasEstimate: true } : o));
      onSaved?.();
      // 예전에 어디로 끊었나 — 이지폼 목록(올해, 주식회사·개인) × 이 거래처 주문들의 지문
      let lists: { biz: 'corp' | 'personal'; rows: EfListRow[] }[];
      try {
        lists = (await runEfJob({ phase: 'export' }, '이지폼 거래처 기록 확인 중…')).lists || [];
      } catch (e) {
        fail((e as Error).message);
        return;
      }
      setDialog(null);
      // 목록을 뽑은 김에 거래처별 이지폼 익히기(서버에 기억, 다른 PC도 사용) — 실패해도 무시
      void learnFromLists(token, lists).catch((e) => console.error('이지폼 거래처 익히기 실패', e));
      const webClient = order.clientCompanyName || '';
      const keys = (await getEasyformUsedKeys(token)).filter((k) => webClient && k.client === webClient);
      const dig = (s: string) => String(s || '').replace(/[^0-9-]/g, '');
      const allMap = new Map<string, EfClientChoice>();
      const hist = new Map<string, EfClientChoice>();
      const bump = (m: Map<string, EfClientChoice>, r: EfListRow) => {
        if (!r.bizNo) return;
        const k = `${r.biz}|${r.bizNo}`;
        const c = m.get(k) || { biz: r.biz, client: r.client, bizNo: r.bizNo, count: 0, last: '' };
        c.count += 1;
        if (r.date > c.last) {
          c.last = r.date;
          c.client = r.client;
        }
        m.set(k, c);
      };
      for (const l of lists) for (const r of l.rows) bump(allMap, r);
      for (const k of keys) {
        for (const l of lists) {
          for (const r of l.rows) if (r.date === k.date && dig(r.total) === dig(k.total)) bump(hist, r);
        }
      }
      const byUse = (a: EfClientChoice, b: EfClientChoice) => b.count - a.count || b.last.localeCompare(a.last);
      const history = [...hist.values()].sort(byUse);
      const all = [...allMap.values()].sort(byUse);
      const similar = history.length
        ? []
        : all
            .map((c) => ({ c, s: clientSim(webClient, c.client) }))
            .filter((x) => x.s >= 0.6)
            .sort((a, b) => b.s - a.s || byUse(a.c, b.c))
            .slice(0, 5)
            .map((x) => x.c);
      const choice = await new Promise<EfClientChoice | 'manual' | null>((resolve) =>
        setEfNew({ webClient, rowsCount: target.length, total, history, similar, resolve }),
      );
      setEfNew(null);
      if (choice === 'manual') {
        manual = true;
        return;
      }
      if (!choice) return;
      rememberClientAlias(webClient, choice.client);
      // 발행일 = 납기(사용자 2026-11-24) — 납기가 없으면 워처가 이지폼 기본(오늘) 그대로
      const newDueM = String(order?.dueDate || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
      const newDue = newDueM ? `${newDueM[1]}.${newDueM[2]}.${newDueM[3]}` : undefined;
      let done: EfBulkResult | null;
      try {
        done = await runEfPush(
          { phase: 'new_fill', biz: choice.biz, bizNo: choice.bizNo, client: choice.client, target, due: newDue },
          `이지폼 [${choice.biz === 'corp' ? '주식회사' : '개인'}] ${escH(choice.client)} 에 작성 중…`,
        );
      } catch (e) {
        fail((e as Error).message);
        return;
      }
      setDialog(null);
      if (!done?.date) {
        fail('이지폼 작업 결과를 못 받았어요. 이 PC 워처가 옛 버전일 수 있어요 — 바로가기를 껐다 다시 켠 뒤 해주세요.');
        return;
      }
      // 홈페이지에 지문 남기기(다음 [이지폼 명세서 수정]·자동반영이 이 명세서를 바로 알아보게) + 완료 배지
      try {
        const res = await syncEstimateFromEasyform(token, {
          orderNumbers: allNos,
          grid,
          total,
          source: 'fill',
          efDate: done.date,
          efTotal: done.total,
          efClient: done.client || choice.client,
          efBiz: choice.biz,
        });
        setLinkedOrders(res.linked.length > 1 ? res.linked : []);
        efSyncRef.current = {
          ...(efSyncRef.current || {}),
          efKey: `x|${done.date}|${dig(done.total || '')}`,
          efClient: done.client || choice.client,
          efBiz: choice.biz,
        };
        setEfWhere({ client: done.client || choice.client, biz: choice.biz });
      } catch (e) {
        console.error('이지폼 작성 후 홈페이지 동기화 실패', e);
      }
      try {
        await markEasyformUploaded(token, order.id);
      } catch (e) {
        console.error(e);
      }
      setOrder((o) => (o ? { ...o, hasEstimate: true, easyformUploadedAt: o.easyformUploadedAt || new Date().toISOString() } : o));
      onSaved?.();
      onEasyformUploaded?.();
      cdlg(
        `<b style="font-size:16px">저장되었습니다</b>` +
          `<div style="font-size:13px;margin-top:8px;line-height:1.6">이지폼 <b>[${choice.biz === 'corp' ? '주식회사' : '개인'}] ${escH(done.client || choice.client)}</b><br>` +
          `${escH(done.date)} · ${target.length}줄 · 합계 <b>${Number(dig(done.total || '')).toLocaleString()}원</b></div>` +
          `<div style="font-size:12px;color:#6b7785;margin-top:6px">비고에 주문번호 ${escH(allNos.join(', '))} 도 적었어요.</div>`,
        [{ label: '확인' }],
      );
    } catch (e) {
      console.error(e);
      fail((e as Error).message || '알 수 없는 오류');
    } finally {
      setEfBusy(false);
      if (manual) void doSendToEasyform(extras);
    }
  };

  // ---- 공유 (Canvas 합성 → 클립보드) ------------------------------------
  // 무엇을 공유할지 셋 중 고른다: 지시서만 / 명세서만 / 전부(지시서+명세서).
  const captureShare = () => {
    cdlg('무엇을 공유할까요?', [
      { label: '📷 지시서만', fn: () => doShare('worksheet') },
      { label: '📄 명세서만', fn: () => doShare('statement') },
      { label: '📷📄 전부 공유', fn: () => doShare('both') },
    ]);
  };

  // mode: 'worksheet'=지시서(사진+말풍선)만 · 'statement'=명세서(표)만 · 'both'=둘 다.
  // 참고사진은 지시서가 포함될 때만 곁들인다(클립보드 1장 제한 → 파일로 함께 저장).
  const doShare = (mode: 'worksheet' | 'statement' | 'both') => {
    const wantPhoto = mode !== 'statement';
    const wantTable = mode !== 'worksheet';
    const img = imgRef.current;
    if (wantPhoto && (!img || !imgSrc)) {
      cdlg('사진을 먼저 붙여넣으세요.', [{ label: '확인', sec: true }]);
      return;
    }
    const nw = wantPhoto && img ? img.naturalWidth : 0;
    const nh = wantPhoto && img ? img.naturalHeight : 0;
    const sx = wantPhoto && img ? nw / (img.clientWidth || 1) : 1;
    const sy = wantPhoto && img ? nh / (img.clientHeight || 1) : 1;

    // ── 오른쪽 명세서(표) 메트릭 — 표 너비가 사진 너비의 약 2/3 가 되도록 글자 크기를 정한다.
    //    (사진:표 ≈ 3:2 — 작성 화면 비율. 예전엔 nh/42·상한40 이라 고해상 사진에서 표가 너무 작았음.) ──
    const colSpec: { key: string; label: string; m: number; align: 'left' | 'center' | 'right' }[] = [
      { key: '번호', label: '', m: 2.0, align: 'center' },
      { key: '품목코드', label: '품목코드', m: 4.6, align: 'left' },
      { key: '품목', label: '품목', m: 12, align: 'left' },
      { key: '규격', label: '규격', m: 4.4, align: 'left' },
      { key: '수량', label: '수량', m: 3.0, align: 'right' },
      { key: '단가', label: '단가', m: 5.6, align: 'right' },
      { key: '공급가액', label: '공급가액', m: 6.4, align: 'right' },
    ];
    const mSum = colSpec.reduce((s, c) => s + c.m, 0) + 1.2; // 열 가중치 합 + 좌우 패딩(tfs*0.6*2)
    // 표폭 ≈ 사진폭 × 2/3. 명세서만 공유(사진 없음)면 고정 기준폭으로 또렷하게.
    const tableBaseW = wantPhoto ? nw * (2 / 3) : 1300;
    const tfs = Math.max(22, Math.round(tableBaseW / mSum));
    const cols = colSpec.map((c) => ({ key: c.key, label: c.label, w: tfs * c.m, align: c.align }));
    const tpad = tfs * 0.6;
    const tw = cols.reduce((s, c) => s + c.w, 0) + tpad * 2;
    const titleH = tfs * 2.6,
      headH = tfs * 2.1,
      rh = tfs * 2.0,
      footH = tfs * 2.8;
    const nRows = Math.max(pins.length, 1);
    const th = titleH + headH + rh * nRows + footH;

    const GAP = wantPhoto && wantTable ? Math.round(tfs * 0.8) : 0;
    const cv = document.createElement('canvas');
    cv.width = (wantPhoto ? nw : 0) + GAP + (wantTable ? tw : 0);
    cv.height = Math.max(wantPhoto ? nh : 0, wantTable ? th : 0);
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cv.width, cv.height);

    // ── 왼쪽: 사진 + 말풍선 — 지시서/전부 모드에서만 ──────────────────
    if (wantPhoto && img) {
    try {
      ctx.drawImage(img, 0, 0, nw, nh);
    } catch {
      cdlg('이미지 처리 실패', [{ label: '확인', sec: true }]);
      return;
    }
    const fs = Math.max(13, Math.round(13 * sx));
    const fs2 = Math.round(fs * (11 / 12)); // 아랫줄(단가·수량·합계)은 화면처럼 살짝 작게.
    const font1 = '700 ' + fs + 'px sans-serif';
    const font2 = '600 ' + fs2 + 'px sans-serif';
    const maxTextW = fs * (380 / 12) - fs * 1.4; // 화면 말풍선 max-width 380px 대응
    const clip = (s: string): string => {
      let t = s;
      if (ctx.measureText(t).width <= maxTextW) return t;
      while (t.length > 1 && ctx.measureText(t + '…').width > maxTextW) t = t.slice(0, -1);
      return t + '…';
    };
    ctx.textBaseline = 'middle';
    pins.forEach((p, i) => {
      // 화면 말풍선과 같은 2줄: (위) "품목" 규격 (아래) 단가원 ×수량개 = 합계원.
      // 지시서에 배치 안 된(빼낸·글자AI 등) 행은 화면처럼 그리지 않는다.
      if (!p.dragged || !pinLabel(p)) return;
      const top = [p.vals['품목'] ? `"${p.vals['품목']}"` : '', p.vals['규격']].filter(Boolean).join(' ');
      const dp = num(p.vals['단가']);
      const qty = num(p.vals['수량']) || 1;
      const priceLine =
        dp != null
          ? `${dp.toLocaleString()}원 ×${qty}개 = ${(dp * qty).toLocaleString()}원${p.sumParts ? ' (한·영 합계)' : ''}`
          : '';
      const lines: { t: string; font: string; lh: number }[] = [];
      if (top) {
        ctx.font = font1;
        lines.push({ t: clip(top), font: font1, lh: fs * 1.3 });
      }
      if (priceLine) {
        ctx.font = font2;
        lines.push({ t: clip(priceLine), font: font2, lh: fs2 * 1.3 });
      }
      const c = pinColor(i);
      const ax = p.ax * sx,
        ay = p.ay * sy,
        lx = p.lx * sx,
        ly = p.ly * sy;
      const padx = fs * 0.75,
        pady = fs * 0.35,
        lineGap = lines.length > 1 ? fs * 0.17 : 0,
        r = fs * 0.55;
      let textW = 0;
      for (const ln of lines) {
        ctx.font = ln.font;
        textW = Math.max(textW, ctx.measureText(ln.t).width);
      }
      const w = textW + padx * 2,
        h = lines.reduce((s, ln) => s + ln.lh, 0) + lineGap + pady * 2;
      let bx: number, by: number;
      if (p.dragged) {
        bx = lx - w / 2; // 리더선이 말풍선 정중앙에 닿도록 박스를 드롭 지점 중앙에.
        by = ly - h / 2;
        ctx.strokeStyle = c;
        ctx.lineWidth = fs * 0.16;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(lx, ly);
        ctx.stroke();
      } else {
        bx = ax - 10 * sx;
        by = ay - 9 * sx - h;
      }
      // 말풍선이 사진 우측을 넘으면 안쪽으로 당겨 그린다(표 영역 침범 방지 — cv.width 아닌 사진폭 nw 기준).
      if (bx + w > nw - 2) bx = nw - w - 2;
      if (bx < 2) bx = 2;
      ctx.fillStyle = c;
      ctx.beginPath();
      ctx.moveTo(bx + r, by);
      ctx.arcTo(bx + w, by, bx + w, by + h, r);
      ctx.arcTo(bx + w, by + h, bx, by + h, r);
      ctx.arcTo(bx, by + h, bx, by, r);
      ctx.arcTo(bx, by, bx + w, by, r);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'left';
      {
        let yy = by + pady;
        lines.forEach((ln, k) => {
          ctx.font = ln.font;
          ctx.fillText(ln.t, bx + padx, yy + ln.lh / 2);
          yy += ln.lh + (k === 0 ? lineGap : 0);
        });
      }
      ctx.fillStyle = c;
      ctx.beginPath();
      ctx.arc(ax, ay, fs * 0.35, 0, 7);
      ctx.fill();
      ctx.lineWidth = fs * 0.12;
      ctx.strokeStyle = '#fff';
      ctx.stroke();
    });
    }

    // ── 오른쪽: 명세서 표 (화면의 grid 를 캔버스로 재현) — 명세서/전부 모드에서만 ──
    if (wantTable) {
    const ox = wantPhoto ? nw + GAP : 0;
    const cellText = (p: Pin, key: string): string => {
      const v = p.vals;
      if (key === '공급가액') {
        const u = num(v['단가']);
        return u == null ? '' : (u * (num(v['수량']) || 1)).toLocaleString();
      }
      if (key === '단가') {
        const u = num(v['단가']);
        return u == null ? '' : u.toLocaleString();
      }
      return v[key] || '';
    };
    // 셀 폭을 넘는 글자는 … 로 줄인다.
    const fitText = (text: string, maxW: number): string => {
      let t = String(text);
      if (ctx.measureText(t).width <= maxW) return t;
      while (t.length > 1 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
      return t + '…';
    };
    const cellX = (col: (typeof cols)[number], left: number): number =>
      col.align === 'right' ? left + col.w - tfs * 0.35 : col.align === 'center' ? left + col.w / 2 : left + tfs * 0.35;

    ctx.textBaseline = 'middle';
    // 제목 줄 — "견적" + 거래처.
    ctx.fillStyle = '#0f172a';
    ctx.textAlign = 'left';
    ctx.font = '800 ' + Math.round(tfs * 1.15) + 'px sans-serif';
    ctx.fillText('견적', ox + tpad, titleH / 2);
    const tag = order ? order.clientCompanyName || order.orderNumber || '' : '';
    if (tag) {
      ctx.textAlign = 'right';
      ctx.font = '600 ' + Math.round(tfs * 0.92) + 'px sans-serif';
      ctx.fillStyle = '#475569';
      ctx.fillText(fitText(String(tag), tw * 0.5), ox + tw - tpad, titleH / 2);
    }
    // 헤더 줄.
    let ty = titleH;
    ctx.fillStyle = '#f1f5f9';
    ctx.fillRect(ox, ty, tw, headH);
    ctx.fillStyle = '#334155';
    ctx.font = '700 ' + Math.round(tfs * 0.9) + 'px sans-serif';
    {
      let cx = ox + tpad;
      for (const col of cols) {
        if (col.label) {
          ctx.textAlign = col.align;
          ctx.fillText(col.label, cellX(col, cx), ty + headH / 2);
        }
        cx += col.w;
      }
    }
    ty += headH;
    // 데이터 행.
    pins.forEach((p, i) => {
      const rowY = ty + rh * i;
      const my = rowY + rh / 2;
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(ox, rowY + rh);
      ctx.lineTo(ox + tw, rowY + rh);
      ctx.stroke();
      // 번호 배지(핀 색).
      const c = pinColor(i);
      const bcx = ox + tpad + cols[0].w / 2;
      ctx.fillStyle = c;
      ctx.beginPath();
      ctx.arc(bcx, my, tfs * 0.62, 0, 7);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.font = '700 ' + Math.round(tfs * 0.8) + 'px sans-serif';
      ctx.fillText(String(i + 1), bcx, my);
      // 셀 값.
      ctx.fillStyle = '#1e293b';
      ctx.font = Math.round(tfs * 0.96) + 'px sans-serif';
      let cx = ox + tpad + cols[0].w;
      for (let k = 1; k < cols.length; k++) {
        const col = cols[k];
        const raw = cellText(p, col.key);
        if (raw) {
          ctx.textAlign = col.align;
          ctx.fillText(fitText(raw, col.w - tfs * 0.7), cellX(col, cx), my);
        }
        cx += col.w;
      }
    });
    ty += rh * nRows;
    // 합계 줄.
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(ox, ty, tw, footH);
    ctx.fillStyle = '#0f172a';
    ctx.textAlign = 'left';
    ctx.font = '700 ' + Math.round(tfs) + 'px sans-serif';
    ctx.fillText('합계', ox + tpad, ty + footH / 2);
    ctx.textAlign = 'right';
    ctx.font = '800 ' + Math.round(tfs * 1.1) + 'px sans-serif';
    ctx.fillText(total.toLocaleString() + '원', ox + tw - tpad, ty + footH / 2);
    // 표 외곽선.
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(ox + 0.5, 0.5, tw - 1, th - 1);
    ctx.textAlign = 'left';
    }

    const dlBlob = (b: Blob, name: string) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(b);
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    cv.toBlob(async (blob) => {
      if (!blob) {
        cdlg('캡쳐 실패(샘플 이미지는 보안제한 — 붙여넣은 사진으로 시도하세요).', [{ label: '확인', sec: true }]);
        return;
      }
      const what = mode === 'worksheet' ? '작업지시서' : mode === 'statement' ? '명세서' : '작업지시서+명세서';
      const fname = mode === 'worksheet' ? '지시서.png' : mode === 'statement' ? '명세서.png' : '지시서_명세서.png';
      // 참고사진은 지시서가 포함될 때만 — 클립보드는 1장뿐이라 합성·참고사진 2장 모두 파일로 저장.
      if (wantPhoto && refs.length) {
        dlBlob(blob, fname);
        let n = 0;
        for (const [i, u] of refs.entries()) {
          try {
            const rb = await (await fetch(u)).blob();
            dlBlob(rb, `참고사진${refs.length > 1 ? i + 1 : ''}.${rb.type.includes('png') ? 'png' : 'jpg'}`);
            n += 1;
          } catch {
            /* 참고사진 저장 실패는 합성 저장엔 영향 없음 */
          }
        }
        cdlg(`${n + 1}장(${what} · 참고사진 ${n}장)을 저장했어요. 카톡에 모두 첨부하세요.`, [{ label: '확인' }]);
        return;
      }
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        cdlg(`✅ ${what}가 복사됐어요! 📋 카톡에서 Ctrl+V 로 붙여넣어주세요.`, [{ label: '확인' }]);
      } catch {
        dlBlob(blob, fname);
        cdlg('클립보드 복사가 막혀 이미지로 저장했어요.', [{ label: '확인' }]);
      }
    }, 'image/png');
  };

  // ---- 글자수(OCR) — 마스크로 칠한 영역만 크롭해 vision 으로 글자/글자수 -------
  // 박스/연필로 칠한 keep-mask 영역만 원본 해상도로 잘라 base64 → /vision(read_text).
  // 읽은 글자를 활성/선택 말풍선의 품목 칸에 자동 입력하면 기존 계산기가 charCount 로 글자수(=수량)를 센다.

  /** 마스크 캔버스를 비운다(읽기 완료/지우기 버튼). */
  // 현재 마스크 상태를 되돌리기 스택에 저장(그리기/박스/지우기 직전 호출). 우리 캔버스라 taint 없음.
  const pushUndo = () => {
    const m = maskRef.current;
    if (!m || m.width === 0) return;
    try {
      undoRef.current.push(m.toDataURL('image/png'));
      if (undoRef.current.length > MAX_UNDO) undoRef.current.shift();
      setCanUndo(true);
    } catch {
      /* 무시 */
    }
  };
  pushUndoRef.current = pushUndo;

  // 직전 상태로 되돌린다(연필/지우개/박스/✕ 한 단계씩). 복원은 비동기(Image 디코드).
  const undoMask = () => {
    const m = maskRef.current;
    const mctx = m?.getContext('2d');
    if (!m || !mctx) return;
    const prev = undoRef.current.pop();
    setCanUndo(undoRef.current.length > 0);
    if (prev === undefined) {
      // 더 되돌릴 게 없으면 비운다.
      mctx.clearRect(0, 0, m.width, m.height);
      setMaskHasInk(false);
      return;
    }
    const img = new Image();
    img.onload = () => {
      mctx.clearRect(0, 0, m.width, m.height);
      mctx.drawImage(img, 0, 0, m.width, m.height);
      setMaskHasInk(maskHasAnyInk(m));
    };
    img.src = prev;
  };
  undoMaskRef.current = undoMask;

  // ✕ — 칠한 것 전부 지우기(되돌리기 가능하게 직전 상태 저장).
  const clearMask = () => {
    const m = maskRef.current;
    if (!m) return;
    pushUndo();
    m.getContext('2d')?.clearRect(0, 0, m.width, m.height);
    firstAnchorRef.current = null;
    setMaskHasInk(false);
    setConfirmAt(null);
  };

  // 읽기 완료 후 — 마스크와 되돌리기 스택을 함께 비운다(읽기 너머로는 undo 안 함).
  const resetMaskAndUndo = () => {
    const m = maskRef.current;
    if (m) m.getContext('2d')?.clearRect(0, 0, m.width, m.height);
    undoRef.current = [];
    firstAnchorRef.current = null;
    setCanUndo(false);
    setMaskHasInk(false);
    setConfirmAt(null);
  };

  // 수량AI 시작 — 그 행을 대상으로 영역 OCR 모드 진입(박스). 칠하고 ✓ 누르면 글자 갯수가 수량에 적힌다.
  const startQtyAi = (row: number) => {
    resetMaskAndUndo();
    setMode('ocr');
    setOcrTool('box');
    setQtyAiRow(row);
  };
  // 수량AI 종료 — 모드/툴바 정리하고 이동(hand) 모드로.
  const endQtyAi = () => {
    setQtyAiRow(null);
    setQtyTool(null);
    setMode('hand');
  };

  // 읽은 글자 → 명세서 행만 추가한다(지시서엔 점·말풍선 안 찍음 = dragged:false). 품목=읽은 글자,
  // 수량=글자수가 행에 prefill 되고, 나머지 칸은 오른쪽 명세서에서 채운다. ax/ay 는 나중에 표 번호를
  // 지시서로 끌어다 놓을 때의 폴백 위치로만 보관.
  const createPinFromOcr = (anchor: { x: number; y: number }, text: string) => {
    const ax = anchor.x;
    const ay = anchor.y;
    // 한글+영문 혼합이면 수량=1(단가는 나중에 코드·규격 넣으면 한·영 합계로 계산). 아니면 글자수=수량.
    const mixed = /[가-힣]/.test(text) && /[A-Za-z]/.test(text);
    const qty = mixed ? 1 : charCount(text, 'all');
    setPins((prev) => [
      ...prev,
      { ax, ay, lx: ax, ly: ay, dragged: false, vals: { 품목: ocrTruncItem(text), 수량: String(qty) }, fi: FIELDS.length },
    ]);
    setSelPin(null);
    setSelectedPin(null);
  };

  /**
   * 크롭된 출력 캔버스(소스 영역 그려진 상태)에 마스크 화이트아웃을 적용하고, 흑백+대비 전처리 후
   * Haiku 로 보낸다. maskAlpha(출력 크기) 가 32 미만인 픽셀은 흰색으로 덮어 잡음을 제거한다.
   */
  const preprocessAndSend = (cv: HTMLCanvasElement, maskAlpha: Uint8ClampedArray | null) => {
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const ow = cv.width;
    const oh = cv.height;
    let dataUrl: string;
    try {
      // (CORS taint 면 getImageData 가 SecurityError 를 던져 catch 로 → 동일 안내.)
      const idata = ctx.getImageData(0, 0, ow, oh);
      const d = idata.data;
      const n = ow * oh;
      // 마스크 밖(칠 안 한 곳)은 흰색으로 — 읽을 글자만 남긴다.
      if (maskAlpha) {
        for (let i = 0, p = 0; i < n; i++, p += 4) {
          if (maskAlpha[i] < 32) {
            d[p] = 255;
            d[p + 1] = 255;
            d[p + 2] = 255;
          }
        }
      }
      // 전처리 — 연한/저대비 글자도 Haiku 가 읽게: 흑백 변환 + 2~98% 퍼센타일 대비 스트레칭 + 가벼운 감마.
      const hist = new Uint32Array(256);
      const lum = new Uint8ClampedArray(n);
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        const L = (d[p] * 299 + d[p + 1] * 587 + d[p + 2] * 114) / 1000 | 0;
        lum[i] = L;
        hist[L]++;
      }
      const loCut = n * 0.02;
      const hiCut = n * 0.98;
      let acc = 0;
      let lo = 0;
      let hi = 255;
      for (let v = 0; v < 256; v++) {
        acc += hist[v];
        if (acc >= loCut) { lo = v; break; }
      }
      acc = 0;
      for (let v = 0; v < 256; v++) {
        acc += hist[v];
        if (acc >= hiCut) { hi = v; break; }
      }
      const span = hi - lo;
      const gamma = 1.15; // >1 → 중간톤을 어둡게: 얇고 연한 획을 검정 쪽으로.
      const lut = new Uint8ClampedArray(256);
      for (let v = 0; v < 256; v++) {
        let t = span > 4 ? (v - lo) / span : v / 255; // 거의 평탄하면 스트레칭 생략(흑백만).
        t = Math.min(1, Math.max(0, t));
        lut[v] = Math.round(Math.pow(t, gamma) * 255);
      }
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        const o = lut[lum[i]];
        d[p] = o;
        d[p + 1] = o;
        d[p + 2] = o;
      }
      ctx.putImageData(idata, 0, 0);
      dataUrl = cv.toDataURL('image/png'); // 무손실 — 고대비 가장자리를 JPEG 압축으로 뭉개지 않게.
    } catch {
      cdlg(
        '이 지시서 이미지는 보안 제한(CORS)으로 잘라낼 수 없어요.<br>붙여넣기(Ctrl+V)했거나 PDF로 불러온 지시서에서 사용하세요.',
        [{ label: '확인', sec: true }],
      );
      return;
    }
    setOcrBusy(true);
    setStatus('글자 읽는 중…');
    // 앵커는 비우기 전에 캡처(finally 가 firstAnchorRef 를 null 로 만든다).
    const anchor = firstAnchorRef.current ?? { x: 30, y: 30 };
    readText(token, dataUrl, 'image/png')
      .then((r) => {
        if (r.quota) setVisionQuota(r.quota); // 버튼 옆 '오늘 남은 횟수' 갱신
        const text = (r.text || '').trim();
        setStatus('');
        if (!text) {
          cdlg('이 영역에서 글자를 못 읽었어요. 읽을 부분을 더 크게/정확히 칠해보세요.', [{ label: '확인', sec: true }]);
          return;
        }
        // 수량AI — 모달 없이 읽은 글자 갯수를 그 행 수량에 바로 적고 종료.
        if (qtyAiRowRef.current != null) {
          setCell(qtyAiRowRef.current, '수량', String(charCount(text, 'all')));
          endQtyAi();
          return;
        }
        const esc = text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] || c);
        const newIdx = pinsRef.current.length; // 새로 만들어질 말풍선 번호(0-based).
        const circle =
          `<span style="display:inline-flex;width:22px;height:22px;border-radius:50%;` +
          `background:${pinColor(newIdx)};color:#fff;font-weight:800;font-size:12px;` +
          `align-items:center;justify-content:center;vertical-align:middle;margin-right:5px">${newIdx + 1}</span>`;
        // 한글+영문 혼합이면 수량 1·한·영 합계 단가로 계산됨을 미리 알린다.
        const mixed = /[가-힣]/.test(text) && /[A-Za-z]/.test(text);
        const koN = charCount(text, 'ko');
        const enN = charCount(text, 'en');
        const mixedNote = mixed
          ? `<div style="font-size:12px;color:#0a7d8c;background:#e8f6f7;border-radius:8px;padding:7px 9px;margin-top:8px">` +
            `한글·영문이 섞여 있어 <b>수량 1 · 한글 ${koN}자+영문 ${enN}자 합계 단가</b>로 계산됩니다.` +
            `</div>`
          : '';
        cdlg(
          `<div style="margin-bottom:7px;font-size:14px">${circle}<b>번 품목으로 추가할까요?</b></div>` +
            `<b style="font-size:15px">"${esc}"</b>` +
            mixedNote +
            `<div style="font-size:11.5px;color:#6b7785;margin-top:6px">추후에 수정 가능합니다.</div>`,
          [
            { label: '확인', fn: () => createPinFromOcr(anchor, text) },
            { label: '취소', sec: true },
          ],
        );
      })
      .catch((e) => {
        console.error(e);
        setStatus('');
        if (e instanceof DailyLimitError) {
          setVisionQuota((q) => (q ? { ...q, used: q.limit, remaining: 0 } : (e.quota ?? null)));
          cdlg(
            `일일 한도 ${e.quota?.limit ?? visionQuota?.limit ?? 100}회가 모두 소진되었습니다.<br>관리자(현우)에게 문의하세요.`,
            [{ label: '확인', sec: true }],
          );
          return;
        }
        cdlg('글자읽기에 실패했어요. 잠시 후 다시 시도해 주세요.', [{ label: '확인', sec: true }]);
      })
      .finally(() => {
        setOcrBusy(false);
        resetMaskAndUndo(); // 읽고 나면 마스크·되돌리기 스택을 비워 다음 영역을 새로.
      });
  };

  /** [읽기] / Enter — 마스크의 칠한 영역(bbox) 만 잘라 화이트아웃 후 OCR 호출. */
  const readMask = () => {
    // 일일 한도 소진 시 호출 전에 차단(서버도 막지만 헛호출 방지).
    if (visionQuota && visionQuota.remaining <= 0) {
      cdlg(
        `일일 한도 ${visionQuota.limit}회가 모두 소진되었습니다.<br>관리자(현우)에게 문의하세요.`,
        [{ label: '확인', sec: true }],
      );
      return;
    }
    const img = imgRef.current;
    const mask = maskRef.current;
    if (!img || !imgSrc || !mask) return;
    const mw = mask.width;
    const mh = mask.height;
    const mctx = mask.getContext('2d');
    if (!mctx || mw === 0 || mh === 0) return;
    // 칠한(알파>32) 픽셀의 bbox 계산.
    const md = mctx.getImageData(0, 0, mw, mh).data;
    let minX = mw;
    let minY = mh;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < mh; y++) {
      for (let x = 0; x < mw; x++) {
        if (md[(y * mw + x) * 4 + 3] > 32) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) {
      cdlg('읽을 영역을 먼저 칠하세요. (박스 또는 연필)', [{ label: '확인', sec: true }]);
      return;
    }
    const pad = 6 * MASK_SS; // 글자 가장자리가 잘리지 않게 약간 여유(백킹 px 기준 = 콘텐츠 6px).
    const bx = Math.max(0, minX - pad);
    const by = Math.max(0, minY - pad);
    const bw = Math.min(mw, maxX + 1 + pad) - bx;
    const bh = Math.min(mh, maxY + 1 + pad) - by;
    // 첫 영역 앵커가 없으면(방어) 전체 마스크 bbox 중앙을 앵커로(콘텐츠 좌표).
    if (!firstAnchorRef.current) {
      firstAnchorRef.current = { x: (bx + bw / 2) / MASK_SS, y: (by + bh / 2) / MASK_SS };
    }
    // bx..bh 는 마스크 백킹 px(=콘텐츠 px × MASK_SS). 소스 매핑은 콘텐츠로 환산(÷MASK_SS) 후 ×sx.
    const sx = img.naturalWidth / (img.clientWidth || 1);
    const sy = img.naturalHeight / (img.clientHeight || 1);
    const srcX = (bx / MASK_SS) * sx;
    const srcY = (by / MASK_SS) * sy;
    const srcW = (bw / MASK_SS) * sx;
    const srcH = (bh / MASK_SS) * sy;
    // 출력 크기: Claude 이미지는 ~1.15MP(긴 변 ~1568px)로 다운스케일 → 그 위는 토큰 낭비.
    // 작은 영역은 ~900px 까지만 키워 얇은 획에 픽셀을 더 준다(상한 1568, 과확대 뭉개짐 방지).
    const longNative = Math.max(srcW, srcH);
    const targetLong = Math.min(1568, Math.max(longNative, 900));
    const k = targetLong / longNative;
    const ow = Math.max(1, Math.round(srcW * k));
    const oh = Math.max(1, Math.round(srcH * k));
    // 1) 소스 고해상에서 bbox 크롭.
    const cv = document.createElement('canvas');
    cv.width = ow;
    cv.height = oh;
    const cctx = cv.getContext('2d');
    if (!cctx) return;
    cctx.imageSmoothingEnabled = true;
    cctx.imageSmoothingQuality = 'high';
    cctx.fillStyle = '#fff';
    cctx.fillRect(0, 0, ow, oh);
    cctx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, ow, oh);
    // 2) 마스크 bbox 를 출력 크기로 스케일해 알파 추출(우리가 그린 캔버스라 taint 없음).
    const mt = document.createElement('canvas');
    mt.width = ow;
    mt.height = oh;
    const mtctx = mt.getContext('2d');
    if (!mtctx) return;
    mtctx.drawImage(mask, bx, by, bw, bh, 0, 0, ow, oh);
    const ma = mtctx.getImageData(0, 0, ow, oh).data;
    const maskAlpha = new Uint8ClampedArray(ow * oh);
    for (let i = 0; i < ow * oh; i++) maskAlpha[i] = ma[i * 4 + 3];
    // 3) 화이트아웃 + 전처리 + 전송.
    preprocessAndSend(cv, maskAlpha);
  };
  performOcrRef.current = readMask;

  // ---- 렌더 ------------------------------------------------------------
  // 글자수·말풍선 모드에선 다음에 만들어질 행(빈 칸)이 보이도록 한 줄 더 + 그 행을 하이라이트.
  // 단, 어떤 행을 편집 중(active≠null)이면 그 행을 다 채우는 중이므로 다음 행은 칠하지 않는다.
  // → 현재 행 입력을 마쳐 active 가 풀리고 모드(2·3)가 유지될 때 비로소 다음 행이 칠해진다.
  const ocrTarget = pins.length; // 읽으면/그리면 새로 만들어질 말풍선·행 번호(0-based).
  // 다음 항목 행 하이라이트(글자수=3 · 말풍선=2 공통). 핀 편집 중(active)이나 우측 표를 수기
  // 편집 중(gridEditing)이면 끈다 — 표에서 n번 행 작성 중에 n+1 행이 미리 칠해지던 문제 방지.
  const showTgtRow = mode === 'ocr' && active === null && !gridEditing;
  // 기본 10줄. 마지막 줄에 입력을 시작하면(=pins.length 가 늘면) 항상 한 줄 더 보여줘 계속 이어 쓰게 한다.
  const rows = Math.max(ROWS, pins.length + 1);
  // 박스·연필·커서·grid 행 하이라이트 색 = 다음 말풍선 색. "지금 칠하는 게 N번으로 들어가겠구나".
  const ocrColor = pinColor(ocrTarget);
  ocrColorRef.current = ocrColor;
  // 글자수 모드 커서: 연필·지우개는 브러시 지름만 한 원, 박스는 십자.
  const ocrCursor =
    mode === 'ocr'
      ? ocrTool === 'pencil' || ocrTool === 'eraser'
        ? brushCursor(BRUSH_SCREEN_PX[brush], ocrTool, ocrColor)
        : 'crosshair'
      : undefined;


  // 합친 명세서 — 행마다 어느 지시서 구간인지(비고 주문번호 기준). 비고에 합친 주문번호 1개만 적힌 행부터
  // 다른 주문번호 행 전까지가 그 지시서 몫. 첫 줄에 번호가 다 같이 적힌 명세서(홈페이지 입력)는 구간을 몰라 표시 안 함.
  const ownCore = orderNoCore(order?.orderNumber);
  const linkOwner: (string | null)[] | null = (() => {
    if (linkedOrders.length < 2) return null;
    const linked = linkedOrders.map((l) => orderNoCore(l.orderNumber));
    const out = bandOwners(pins.map((p) => String(p?.vals?.['비고'] ?? '')), linked);
    return out.some(Boolean) ? out : null;
  })();

  const gridWrapRef = useRef<HTMLDivElement>(null);
  const viewCols = useFitCols(viewOnly, lay.slim, gridWrapRef, viewOnly ? pins.map((p) => viewCells(p.vals)) : []);
  const turnBtn = lay.canTurn && (
    <button type="button" className="aq-turnbtn" onClick={lay.toggle}>{lay.turned ? '세로로 보기' : '가로로 보기'}</button>
  );

  return (
    <div className={'aq-root' + lay.cls} style={lay.rootStyle}>
      <div className="aq-bar">
        <b>{viewOnly ? '명세서 보기' : '자동견적'}</b>
        <span className="aq-hint">{status}</span>
        <span className="aq-sp" />
        {!tabletBar && turnBtn}
        {imgSrc && !lay.touch && <span className="aq-hint" style={{ marginRight: 4 }}>휠로 확대 · {Math.round(zoom * 100)}%</span>}
        {zoom !== 1 && (
          <button
            className="aq-x"
            title="원래 크기"
            onClick={() => {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            }}
          >
            ⤢
          </button>
        )}
        {!viewOnly && <button
          className="aq-x"
          title="초기화"
          onClick={() => {
            setPins([]);
            setActive(null);
            setSelPin(null);
          }}
        >
          ↺
        </button>}
        {onClose && !tabletBar && (
          <button className="aq-x aq-close" title="닫기" onClick={requestClose}>
            ✕
          </button>
        )}
      </div>

      <div className="aq-wrap">
        <div
          className={`aq-stagewrap${mode === 'hand' ? ' aq-hand' : ''}${mode === 'ocr' ? ' aq-ocr' : ''}`}
          ref={stagewrapRef}
          onMouseDown={startStageDrag}
          style={ledPlacing ? { background: '#fff' } : undefined}
        >
          {/* 사진이 더 있으면 좌·우 화살표로 [작업지시서 → 사장님 견적 → 참고사진1 → 2 …] 넘김(캐러셀). */}
          {imgSrc && slides.length > 0 && (
            <>
              <button
                type="button"
                className="aq-navarrow left"
                title="이전 사진"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => { setQuoteTipOff(true); setView((v) => (v + slides.length) % (slides.length + 1)); }}
              >
                ‹
              </button>
              <button
                type="button"
                className="aq-navarrow right"
                title="다음 사진"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => { setQuoteTipOff(true); setView((v) => (v + 1) % (slides.length + 1)); }}
              >
                ›
              </button>
              {quote.images.length > 0 && view === 0 && !quoteTipOff && !lay.touch && (
                <button
                  type="button"
                  className="aq-quotetip"
                  title="누르면 닫혀요"
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={() => setQuoteTipOff(true)}
                >
                  <b>{quoteWriter(quote.by)}의 견적서</b>가 들어있어요.<br />참고해보세요.
                </button>
              )}
              <div className="aq-navlabel" onMouseDown={(e) => e.stopPropagation()}>
                {showQuote
                  ? `${quoteWriter(quote.by)} 견적${quote.images.length > 1 ? ` ${view}` : ''} (${view + 1}/${slides.length + 1})`
                  : showRef
                    ? `참고사진 ${refNo} (${view + 1}/${slides.length + 1})`
                    : `작업지시서 (1/${slides.length + 1})`}
              </div>
              {showRef && !showQuote && !viewOnly && (
                <button
                  type="button"
                  className="aq-refdel"
                  title="이 참고사진 빼기"
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={() => {
                    const idx = refNo - 1;
                    cdlg(
                      `<b>참고사진 ${refNo}번을 뺄까요?</b><div style="font-size:12px;color:#6b7785;margin-top:6px">임시저장/이지폼 입력을 해야 서버에서도 지워져요.</div>`,
                      [
                        {
                          label: '빼기',
                          fn: () => {
                            const next = refsRef.current.filter((_, i) => i !== idx);
                            setRefList(next);
                            setView(next.length ? quoteCountRef.current + Math.min(idx + 1, next.length) : 0);
                          },
                        },
                        { label: '취소', sec: true },
                      ],
                    );
                  }}
                >
                  × 이 사진 빼기
                </button>
              )}
            </>
          )}
          {onWorksheet && order && !showRef && (
            <button type="button" className="aq-bigws" onClick={() => onWorksheet(order.orderNumber)}>
              지시서 크게 보기
            </button>
          )}
          {imgSrc && !showRef && !lay.touch && (
            <div className="aq-tools">
              <button
                type="button"
                className={'aq-toolbtn' + (mode === 'hand' ? ' on' : '')}
                title="지시서 이동 — 드래그로 사진 이동(확대 시) (단축키 1)"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => setMode('hand')}
              >
                <svg viewBox="0 0 512 512" width="15" height="15" fill="currentColor" aria-hidden="true">
                  <path d="M352.2 425.8l-79.2 79.2c-9.4 9.4-24.6 9.4-33.9 0l-79.2-79.2c-15.1-15.1-4.4-41 17-41h51.2V284H127.2v51.2c0 21.4-25.9 32.1-41 17L7 272.9c-9.4-9.4-9.4-24.6 0-33.9L86.2 159.8c15.1-15.1 41-4.4 41 17V228H228V127.2h-51.2c-21.4 0-32.1-25.9-17-41L239 7c9.4-9.4 24.6-9.4 33.9 0l79.2 79.2c15.1 15.1 4.4 41-17 41h-51.2V228h100.8v-51.2c0-21.4 25.9-32.1 41-17l79.2 79.2c9.4 9.4 9.4 24.6 0 33.9l-79.2 79.2c-15.1 15.1-41 4.4-41-17V284H284v100.8h51.2c21.4 0 32.1 25.9 17 41z" />
                </svg>
              </button>
              {order?.worksheetObjectsUrl && (
                <button
                  type="button"
                  className={'aq-toolbtn aq-dimbtn' + (mode === 'dim' ? ' on' : '')}
                  title="치수 — 오브젝트에 올리면 가로세로(mm), 클릭=고정, 드래그=구간 합산 측정 (단축키 2)"
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={() => setMode((m) => (m === 'dim' ? 'hand' : 'dim'))}
                >
                  📐 치수
                </button>
              )}
              {!viewOnly && <button
                type="button"
                className={'aq-toolbtn aq-ocrbtn' + (mode === 'ocr' ? ' on' : '')}
                title="글자AI — 박스/연필로 읽을 글자만 칠한 뒤 AI가 읽어 글자수를 세요 (단축키 3). 글자AI 모드에서 또 누르면 박스→연필→지우개 순환"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() =>
                  modeRef.current === 'ocr'
                    ? setOcrTool((t) => (t === 'box' ? 'pencil' : t === 'pencil' ? 'eraser' : 'box'))
                    : setMode('ocr')
                }
              >
                글자AI
              </button>}
              {!viewOnly && visionQuota && (
                <span
                  className="aq-ocrquota"
                  title="글자AI 일일 한도(전체 공용). 자정(KST) 리셋."
                  style={{
                    fontSize: 11.5,
                    fontWeight: 700,
                    whiteSpace: 'nowrap',
                    color: visionQuota.remaining <= 0 ? '#dc2626' : visionQuota.remaining <= 10 ? '#d97706' : '#6b7785',
                  }}
                >
                  오늘 남은 횟수: {visionQuota.remaining}/{visionQuota.limit}
                </span>
              )}
            </div>
          )}
          {imgSrc && !showRef && mode === 'ocr' && (
            <div className="aq-ocrtools" onMouseDown={(e) => e.stopPropagation()}>
              <button
                type="button"
                className={'aq-octbtn' + (ocrTool === 'box' ? ' on' : '')}
                title="박스 — 사각 영역을 읽을 영역으로 채움"
                onClick={() => setOcrTool('box')}
              >
                ▭ 박스
              </button>
              <button
                type="button"
                className={'aq-octbtn' + (ocrTool === 'pencil' ? ' on' : '')}
                title="연필 — 읽을 글자를 칠해서 추가"
                onClick={() => setOcrTool('pencil')}
              >
                ✏️ 연필
              </button>
              <button
                type="button"
                className={'aq-octbtn' + (ocrTool === 'eraser' ? ' on' : '')}
                title="지우개 — 칠한 영역에서 빼기"
                onClick={() => setOcrTool('eraser')}
              >
                🧽 지우개
              </button>
              {(ocrTool === 'pencil' || ocrTool === 'eraser') && (
                <span className="aq-octsize">
                  {(['s', 'm', 'l'] as const).map((s) => (
                    <button
                      key={s}
                      type="button"
                      className={'aq-octszbtn' + (brush === s ? ' on' : '')}
                      title={`${s === 's' ? '작은' : s === 'm' ? '중간' : '큰'} 원`}
                      onClick={() => setBrush(s)}
                    >
                      <span className="aq-octdot" style={{ width: BRUSH_DOT_PX[s], height: BRUSH_DOT_PX[s] }} />
                    </button>
                  ))}
                </span>
              )}
              <span className="aq-octsp" />
              <button
                type="button"
                className="aq-octbtn"
                disabled={!canUndo || ocrBusy}
                title="되돌리기 — 방금 그린 박스/연필/지우개 취소 (Ctrl+Z)"
                onClick={() => undoMaskRef.current()}
              >
                ↶ 되돌리기
              </button>
            </div>
          )}
          {imgSrc && !showRef && mode === 'ocr' && !ocrBusy && (
            <div className="aq-ocrhint">
              {qtyAiRow != null
                ? `${qtyAiRow + 1}번 수량 — 박스/연필로 셀 부분을 칠한 뒤 ✓ 누르면 글자 갯수가 수량에 적혀요`
                : `${ocrTarget + 1}번 항목 — 박스/연필로 칠한 뒤 ✓ 누르면 그 자리에 말풍선이 생겨요`}
            </div>
          )}
          {ocrBusy && !showRef && <div className="aq-ocrbusy">글자 읽는 중…</div>}
          {!imgSrc ? (
            loadingImg ? (
              <div className="aq-empty">
                ⏳
                <br />
                지시서 로딩중입니다
              </div>
            ) : viewOnly ? (
              <div className="aq-empty">지시서 사진이 없어요</div>
            ) : (
              <div className="aq-empty">
                📋
                <br />
                작업지시서 이미지를 붙여넣으세요
                <br />
                <span style={{ fontSize: 12 }}>Ctrl + V</span>
              </div>
            )
          ) : (
            <div
              className="aq-stage"
              ref={stageRef}
              style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, transformOrigin: '0 0' }}
              onDragOver={(e) => {
                if (!showRef) e.preventDefault(); // 번호 동그라미 드롭 허용(지시서 보기 중에만).
              }}
              onDrop={onBadgeDrop}
            >
              {/* crossOrigin 미설정 — R2 공개 URL 이 CORS 헤더를 안 줘서 anonymous 면 이미지가 깨진다.
                  로드 우선. 공유 캔버스가 taint 로 막히면 PNG 다운로드로 폴백한다. */}
              <img
                ref={imgRef}
                src={imgSrc}
                alt="작업지시서"
                onLoad={(e) => {
                  if (viewOnly) setSheetRatio(e.currentTarget.naturalWidth / (e.currentTarget.naturalHeight || 1));
                  setStageW(imgRef.current?.clientWidth || 0);
                  setStageH(imgRef.current?.clientHeight || 0);
                }}
                draggable={false}
                style={{ ...(ocrCursor ? { cursor: ocrCursor } : {}), ...(viewOnly ? { width: fitW } : {}), visibility: showRef || ledPlacing ? 'hidden' : 'visible' }}
              />
              {/* 참고사진 보기 — 지시서 박스 안에 겹쳐 표시(보기 전용, 말풍선 없음). */}
              {showRef && refSrc && <img className="aq-refimg" src={refSrc} alt={showQuote ? `${quoteWriter(quote.by)} 견적` : '참고사진'} draggable={false} />}
              {/* 지시서 오버레이(마스크·리더선·핀·말풍선)는 참고사진 볼 땐 숨긴다. */}
              {!showRef && (
                <>
              {/* 글자수 마스크 — 읽을 영역 색칠(알파=keep-mask). 콘텐츠 해상도, stage 스케일을 함께 탄다. */}
              {!viewOnly && <canvas ref={maskRef} className="aq-ocrmask" style={{ width: stageW, height: stageH }} />}
              {/* SVG stroke 은 sub-pixel 허용(CSS border 의 1px 클램프 없음)이라 strokeWidth=폭/zoom 으로
                  확대해도 화면상 일정한 얇은 선이 된다. (vector-effect 는 조상 CSS transform 엔 안 먹어서 미사용.) */}
              <svg className="aq-lines">
                {pins.map((p, i) =>
                  p.dragged ? (
                    <line key={i} x1={p.ax} y1={p.ay} x2={p.lx} y2={p.ly} stroke={pinColor(i)} strokeWidth={2 / zoom} />
                  ) : null,
                )}
                {ghost && (
                  <line
                    x1={ghost.ax}
                    y1={ghost.ay}
                    x2={ghost.x}
                    y2={ghost.y}
                    stroke="#0a9396"
                    strokeWidth={2 / zoom}
                    strokeDasharray={`${5 / zoom} ${4 / zoom}`}
                  />
                )}
                {/* 글자수 선택 박스 — 정지 점선. 폭·점선 간격을 /zoom 해서 확대해도 얇고 일정. */}
                {ocrSel && (
                  <rect
                    x={ocrSel.x}
                    y={ocrSel.y}
                    width={ocrSel.w}
                    height={ocrSel.h}
                    fill={hexToRgba(ocrColor, 0.14)}
                    stroke={ocrColor}
                    strokeWidth={1.5 / zoom}
                    strokeDasharray={`${5 / zoom} ${4 / zoom}`}
                  />
                )}
              </svg>

              {/* 읽기(✓)/전체지우기(✕) — 마지막으로 그린(마우스 뗀) 지점 우측상단에 뜬다. 위 공간 없으면 우측하단으로. */}
              {mode === 'ocr' && maskHasInk && confirmAt && (
                <div
                  className="aq-ocrconfirm"
                  style={{
                    left: confirmAt.x,
                    top: confirmAt.y,
                    transform:
                      confirmAt.y - 46 / zoom > 0
                        ? `translate(${8 / zoom}px, calc(-100% - ${6 / zoom}px)) scale(${1 / zoom})`
                        : `translate(${8 / zoom}px, ${6 / zoom}px) scale(${1 / zoom})`,
                    transformOrigin: confirmAt.y - 46 / zoom > 0 ? 'left bottom' : 'left top',
                  }}
                  onMouseDown={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    className="aq-ocrok"
                    disabled={!maskHasInk || ocrBusy}
                    title="칠한 영역의 글자를 한꺼번에 읽기 (Enter)"
                    onClick={() => performOcrRef.current()}
                  >
                    ✓
                  </button>
                  <button
                    type="button"
                    className="aq-ocrclear"
                    disabled={!maskHasInk || ocrBusy}
                    title="칠한 영역 모두 지우기"
                    onClick={clearMask}
                  >
                    ✕
                  </button>
                </div>
              )}

              {/* 핀 점 — 지시서에 배치된(dragged) 핀만. 아직 안 옮긴 명세서 행은 점도 말풍선도 안 보인다. */}
              {pins.map((p, i) =>
                p.dragged ? (
                  <div
                    key={'dot' + i}
                    className="aq-dot"
                    style={{
                      left: p.ax - 10.5 / zoom,
                      top: p.ay - 10.5 / zoom,
                      background: pinColor(i),
                      transform: `scale(${1 / zoom})`,
                      transformOrigin: '0 0',
                    }}
                    title={viewOnly ? undefined : `드래그=이동 · 클릭=지시서에서 빼기 (${i + 1}번 행은 명세서에 남음)`}
                    onMouseDown={(e) => startPinDrag(e, i)}
                  >
                    {i + 1}
                  </div>
                ) : null,
              )}

              {/* 삭제 버튼 */}
              {selPin != null && selPin !== active && pins[selPin] && (
                <button
                  className="aq-pindel"
                  style={{
                    left: pins[selPin].ax + 14 / zoom,
                    top: pins[selPin].ay - 16 / zoom,
                    transform: `scale(${1 / zoom})`,
                    transformOrigin: '0 0',
                  }}
                  onMouseDown={(e) => e.stopPropagation()}
                  title="지시서에서 점·말풍선만 지웁니다 (명세서 행은 그대로)"
                  onClick={(e) => {
                    e.stopPropagation();
                    unplacePin(selPin);
                  }}
                >
                  🗑 삭제
                </button>
              )}

              {/* 말풍선 + 입력 */}
              {pins.map((p, i) => {
                // 지시서에 배치된(dragged) 핀만 말풍선 표시. 명세서 번호를 끌어다 놓으면 dragged=true 가 된다.
                if (!p.dragged) return null;
                // 입력 중에는 현재 필드명만 안내. 끝나면 2줄: (위) 품목 규격, (아래) 단가원 ×수량개 = 합계원.
                const top = [p.vals['품목'] ? `"${p.vals['품목']}"` : '', p.vals['규격']].filter(Boolean).join(' ');
                const dp = num(p.vals['단가']);
                const qty = num(p.vals['수량']) || 1;
                const priceLine =
                  dp != null ? `${dp.toLocaleString()}원 ×${qty}개 = ${(dp * qty).toLocaleString()}원` : '';
                const hasContent = !!(top || priceLine);
                // 말풍선은 확대해도 원래 크기 유지(scale 1/zoom). 드롭 지점에 코너를 붙이고,
                // 사진 경계를 넘치면 그 코너 기준으로 뒤집어(우→좌, 아래→위) 화면 안에 들어오게 한다.
                // 박스가 차지하는 화면폭(~360px)을 zoom 으로 나눈 만큼이 콘텐츠 폭 — 그것으로 경계 판정.
                // 리더선이 말풍선 정중앙에 닿도록 박스를 드롭 지점 중앙에. 확대해도 크기 유지(scale 1/zoom).
                const lblStyle: React.CSSProperties = {
                  left: p.lx,
                  top: p.ly,
                  transform: `translate(-50%, -50%) scale(${1 / zoom})`,
                  transformOrigin: '50% 50%',
                };
                return (
                  <div
                    key={'lbl' + i}
                    className={'aq-lbl' + (i === selectedPin ? ' sel' : '')}
                    style={lblStyle}
                  >
                    {/* 말풍선 — 읽기 전용. 내용 수정은 오른쪽 명세서 칸에서(입력칸이 두 곳이면 헷갈려서).
                        2줄: (위) 품목 규격, (아래) 단가원 ×수량개 = 합계원. 드래그=이동. */}
                    <div
                      className={'aq-pintag' + (hasContent ? '' : ' empty')}
                      style={{ background: pinColor(i) }}
                      title={viewOnly ? undefined : '드래그=이동 · 내용 수정은 오른쪽 명세서 칸에서'}
                      onMouseDown={(e) => startBubbleDrag(e, i)}
                    >
                      {hasContent ? (
                        <>
                          {top && <div className="aq-pin-l1">{top}</div>}
                          {priceLine && <div className="aq-pin-l2">{priceLine}</div>}
                        </>
                      ) : (
                        '명세서 칸에 입력'
                      )}
                    </div>
                  </div>
                );
              })}

              {/* 드래그하는 동안 반투명 미리보기 말풍선 — 떼면 여기에 실제 입력칸이 생긴다. */}
              {ghost &&
                (() => {
                  const gstyle: React.CSSProperties = {
                    left: ghost.x,
                    top: ghost.y,
                    transform: `translate(-50%, -50%) scale(${1 / zoom})`,
                    transformOrigin: '50% 50%',
                  };
                  return (
                    <div className="aq-lbl ghost" style={gstyle}
                    >
                      <div className="aq-pintag">여기에 입력</div>
                      <div className="aq-pinrow">
                        <input placeholder="품목코드 입력 후 Enter" readOnly disabled />
                        <button className="aq-pinx" disabled>
                          ✕
                        </button>
                      </div>
                    </div>
                  );
                })()}
                {/* 치수 오버레이 — 치수 모드(active)에서만. 맨 위(마지막 자식)라 핀/배지 위에서 클릭·드래그 캡처. */}
                <DimensionOverlay geom={dimGeom} stageW={stageW} stageH={stageH} zoom={zoom} active={dimMode} contentBox={dimContentBox} />
                {/* LED 계산 오버레이 — LED 모드에서만. 실제 외곽선 선택 + 종류별 채움 개수. */}
                <LedOverlay
                  geom={dimGeom}
                  stageW={stageW}
                  stageH={stageH}
                  zoom={zoom}
                  active={ledMode}
                  contentBox={dimContentBox}
                  onPlacing={setLedPlacing}
                  statementRowCount={pins.length}
                  rowColor={pinColor}
                  token={token}
                  orderNumber={order?.orderNumber ?? null}
                  onApplyLed={(items) =>
                    setPins((prev) => {
                      const base = prev.length;
                      const added = items.map((it, k) => ({ ax: 30, ay: 30 + (base + k) * 30, lx: 30, ly: 30 + (base + k) * 30, dragged: false, vals: { 품목: it.name, 수량: String(it.qty) }, fi: FIELDS.length }));
                      return [...prev, ...added];
                    })
                  }
                />
                </>
              )}
            </div>
          )}
        </div>

        {/* 우측 이지폼 grid */}
        <div className="aq-side" style={lay.sideStyle}>
          {linkedOrders.length > 1 && (() => {
            // 1번·2번 = 명세서에 먼저 작성된 순서 = 명세서 위에서부터 그 지시서 구간이 처음 나오는 줄 순서
            // (사용자 결정 2026-11-20 — 합친 명세서는 먼저 쓴 지시서가 위, 더한 지시서가 아래라 위치 = 작성 순서).
            // 구간을 모르는 지시서(비고에 번호가 없는 등)는 뒤로, 그들끼리는 등록 순(주문 id).
            const firstRow = (l: { orderNumber: string }) => {
              const k = linkOwner ? linkOwner.indexOf(orderNoCore(l.orderNumber)) : -1;
              return k < 0 ? Number.MAX_SAFE_INTEGER : k;
            };
            const seq = [...linkedOrders].sort((x, y) => firstRow(x) - firstRow(y) || x.id - y.id);
            return (
              <div className="aq-linked">
                <div className="aq-linked-title">
                  🔗 합친 명세서 · 지시서 <b>{seq.length}개</b>가 이 명세서 하나에 같이 들어 있어요.
                </div>
                <div className="aq-linked-sub">
                  초록색이 지금 보고 있는 지시서예요. 다른 지시서는 눌러서 볼 수 있어요.
                </div>
                {onOpenOrder && (
                  <div className="aq-linked-btns">
                    {seq.map((l, i) =>
                      l.id === order?.id ? (
                        <span key={l.id} className="aq-linked-go is-current" title={`주문 ${orderNoCore(l.orderNumber)}`}>
                          ✔ 지금 보는 지시서 ({i + 1}번)
                        </span>
                      ) : (
                        <button
                          type="button"
                          key={l.id}
                          className="aq-linked-go"
                          onClick={() => onOpenOrder(l.id)}
                          title={`주문 ${orderNoCore(l.orderNumber)} — 그 지시서의 명세서작성으로 옮겨가요`}
                        >
                          {i + 1}번 지시서 보러 가기 →
                        </button>
                      ),
                    )}
                  </div>
                )}
              </div>
            );
          })()}
          <div className="aq-h">
            <b>{viewOnly ? (estReady || viewErr ? '명세서' : '명세서 불러오는 중…') : '견적 (이지폼)'}</b>
            {/* 버튼들은 오른쪽 정렬 — 스페이서로 밀고, 버튼끼리 간격은 .aq-h 의 gap(8px)으로 일정하게. */}
            <div className="aq-sp" />
            {/* LED계산 — 도장비찾아보기 왼쪽. 지시서 벡터(실제 외곽선)로 모양 안 LED 개수 계산. */}
            {SHOW_LED_DOJANG && !viewOnly && (
            <button
              type="button"
              className={'aq-lookupbtn aq-led-find' + (ledMode ? ' on' : '')}
              style={ledMode ? { background: '#2563eb', color: '#fff', borderColor: '#2563eb' } : undefined}
              onClick={() => {
                if (!order?.worksheetObjectsUrl) {
                  cdlg(
                    '이 주문엔 지시서 벡터 데이터가 없어요.<br>해당 주문을 한 번 <b>재인쇄(웹반영)</b> 하면 워처가 모양 데이터를 올려 LED 계산을 쓸 수 있어요.',
                    [{ label: '닫기', sec: true }],
                  );
                  return;
                }
                setMode((m) => (m === 'led' ? 'hand' : 'led'));
              }}
              title="LED계산 — 켜고 지시서 테두리를 클릭(하나씩)/드래그(바깥 테두리)로 선택 → 확인 → LED 종류 고르면 개수 계산"
            >
              💡 LED계산
            </button>
            )}
            {/* 도장비찾아보기 — 단가찾아보기 왼쪽. 행을 하나 골라 '도장 포함 명세서'만 추려 과거 단가를 본다. */}
            {SHOW_LED_DOJANG && !viewOnly && (
            <button
              type="button"
              className="aq-lookupbtn aq-dojang-find"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setDojangPick((d) => (d ? null : { left: r.left, top: r.bottom + 4 }));
              }}
              title="행 하나 선택 → 그 품목과 비슷하면서 '도장'이 포함된 과거 명세서만 찾아 도장비 참고"
            >
              🎨 도장비찾아보기
            </button>
            )}
            {/* 단가찾아보기(둘러보기) — 계산기 버튼 왼쪽. 과거 명세서를 열어 도장 행 강조 + 다중선택 가져오기. */}
            {!viewOnly && (
            <>
            <span className="aq-efmenu-hint">과거 단가를 찾아볼게요.</span>
            <button
              type="button"
              className="aq-lookupbtn"
              onClick={openLookupBrowse}
              title="키워드로 홈페이지·이지폼 명세서를 찾아 📌 스크랩"
            >
              🔎 단가찾아보기
            </button>
            {/* 미니 단가계산기 토글 — 헤더 맨 오른쪽(공급가액 열 위). 누르면 드래그 가능한 계산기 창이 켜졌다 꺼졌다. */}
            <button
              type="button"
              className={'aq-calcbtn' + (calcOpen ? ' on' : '')}
              onClick={() => setCalcOpen((v) => !v)}
              title="단가계산기 창 열기/닫기"
            >
              🧮 계산기
            </button>
            </>
            )}
            {/* 📌 지금 이 지시서&명세서를 스크랩(왼쪽 서랍)에 담기/빼기 — 글자 없이 핀만(사용자 요청 2026-11-20).
                카드에 보일 줄 = 지금 표의 위에서부터 내용 있는 3줄. */}
            {order && (
              <ScrapPin
                className="aq-scrappin"
                item={homeScrap(
                  order,
                  pins
                    .map((p) => (p?.vals || {}) as Record<string, string>)
                    .filter((v) => String(v['품목'] || v['품목코드'] || '').trim())
                    .slice(0, 3),
                )}
              />
            )}
          </div>
          {quote.images.length > 0 && (
            <div className="aq-quotebar">
              <b>{quoteAttachedText(quote.by)}</b>
              <button type="button" onClick={() => { setQuoteTipOff(true); setView(showQuote ? 0 : 1); }}>{showQuote ? '지시서 보기' : '견적 보기'}</button>
            </div>
          )}
          {/* 이지폼 → 홈페이지 버튼줄 — 헤더 한 줄에 다 넣으면 잘려서 계산기 아래 줄로(오른쪽 정렬). */}
          {!viewOnly && (
          <div className="aq-h2">
            {/* 이지폼 거래처 칸 + [이지폼에서 열기] — 이지폼 저장이 자동반영되므로 [이지폼 불러오기]를 대신함(2026-11-23).
                거래처명 = 이지폼에 등록된 이름(홈페이지 거래처명 아님). 못 찾으면 열기 실패 창에서 '찾아 가져오기'. */}
            {/* 순서(사용자 2026-11-23): 회색 안내 ← 맨 왼쪽 · 거래처 칸 · [열기] 맨 오른쪽 */}
            <span className="aq-efmenu-hint aq-efopen-hint">이지폼에 작성된 이 명세서를 열어요.</span>
            {/* 이지폼 거래처 칩 — 라벨 없이 [열기] 바로 옆(사용자 2026-11-23). 모르면 숨김(열어보면 생김). */}
            {efWhere.client && (
              <span
                className="aq-efclient"
                title={`이지폼${efWhere.biz ? ` [${efWhere.biz === 'corp' ? '주식회사' : '개인'}]` : ''}에 이 거래처로 작성돼 있어요`}
              >
                {efWhere.biz && (
                  <span className={`aq-efclient-biz ${efWhere.biz}`}>{efWhere.biz === 'corp' ? '(주)' : '개인'}</span>
                )}
                <b>{efWhere.client}</b>
              </span>
            )}
            <button
              type="button"
              className="aq-calcbtn"
              onClick={() => void openInEasyform()}
              disabled={efBusy || !order}
              title="이지폼에 작성된 이 명세서를 찾아서 이지폼 화면에 띄워요"
            >
              📂 이지폼에서 열기
            </button>
            {finder && (
              <Suspense fallback={<div className="aq-modal-loading">불러오는 중…</div>}>
                <PriceFinder
                  token={token}
                  order={order}
                  initial={finder.initial}
                  autoRun={finder.auto}
                  onClose={() => setFinder(null)}
                />
              </Suspense>
            )}
            {efBulkOpen && order && (
              <Suspense fallback={<div className="aq-modal-loading">불러오는 중…</div>}>
                <EasyformBulkImport
                  orders={[order]}
                  single
                  token={token}
                  onClose={() => setEfBulkOpen(false)}
                  onSaved={() => {
                    onEasyformUploaded?.();
                    setReloadKey((k) => k + 1);
                  }}
                />
              </Suspense>
            )}
          </div>
          )}
          {/* 도장비 합치기/펼치기 바 — 도장비 행이 2건+ 이거나 이미 합쳐져 있을 때만. */}
          {!viewOnly && (dojangAtoms.length >= 2 || dojangSummary) && (
            <div className="aq-dojangbar">
              {dojangAtoms.length >= 2 && (
                <button
                  type="button"
                  className="aq-dojang-merge"
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    const atomIdx = pins.map((p, i) => i).filter((i) => pins[i].vals['품목코드'] === '도장비' && !pins[i]._dojangParts);
                    setDojangMerge({ left: r.left, top: r.bottom + 4, sel: atomIdx }); // 기본 전체선택
                  }}
                >
                  🔗 도장비 합치기 ({(dojangSummary?._dojangParts?.length || 0) + dojangAtoms.length}건)
                </button>
              )}
              {dojangSummary && (
                <button type="button" className="aq-dojang-expand" onClick={expandDojang}>
                  ↕ 도장비 펼치기 ({dojangSummary._dojangParts?.length || 0}건)
                </button>
              )}
              {dojangSummary && (
                <span className="aq-dojang-note">합쳐진 상태 — 이지폼엔 합산 도장비 한 줄만 입력됩니다</span>
              )}
            </div>
          )}
          <div className="aq-gridwrap" ref={gridWrapRef}>
            <table
              className="aq-tbl"
              onFocus={() => setGridEditing(true)}
              onBlur={(e) => {
                // 표 안 셀끼리 이동(relatedTarget 이 표 내부)이면 유지, 표 밖으로 나가면 끔.
                if (!e.currentTarget.contains(e.relatedTarget as Node)) setGridEditing(false);
              }}
            >
              {/* 화면엔 품목코드·품목·규격·수량·단가·공급가액(+번호). 월일·세액·비고는 숨김 —
                  저장(buildGrid)·이지폼 매크로에서는 9칸 모두 채운다. */}
              <colgroup>
                {/* 합친 명세서 띠 — 칸을 따로 둬서 번호 동그라미·글자를 안 가림 */}
                <col style={{ width: 24 }} />
                <col style={{ width: viewCols?.[0] ?? 58 }} />
                <col />
                <col style={{ width: viewCols?.[2] ?? 56 }} />
                <col style={{ width: viewCols?.[3] ?? 34 }} />
                <col style={{ width: viewCols?.[4] ?? 78 }} />
                <col style={{ width: viewCols?.[5] ?? 86 }} />
              </colgroup>
              <thead>
                <tr>
                  <th></th>
                  <th>품목코드</th>
                  <th>품목</th>
                  <th>규격</th>
                  <th>수량</th>
                  <th className="p">단가</th>
                  <th className="p">공급가액</th>
                </tr>
              </thead>
              <tbody>
                {Array.from({ length: rows }, (_, i) => {
                  const p = pins[i];
                  const v = p ? p.vals : {};
                  const isOcrTgt = showTgtRow && i === ocrTarget;
                  // 합친 명세서 — 이 지시서 줄만 또렷하게, 나머지(다른 지시서·주인 모를 줄)는 흐리게
                  const lk = linkOwner ? linkOwner[i] : null;
                  const lkDim = !!linkOwner && lk !== ownCore && (lk != null || linkOwner.includes(ownCore));
                  if (viewOnly) {
                    const cells = viewCells(v);
                    return (
                      <tr key={i} className={lkDim ? 'lk-other' : undefined}>
                        <td className="rn">{p && <span className="rnum" style={{ background: pinColor(i) }}>{i + 1}</span>}</td>
                        <td className="aq-vt">{v['품목코드']}</td>
                        <td className="aq-vt it">
                          <small>{[v['품목코드'], v['규격']].filter(Boolean).join(' · ')}</small>
                          {v['품목']}
                        </td>
                        <td className="aq-vt">{v['규격']}</td>
                        <td className="aq-vt">{v['수량']}</td>
                        <td className="aq-vt p">{cells[4]}</td>
                        <td className="aq-vt p">{cells[5]}</td>
                      </tr>
                    );
                  }
                  return (
                    <Fragment key={i}>
                    <tr
                      className={
                        [
                          lkDim ? 'lk-other' : '',
                          i === active ? 'cur' : '',
                          isOcrTgt ? 'ocrtgt' : '',
                          dragRow === i ? 'rowdragging' : '',
                          dragOverRow === i ? 'rowswapover' : '',
                          mergeSel.includes(i) ? 'mergesel' : '',
                          p && efPreview && efPreview.newRows.includes(i) ? 'efnew' : '',
                        ]
                          .filter(Boolean)
                          .join(' ') || undefined
                      }
                      style={isOcrTgt ? { background: hexToRgba(pinColor(i), 0.28) } : undefined}
                    >
                      <td
                        className="rn"
                        // 다른 행의 동그라미를 이 칸 동그라미로 끌어다 놓으면 그 자리로 옮기고 사이 행은 한 칸씩 밀린다(행 재정렬).
                        onDragOver={(e) => {
                          if (p && e.dataTransfer.types.includes('application/x-aq-pin') && dragRow !== i) {
                            e.preventDefault();
                            e.dataTransfer.dropEffect = 'move';
                            if (dragOverRow !== i) setDragOverRow(i);
                          }
                        }}
                        onDrop={(e) => {
                          if (!p) return;
                          const raw = e.dataTransfer.getData('application/x-aq-pin');
                          if (!raw) return;
                          e.preventDefault();
                          e.stopPropagation();
                          const from = parseInt(raw, 10);
                          setDragOverRow(null);
                          if (!Number.isNaN(from) && from !== i) moveRow(from, i);
                        }}
                      >
                        {(p || isOcrTgt) && (
                          <span
                            className="rnum"
                            style={{ background: pinColor(i), cursor: p ? 'grab' : undefined }}
                            draggable={!!p}
                            onDragStart={(e) => {
                              e.dataTransfer.setData('application/x-aq-pin', String(i));
                              e.dataTransfer.effectAllowed = 'move';
                              setDragRow(i);
                              setGridDel(null);
                            }}
                            onDragEnd={() => {
                              setDragRow(null);
                              setDragOverRow(null);
                            }}
                            // 클릭(드래그 아님)하면 그 행 삭제 버튼 토글(동그라미 화면좌표 기준 포털로 띄움).
                            onClick={(e) => {
                              if (!p) return;
                              const r = e.currentTarget.getBoundingClientRect();
                              setGridDel((g) => (g && g.row === i ? null : { row: i, left: r.right + 6, top: r.top + r.height / 2 }));
                            }}
                            title={p ? '클릭=삭제 · 드래그→지시서=말풍선 · 드래그→다른 번호=그 자리로 옮기기' : undefined}
                          >
                            {i + 1}
                          </span>
                        )}
                      </td>
                      <td>
                        <input
                          value={v['품목코드'] || ''}
                          onChange={(e) => {
                            setCell(i, '품목코드', e.target.value);
                            openGridAc(i, e.currentTarget);
                          }}
                          onFocus={(e) => openGridAc(i, e.currentTarget)}
                          onBlur={() => setTimeout(() => setGridAc((g) => (g && g.row === i ? null : g)), 150)}
                          onKeyDown={(e) => onGridCodeKey(e, i)}
                          data-gr={i}
                          data-gc={0}
                        />
                      </td>
                      <td className="it" style={p?._mergeParts ? { position: 'relative' } : undefined}>
                        <input value={v['품목'] || ''} onChange={(e) => setCell(i, '품목', e.target.value)} data-gr={i} data-gc={1} onKeyDown={(e) => onGridKey(e, i, 1)} />
                        {p?._mergeParts && (
                          <button
                            type="button"
                            className="aq-unmerge"
                            title={`합치기 되돌리기 — 원래 ${p._mergeParts.length}개 행으로 펼침`}
                            onClick={() => unmergeRow(i)}
                          >
                            ↶ 되돌리기
                          </button>
                        )}
                      </td>
                      <td>
                        <input value={v['규격'] || ''} onChange={(e) => setCell(i, '규격', e.target.value)} data-gr={i} data-gc={2} onKeyDown={(e) => onGridKey(e, i, 2)} />
                      </td>
                      <td>
                        <input
                          value={v['수량'] || ''}
                          onChange={(e) => setCell(i, '수량', e.target.value)}
                          onPaste={(e) => onQtyPaste(e, i)}
                          onFocus={(e) => {
                            const r = e.currentTarget.getBoundingClientRect();
                            setQtyTool({ row: i, right: Math.max(6, window.innerWidth - r.right), top: r.bottom });
                          }}
                          onBlur={() =>
                            setTimeout(
                              () => setQtyTool((t) => (t && t.row === i && qtyAiRowRef.current == null ? null : t)),
                              200,
                            )
                          }
                          data-gr={i}
                          data-gc={3}
                          onKeyDown={(e) => onGridKey(e, i, 3)}
                        />
                      </td>
                      <td className="p">
                        <input
                          value={v['단가'] || ''}
                          onChange={(e) => setCell(i, '단가', e.target.value)}
                          onFocus={(e) => {
                            // 단가칸은 표 오른쪽이라 왼쪽기준이면 (에폭시 획두께+찾아보기) 툴바가 화면 밖으로 잘린다.
                            // 수량AI 툴바처럼 오른쪽기준으로 띄워 왼쪽으로 자라게 한다.
                            const r = e.currentTarget.getBoundingClientRect();
                            setGridTool({ row: i, right: Math.max(6, window.innerWidth - r.right), top: r.bottom });
                          }}
                          onBlur={() => setTimeout(() => setGridTool((g) => (g && g.row === i ? null : g)), 200)}
                          data-gr={i}
                          data-gc={4}
                          onKeyDown={(e) => onGridKey(e, i, 4)}
                        />
                      </td>
                      <td className="p">
                        {/* 공급가액 = 단가×수량 (총액). 읽기전용 — 단가·수량은 말풍선/위 칸에서 수정. */}
                        <input
                          className="ro"
                          value={(() => {
                            const u = num(v['단가']);
                            if (u == null) return '';
                            return (u * (num(v['수량']) || 1)).toLocaleString();
                          })()}
                          readOnly
                          tabIndex={-1}
                          onClick={(e) => onSupplyClick(e, i)}
                          title="공급가액 = 단가 × 수량 · Ctrl+클릭으로 여러 행 골라 합치기"
                        />
                      </td>
                    </tr>
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          {/* 한·영 합계 각주 — 10행 표 전체 아래(바깥)에 합산 단가 행 설명. */}
          {pins.some((p) => p?.sumParts) && (
            <div className="aq-sumnotes">
              {pins.map((p, i) =>
                p?.sumParts ? (
                  <div className="aq-sumnote" key={i}>
                    <span className="aq-sumnote-n" style={{ background: pinColor(i) }}>
                      {i + 1}
                    </span>
                    <span>
                      번째 명세서는 한글 “{p.sumParts.ko || '-'}” {p.sumParts.koAmt.toLocaleString()}원
                      {' + '}영문 “{p.sumParts.en || '-'}” {p.sumParts.enAmt.toLocaleString()}원 ={' '}
                      <b>{(p.sumParts.koAmt + p.sumParts.enAmt).toLocaleString()}원</b> 합산 단가입니다.
                    </span>
                  </div>
                ) : null,
              )}
            </div>
          )}
          {viewErr && (
            <div className="aq-viewerr" role="alert">
              <p>명세서를 불러오지 못했어요. {viewErr}</p>
              <FailCopyButton title="명세서 보기 실패" msg={viewErr} />
            </div>
          )}
          <div className="aq-foot">
            <div className="aq-tot">
              <span>합계</span>
              <b>{total.toLocaleString()}원</b>
            </div>
            {!viewOnly && (
            <>
            <button
              className={'aq-btn ef aq-btn-review' + (quoteAsk.on ? ' on' : '')}
              onClick={askQuote}
              disabled={quoteBusy || !order}
              aria-pressed={quoteAsk.on}
              title={
                quoteAsk.on
                  ? `${quoteAsk.by ? `${quoteAsk.by}님이 요청했어요. ` : ''}누르면 견적요청을 취소해요`
                  : '사장님께 견적작성을 요청해요 — 카드에 빨간 느낌표가 떠요. 다시 누르면 취소할 수 있어요'
              }
            >
              {quoteAsk.on ? '❗ 견적요청 중' : '견적요청'}
            </button>
            <button className="aq-btn ef" onClick={() => void save()} disabled={saving || !order}>
              {saving ? '임시저장 중…' : '임시저장'}
            </button>
            </>
            )}
            <button className="aq-btn sh" onClick={captureShare}>
              공유하기
            </button>
            {!viewOnly && (order?.easyformUploadedAt ? (
              // 이미 이지폼에 있는 명세서(초록 '명세서작성완료') — 새로작성이 아니라 그 명세서를 찾아 고친다.
              <button
                className="aq-btn ef"
                onClick={() => void editInEasyform()}
                disabled={efBusy}
                title="이지폼에 이미 있는 이 명세서를 찾아 열어서, 홈페이지에서 바뀐 줄만 고치고 저장해요"
              >
                {efBusy ? '이지폼에 적용 중…' : '✏️ 이지폼에 적용하기'}
              </button>
            ) : (
              <button
                className="aq-btn ef"
                onClick={() => newFillDirect()}
                disabled={efBusy || !order}
                title="이지폼에서 [새로작성] → 거래처를 고르면 나머지 입력과 저장은 자동으로 해요. 이미 있는지는 [이지폼에서 열기]로 확인하세요"
              >
                {efBusy ? '이지폼 작성 중…' : '이지폼 새로 작성'}
              </button>
            ))}
          </div>
        </div>
      </div>

      {tabletBar && (
        <div className="aq-viewbar">
          {onClose && <button type="button" className="aq-turnbtn" onClick={requestClose}>← 닫기</button>}
          {turnBtn}
        </div>
      )}

      {/* 우측 표 품목코드 자동완성 드롭다운 — 표 overflow 클리핑 회피로 포털+fixed. 말풍선과 동일 UI.
          빈 칸을 클릭만 해도 전체 코드(빈도순)가 떠 바로 고를 수 있고, 입력 중이면 매칭만 보인다. */}
      {gridAc &&
        (() => {
          const cur = pins[gridAc.row]?.vals['품목코드'] || '';
          const ms = cur.trim() ? matchCodes(cur) : ITEM_CODES;
          if (!ms.length) return null;
          const dym = cur.trim() ? didYouMean(cur, ms) : null;
          return createPortal(
            <div
              ref={gridAcRef}
              className="aq-acdrop"
              style={{
                position: 'fixed',
                left: gridAc.left,
                top: gridAc.top + 2,
                width: gridAc.width,
                zIndex: 3000,
              }}
              onMouseDown={(e) => e.preventDefault()}
            >
              {dym && gridAc.idx === ms.indexOf(dym) && (
                <div className="aq-achint">
                  혹시 <b>{dym}</b> 인가요? · Enter 적용
                </div>
              )}
              <div className="aq-aclist">
                {ms.map((c, k) => (
                  <div
                    key={c}
                    className={'aq-acitem' + (k === gridAc.idx ? ' on' : '')}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applyGridCode(gridAc.row, c);
                    }}
                  >
                    {c}
                  </div>
                ))}
              </div>
              {ms.length > 5 && <div className="aq-acmore">+{ms.length - 5}개 더 · ↓로 탐색</div>}
            </div>,
            document.body,
          );
        })()}

      {/* 우측 표 단가칸 툴바 — 단가 찾아보기. (계산기 버튼은 제거 — 견적 헤더의 🧮 미니 계산기 창으로 분리.)
          핀 없는 빈 행에서도 클릭만 하면 떠야 하므로 pins 가드 없음(버튼은 openLookup 에서 빈 칸 안내). */}
      {gridTool &&
        createPortal(
          <div
            style={{ position: 'fixed', right: gridTool.right, top: gridTool.top + 3, zIndex: 3000, display: 'flex', gap: 6, alignItems: 'center', justifyContent: 'flex-end', maxWidth: 'calc(100vw - 12px)', flexWrap: 'wrap' }}
            onMouseDown={(e) => e.preventDefault()}
          >
            {/* 에폭시(갈바/스텐)면 단가칸에 획두께 선택 버튼 — 고르면 그 줄수 단가로 단가표대로 채운다.
                옆의 단가찾아보기와 함께 떠서: 획두께로 단가표대로 쓸지 / 기존가격 참고할지 사용자가 고른다. */}
            {(() => {
              const v = pinsRef.current[gridTool.row]?.vals;
              if (!v || !isEpoxyCode(v['품목코드'] || '')) return null;
              const opts = epoxyStrokeOptions(CALC, v['품목코드'] || '', v['품목'] || '', v['규격'] || '');
              if (!opts.length) return null;
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              const strokeLabels: any[] = CALC.epoxy?.axes?.strokes || [];
              const labelOf = (val: number) =>
                strokeLabels.find((s) => s.value === val)?.label || String(val);
              return (
                <>
                  <div className="aq-epoxy-strokes">
                    <span className="aq-epoxy-label">에폭시 획두께</span>
                    {opts.map((o) => (
                      <button
                        key={o}
                        type="button"
                        className="aq-epoxy-btn"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => applyEpoxy(gridTool.row, o)}
                      >
                        {labelOf(o)}
                      </button>
                    ))}
                  </div>
                  <span className="aq-epoxy-or">또는</span>
                </>
              );
            })()}
            <button
              className="aq-lookup"
              onMouseDown={(e) => {
                e.preventDefault();
                const row = gridTool.row;
                setGridTool(null);
                openLookup(row);
              }}
            >
              🔎 단가 찾아보기
            </button>
          </div>,
          document.body,
        )}

      {/* 수량칸 포커스 시 뜨는 수량AI 툴바 — 누르면 박스/연필/지우개로 칠하고 ✓ 누르면 갯수가 수량에. */}
      {qtyTool &&
        imgSrc &&
        !showRef &&
        createPortal(
          <div
            style={{ position: 'fixed', right: qtyTool.right, top: qtyTool.top + 3, zIndex: 3000, display: 'flex', gap: 6, alignItems: 'center', justifyContent: 'flex-end' }}
            onMouseDown={(e) => e.preventDefault()}
          >
            {qtyAiRow === qtyTool.row ? (
              <div className="aq-qtyai-tools">
                <span className="aq-qtyai-label">읽을 곳 칠하고 ✓</span>
                <button
                  type="button"
                  className={'aq-octbtn' + (ocrTool === 'box' ? ' on' : '')}
                  title="박스 — 사각 영역을 읽을 영역으로 채움"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setOcrTool('box')}
                >
                  ▭ 박스
                </button>
                <button
                  type="button"
                  className={'aq-octbtn' + (ocrTool === 'pencil' ? ' on' : '')}
                  title="연필 — 읽을 글자를 칠해서 추가"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setOcrTool('pencil')}
                >
                  ✏️ 연필
                </button>
                <button
                  type="button"
                  className={'aq-octbtn' + (ocrTool === 'eraser' ? ' on' : '')}
                  title="지우개 — 칠한 영역에서 빼기"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setOcrTool('eraser')}
                >
                  🧽 지우개
                </button>
                <button
                  type="button"
                  className="aq-qtyai-cancel"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={endQtyAi}
                >
                  취소
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="aq-qtyai-btn"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => startQtyAi(qtyTool.row)}
              >
                🔢 수량AI
              </button>
            )}
          </div>,
          document.body,
        )}

      {/* 표 동그라미 행 삭제 버튼 — 좁은 칸에 잘리지 않도록 화면좌표(fixed) 포털로 동그라미 옆에. */}
      {gridDel &&
        createPortal(
          <button
            type="button"
            className="rnum-del"
            style={{ position: 'fixed', left: gridDel.left, top: gridDel.top, transform: 'translateY(-50%)', zIndex: 3200 }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              deletePin(gridDel.row);
            }}
          >
            🗑 삭제
          </button>,
          document.body,
        )}
      {gridDel &&
        pins[gridDel.row]?._mergeParts &&
        createPortal(
          <button
            type="button"
            className="rnum-del aq-mergebtn"
            style={{ position: 'fixed', left: gridDel.left + 70, top: gridDel.top, transform: 'translateY(-50%)', zIndex: 3200 }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              unmergeRow(gridDel.row);
            }}
          >
            ↶ 합치기 되돌리기
          </button>,
          document.body,
        )}

      {/* 행 합치기 버튼 — 공급가액 칸을 Ctrl+클릭해 2행 이상 고르면 마지막 클릭 칸 옆에 뜬다. */}
      {mergeBtn &&
        mergeSel.length >= 2 &&
        createPortal(
          <button
            type="button"
            className="rnum-del aq-mergebtn"
            style={{ position: 'fixed', right: mergeBtn.right, top: mergeBtn.top, transform: 'translateY(-50%)', zIndex: 3200 }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              mergeRows();
            }}
          >
            ⧉ {mergeSel.length}행 합치기
          </button>,
          document.body,
        )}

      {/* 도장비찾아보기 행 선택기 — 채워진 행을 골라 그 품목 기준 도장 포함 명세서 검색. */}
      {dojangPick &&
        createPortal(
          <>
            <div className="aq-dojangpick-back" onClick={() => setDojangPick(null)} />
            <div className="aq-dojangpick" style={{ left: dojangPick.left, top: dojangPick.top }}>
              <div className="aq-dojangpick-h">어느 작업의 도장비를 찾을까요?</div>
              {pins.filter((p) => p.vals['품목코드'] || p.vals['품목']).length === 0 ? (
                <div className="aq-dojangpick-empty">먼저 품목코드/품목을 입력한 행이 있어야 해요.</div>
              ) : (
                pins.map((p, i) =>
                  p.vals['품목코드'] || p.vals['품목'] ? (
                    <button
                      key={i}
                      type="button"
                      className="aq-dojangpick-row"
                      onClick={() => {
                        setDojangPick(null);
                        openLookup(i, true);
                      }}
                    >
                      <span className="aq-dojangpick-n" style={{ background: pinColor(i) }}>
                        {i + 1}
                      </span>
                      <span className="aq-dojangpick-txt">
                        {[p.vals['품목코드'], p.vals['품목'], p.vals['규격']].filter(Boolean).join(' · ') || '(빈 행)'}
                      </span>
                    </button>
                  ) : null,
                )
              )}
            </div>
          </>,
          document.body,
        )}

      {/* 도장비 합치기 — 합칠 행 선택(전체선택 포함). 선택된 행만 '전체도장비' 한 줄로 접는다. */}
      {dojangMerge &&
        (() => {
          const atomIdx = pins.map((p, i) => i).filter((i) => pins[i].vals['품목코드'] === '도장비' && !pins[i]._dojangParts);
          const sel = dojangMerge.sel;
          const allOn = atomIdx.length > 0 && atomIdx.every((i) => sel.includes(i));
          const toggle = (i: number) =>
            setDojangMerge((d) =>
              d ? { ...d, sel: d.sel.includes(i) ? d.sel.filter((x) => x !== i) : [...d.sel, i] } : d,
            );
          const toggleAll = () => setDojangMerge((d) => (d ? { ...d, sel: allOn ? [] : atomIdx } : d));
          return createPortal(
            <>
              <div className="aq-dojangpick-back" onClick={() => setDojangMerge(null)} />
              <div className="aq-dojangpick" style={{ left: dojangMerge.left, top: dojangMerge.top }}>
                <div className="aq-dojangpick-h">합칠 도장비 행을 고르세요</div>
                <label className="aq-dojangmerge-all">
                  <input type="checkbox" checked={allOn} onChange={toggleAll} /> 전체선택
                </label>
                {atomIdx.map((i) => {
                  const v = pins[i].vals;
                  return (
                    <label className="aq-dojangmerge-row" key={i}>
                      <input type="checkbox" checked={sel.includes(i)} onChange={() => toggle(i)} />
                      <span className="aq-dojangpick-n" style={{ background: pinColor(i) }}>
                        {i + 1}
                      </span>
                      <span className="aq-dojangpick-txt">
                        {[v['품목'] || '도장비', v['규격']].filter(Boolean).join(' · ')}
                        {v['단가'] ? ` — ${v['단가']}원` : ''}
                      </span>
                    </label>
                  );
                })}
                <div className="aq-dojangmerge-btns">
                  <button
                    type="button"
                    className="primary"
                    disabled={sel.length < 2}
                    onClick={() => {
                      mergeDojang(sel);
                      setDojangMerge(null);
                    }}
                  >
                    합치기 ({sel.length})
                  </button>
                  <button type="button" onClick={() => setDojangMerge(null)}>
                    취소
                  </button>
                </div>
              </div>
            </>,
            document.body,
          );
        })()}

      {/* 미니 단가계산기 창 — 드래그 이동·✕ 닫기. 결과는 [N번에 채우기]로 빈 행에 채움. */}
      {calcOpen && (() => {
        const fr = firstEmptyGridRow(pins);
        return (
          <MiniCalc
            onClose={() => setCalcOpen(false)}
            onFill={onCalcFill}
            fillRow={fr}
            fillColor={pinColor(fr)} /* 그리드 동그라미와 같은 색으로 N 배지 표시 */
          />
        );
      })()}

      {/* 단가 찾아보기 모달 — 결과 UI는 LookupResultModal(단가계산기 탭과 공유). 헤더 아래 품목코드 태그 바는 명세서작성 전용 extras. */}
      {lookup && (
        <LookupResultModal
          refs={lookup.refs}
          ri={lookup.ri}
          lpi={lpi}
          onAction={applyPrice}
          mode="multi"
          onActionMulti={applyPickedRows}
          totalFound={lookup.total}
          confirmBeforeAction

          onPrev={() => {
            setLpi(0);
            setLookup((l) => {
              if (!l || l.ri <= 0) return l;
              const ri = l.ri - 1;
              prefetchEvAround(ri, lookupSeq.current); // 넘긴 곳 주변 사진 미리 받기(이미 받았으면 건너뜀).
              return { ...l, ri };
            });
          }}
          onNext={() => {
            setLpi(0);
            setLookup((l) => {
              if (!l || l.ri >= l.refs.length - 1) return l;
              const ri = l.ri + 1;
              prefetchEvAround(ri, lookupSeq.current);
              return { ...l, ri };
            });
          }}
          onClose={() => setLookup(null)}
          setLpi={setLpi}
          view={lkView}
          onToggleView={() => setLkView((v) => (v === 'search' ? 'working' : 'search'))}
          workingTitle={`${order?.clientCompanyName || order?.orderNumber || ''} 작성중인 명세서`.trim()}
          workingLeft={
            imgSrc ? (
              <img src={imgSrc} alt="작성중인 작업지시서" />
            ) : (
              <div className="none">작성 중인 지시서가 없습니다.</div>
            )
          }
          workingRight={
            pins.length ? (
              <table className="aq-rtbl">
                <thead>
                  <tr>
                    <th>품목코드</th>
                    <th>품목</th>
                    <th>규격</th>
                    <th>수량</th>
                    <th className="p">단가</th>
                    <th className="p">공급가액</th>
                  </tr>
                </thead>
                <tbody>
                  {pins.map((p, i) => {
                    const v = p.vals;
                    const u = num(v['단가']);
                    return (
                      <tr key={i} className={i === lkTargetRow ? 'lk-edit-row' : undefined}>
                        <td>{v['품목코드'] || ''}</td>
                        <td>{v['품목'] || ''}</td>
                        <td>{v['규격'] || ''}</td>
                        <td>{v['수량'] || ''}</td>
                        <td className="p">{u != null ? u.toLocaleString() : v['단가'] || ''}</td>
                        <td className="p">{u != null ? (u * (num(v['수량']) || 1)).toLocaleString() : ''}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <div className="none" style={{ padding: 16, color: '#6b7785' }}>
                작성 중인 명세서가 비어 있습니다.
              </div>
            )
          }
          extras={
            <>
              <div className="aq-lkbar">
                <span className="aq-lkbar-label">품목코드</span>
                {lkCodes.map((c) => (
                  <span key={c} className="aq-lktag">
                    {c}
                    <button type="button" onClick={() => removeLkTag(c)} aria-label={`${c} 삭제`}>
                      ×
                    </button>
                  </span>
                ))}
                {lkCodes.length > 0 && (
                  <button
                    type="button"
                    className="aq-lkclear"
                    onClick={() => {
                      setLkCodes([]);
                      runLookup([]);
                    }}
                  >
                    초기화
                  </button>
                )}
                <div className="aq-lkinput">
                  <input
                    ref={lkInputRef}
                    value={lkInput}
                    onChange={(e) => {
                      const v = e.target.value;
                      setLkInput(v);
                      setLkAcOpen(true);
                      const m = matchCodes(v).filter((c) => !lkCodes.includes(c));
                      const d = didYouMean(v, m);
                      setLkAcIdx(d ? m.indexOf(d) : -1);
                    }}
                    onFocus={() => setLkAcOpen(true)}
                    onBlur={() => setTimeout(() => setLkAcOpen(false), 150)}
                    onKeyDown={onLkKey}
                    placeholder={
                      lkCodes.length
                        ? '+ 코드 추가 (Enter) — 같은 물건 다른 코드 함께'
                        : '품목코드 입력 후 Enter로 검색'
                    }
                  />
                  {lkAcOpen &&
                    lkInput.trim() &&
                    (() => {
                      const m = matchCodes(lkInput).filter((c) => !lkCodes.includes(c));
                      if (!m.length) return null;
                      return (
                        <div ref={lkAcRef} className="aq-acdrop" style={{ position: 'absolute', top: '100%', left: 0, zIndex: 60 }}>
                          <div className="aq-aclist">
                            {m.map((c, k) => (
                              <div
                                key={c}
                                className={'aq-acitem' + (k === lkAcIdx ? ' on' : '')}
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                  addLkTag(c);
                                }}
                              >
                                {c}
                              </div>
                            ))}
                          </div>
                          {m.length > 5 && <div className="aq-acmore">+{m.length - 5}개 더 · ↓로 탐색</div>}
                        </div>
                      );
                    })()}
                </div>
                {/* 규격(사이즈) 입력 — 검색 컨텍스트(lkCtxRef.spec)로 들어가 사이즈 기준 예상단가에 반영. */}
                <span className="aq-lkbar-label aq-lkbar-label2">규격</span>
                <div className="aq-lkspec">
                  <input
                    value={lkSpec}
                    onChange={(e) => {
                      const v = e.target.value;
                      setLkSpec(v);
                      lkCtxRef.current = { ...lkCtxRef.current, spec: v };
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        lkCtxRef.current = { ...lkCtxRef.current, spec: lkSpec };
                        if (lkInput.trim()) addLkTag(lkInput); // 코드 입력 중이면 그 코드로 검색
                        else if (lkCodes.length) runLookup(lkCodes); // 이미 검색한 상태면 사이즈 반영해 재검색
                      }
                    }}
                    placeholder="예: 500*300 또는 h:500"
                  />
                </div>
              </div>
            </>
          }
        />
      )}

      {/* 작은 다이얼로그 */}
      {efClue &&
        (() => {
          // 단서로 찾기 = 왼쪽 지시서 사진 고정 | 오른쪽 훑은 명세서를 ◀ ▶ 로 한 건씩 넘겨 보며 맞는 걸 고른다.
          const clues = clueList;
          const { stats, hits } = rankByClues(efClue.scanned, clues);
          const n = efClue.scanned.length;
          // 넘겨 볼 순서: 단서 점수 높은 순 → 나머지(최신순). 단서가 없으면 최신순 그대로.
          const hitIdx = new Set(hits.map((h) => h.s.idx));
          const seq: { s: EasyformScannedStatement; matched: string[]; score: number }[] = [
            ...hits.map((h) => ({ s: h.s, matched: h.matched, score: h.score })),
            ...efClue.scanned.filter((s) => !hitIdx.has(s.idx)).map((s) => ({ s, matched: [] as string[], score: 0 })),
          ];
          const pos = Math.min(Math.max(0, cluePos), Math.max(0, seq.length - 1));
          const cur = seq[pos];
          const normClues = clues.map(normClue);
          const isHit = (t: string) => {
            const x = normClue(t);
            return !!x && normClues.some((c) => x.includes(c) || (x.length >= 3 && c.includes(x)));
          };
          const go = (d: number) => setCluePos(Math.min(Math.max(0, pos + d), seq.length - 1));
          const close = () => {
            setEfClue(null);
            setCluePos(0);
          };
          return (
            <div className="aq-cdlg on" onClick={(e) => e.target === e.currentTarget && close()}>
              <div
                className="aq-cdbox aq-efprev"
                tabIndex={-1}
                onKeyDown={(e) => {
                  if ((e.target as HTMLElement).tagName === 'INPUT') return; // 단서 입력 중엔 화살표=글자 이동
                  if (e.key === 'ArrowRight') go(1);
                  else if (e.key === 'ArrowLeft') go(-1);
                }}
              >
                <div className="aq-efprev-h">
                  <span className="ic" aria-hidden>
                    🔍
                  </span>
                  <div className="ttl">
                    <b>키워드로 찾기</b>
                    <small>
                      {efClue.withItems ? '지시서와 비교해 맞는 명세서를 골라주세요' : '지시서를 보며 키워드를 한 단어씩 넣어주세요'}
                    </small>
                  </div>
                  {efClue.message ? <span className="msg">{efClue.message}</span> : null}
                  <button type="button" className="x" onClick={close} aria-label="닫기">
                    ×
                  </button>
                </div>
                <div className={'aq-efprev-body' + (efClue.withItems ? '' : ' wide-img')}>
                  <div className="aq-efprev-img">
                    <div className="cap">
                      <span className="tag">지시서</span>
                      {[orderNoCore(order?.orderNumber), order?.clientCompanyName].filter(Boolean).join(' · ')}
                    </div>
                    {imgSrc ? <ZoomPanImage src={imgSrc} alt="작업지시서" /> : <div className="none">지시서 사진이 없어요</div>}
                  </div>
                  <div className="aq-efprev-grid aq-clue-right">
                    {/* 단서 칩 입력 — 한 단어 + Enter. 넣을수록 맞는 명세서가 앞으로. */}
                    <div className="aq-clue-lbl">키워드</div>
                    <div className="aq-clue-box" onClick={(e) => (e.currentTarget.querySelector('input') as HTMLInputElement | null)?.focus()}>
                      {clues.map((c, ci) => {
                        const st = stats.find((s) => s.clue === c);
                        const armed = clueDelArmed && ci === clues.length - 1;
                        const cls = !efClue.withItems || !st
                          ? ''
                          : st.df === 0
                            ? ' none'
                            : st.df <= 2
                              ? ' rare'
                              : st.df > n * 0.3
                                ? ' common'
                                : ' mid';
                        return (
                          <span
                            key={c}
                            className={'aq-clue-chip' + cls + (armed ? ' armed' : '')}
                            title={
                              armed
                                ? 'Backspace 한 번 더 누르면 지워져요'
                                : st && efClue.withItems
                                  ? st.df === 0
                                    ? '어느 명세서에도 없음'
                                    : `${n}건 중 ${st.df}건에 있음`
                                  : undefined
                            }
                          >
                            {c}
                            {efClue.withItems && st ? ` · ${st.df}건` : ''}
                            <button
                              type="button"
                              className="x"
                              aria-label={`${c} 지우기`}
                              onClick={() => {
                                setClueList((l) => l.filter((x) => x !== c));
                                setCluePos(0);
                              }}
                            >
                              ×
                            </button>
                          </span>
                        );
                      })}
                      <input
                        className="aq-clue-input"
                        autoFocus
                        placeholder={clues.length ? '키워드 더 넣기 — Enter' : '지시서를 보며 키워드를 한 단어씩 치고 Enter — 예: 삼겹살 ⏎ h:118 ⏎'}
                        value={clueDraft}
                        onChange={(e) => {
                          setClueDraft(e.target.value);
                          setClueDelArmed(false);
                        }}
                        onBlur={() => setClueDelArmed(false)}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing) return; // 한글 조합 중 Enter 는 글자 확정용(칩 2개 방지)
                          if (e.key !== 'Backspace') setClueDelArmed(false);
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            const w = clueDraft.trim();
                            if (w && !clues.some((c) => normClue(c) === normClue(w))) {
                              setClueList((l) => [...l, w]);
                              setCluePos(0); // 새 단서 → 가장 잘 맞는 것부터 다시
                            }
                            setClueDraft('');
                          } else if (e.key === 'Backspace' && !clueDraft && clues.length) {
                            if (!clueDelArmed) {
                              setClueDelArmed(true); // 1번째: 반투명으로 '지울 준비'만
                            } else {
                              setClueList((l) => l.slice(0, -1)); // 2번째: 지움
                              setCluePos(0);
                              setClueDelArmed(false);
                            }
                          }
                        }}
                      />
                    </div>
                    {!efClue.withItems ? (
                      <div className="aq-clue-pre">
                        <div className="aq-clue-sub">
                          {n
                            ? '주문번호로는 못 찾았어요. 키워드를 넣고 [이지폼에서 키워드 찾기]를 누르세요.'
                            : '지시서를 보며 키워드를 넣고 [이지폼에서 키워드 찾기]를 누르세요.'}
                        </div>
                        <button
                          type="button"
                          className="aq-clue-go"
                          onClick={() => {
                            const w = clueDraft.trim(); // Enter 안 친 단어도 단서로
                            const add = !!w && !clues.some((c) => normClue(c) === normClue(w));
                            if (add) setClueList((l) => [...l, w]);
                            setClueDraft('');
                            setEfClue(null);
                            setCluePos(0);
                            // 키워드를 워처에도 넘김 → 훑는 동안 이지폼 화면 오른쪽 위에 맞은 명세서가 하나씩 뜸(보고 ESC)
                            void pullFromEasyform(true, undefined, true, add ? [...clues, w] : clues);
                          }}
                        >
                          🔍 이지폼에서 키워드 찾기{n ? ` (${n}건)` : ''}
                        </button>
                      </div>
                    ) : cur ? (
                      <>
                        <div className="aq-clue-nav">
                          {(() => {
                            // 명세서 카드 — 날짜·금액 + 키워드 블록(맞음 초록 / 안 맞음 회색, 이지폼 판과 같은 모양)
                            const md = (cur.s.date || '').match(/^(\d{4})\.(\d{1,2})\.(\d{1,2})/);
                            const full = clues.length > 0 && clues.every((c) => cur.matched.includes(c));
                            return (
                              <div className={'t' + (full ? ' full' : '')}>
                                <div className="row1">
                                  <span className="d">
                                    {md ? `${Number(md[2])}월 ${Number(md[3])}일` : cur.s.date}
                                    {md ? <small>{md[1]}</small> : null}
                                  </span>
                                  <span className="amt">{cur.s.total}원</span>
                                  {/* ◀ n / N ▶ 를 한 묶음으로(카드 오른쪽 위) — 버튼이 양끝에 멀리 있던 것 */}
                                  <span className="pager">
                                    <button type="button" onClick={() => go(-1)} disabled={pos === 0} aria-label="이전 명세서">
                                      ◀
                                    </button>
                                    <span className="cnt">
                                      {pos + 1} / {seq.length}
                                    </span>
                                    <button type="button" onClick={() => go(1)} disabled={pos >= seq.length - 1} aria-label="다음 명세서">
                                      ▶
                                    </button>
                                  </span>
                                </div>
                                {clues.length ? (
                                  <div className="blocks">
                                    {full ? <span className="all">✔ 전부 일치하는 명세서</span> : null}
                                    {clues.map((c) => (
                                      <span key={c} className={'kb' + (cur.matched.includes(c) ? ' on' : '')}>
                                        {c}
                                      </span>
                                    ))}
                                  </div>
                                ) : null}
                              </div>
                            );
                          })()}
                        </div>
                        {(() => {
                          // 홈페이지 명세서 작성 표와 같은 칸·폭(품목코드·품목·규격·수량·단가·공급가액) + 끝에 비고.
                          // 맞은 칸만 초록. 공급가액은 수량×단가 계산값이라 맞은 칸 세기에서 뺀다.
                          const S = cur.s;
                          const nRows = Math.max(
                            0,
                            ...[S.codes, S.items, S.specs, S.qtys, S.prices, S.remarks].map((v) => v?.length || 0),
                          );
                          let filled = 0;
                          let hitN = 0;
                          const cell = (t: string, cls = '') => {
                            const h = isHit(t);
                            if ((t || '').trim()) {
                              filled++;
                              if (h) hitN++;
                            }
                            return { className: [cls, h ? 'hit' : ''].filter(Boolean).join(' ') || undefined };
                          };
                          const body = Array.from({ length: nRows }, (_, k) => {
                            const code = S.codes?.[k] || '';
                            const it = S.items?.[k] || '';
                            const sp = S.specs?.[k] || '';
                            const q = S.qtys?.[k] || '';
                            const pr = S.prices?.[k] || '';
                            const rm = S.remarks?.[k] || '';
                            const u = num(pr);
                            const qn = num(q);
                            return (
                              <tr key={k}>
                                <td className="no">{k + 1}</td>
                                <td {...cell(code)}>{code}</td>
                                <td {...cell(it)}>{it}</td>
                                <td {...cell(sp)}>{sp}</td>
                                <td {...cell(q)}>{q}</td>
                                <td {...cell(pr, 'p')}>{u != null ? u.toLocaleString() : pr}</td>
                                <td className="p">{u != null ? (u * (qn ?? 1)).toLocaleString() : ''}</td>
                                <td {...cell(rm)}>{rm}</td>
                              </tr>
                            );
                          });
                          return (
                            <>
                              <div className="aq-clue-count">
                                맞은 칸 <b>{hitN}</b> / 전체 {filled}칸 · {nRows}줄
                              </div>
                              <div className="aq-clue-table">
                                <table className="aq-rtbl">
                                  <colgroup>
                                    {/* 명세서 칸이 4/10 로 좁아져 고정 px 대신 비율 — 품목 칸이 가장 넓게 */}
                                    <col style={{ width: '5%' }} />
                                    <col style={{ width: '12%' }} /> {/* 품목코드 = 단가 칸과 같은 폭 */}
                                    <col />
                                    <col style={{ width: '15%' }} /> {/* 규격도 +2%(품목에서 뺌) */}
                                    <col style={{ width: '7%' }} />
                                    <col style={{ width: '12%' }} />
                                    <col style={{ width: '12%' }} />
                                    <col style={{ width: '12%' }} /> {/* 비고도 단가 칸과 같은 폭 */}
                                  </colgroup>
                                  <thead>
                                    <tr>
                                      <th className="no"></th>
                                      <th>품목코드</th>
                                      <th>품목</th>
                                      <th>규격</th>
                                      <th>수량</th>
                                      <th className="p">단가</th>
                                      <th className="p">공급가액</th>
                                      <th>비고</th>
                                    </tr>
                                  </thead>
                                  <tbody>{body}</tbody>
                                </table>
                              </div>
                            </>
                          );
                        })()}
                        <div className="aq-clue-sub">
                          ←/→ 키로도 넘길 수 있어요. 고르면 그 명세서만 이지폼에서 다시 열어 수량·단가까지 전부 읽고 이 주문 명세서로 가져와요.
                        </div>
                      </>
                    ) : (
                      <div className="aq-clue-empty">훑은 명세서가 없어요.</div>
                    )}
                  </div>
                </div>
                <div className="aq-cdbtns">
                  {efClue.withItems && cur && (
                    <button
                      onClick={() => {
                        const pick = cur.s;
                        close();
                        void pullFromEasyform(false, pick);
                      }}
                    >
                      ✅ 이 명세서로 가져오기
                    </button>
                  )}
                  <button className="sec" onClick={close}>
                    닫기
                  </button>
                </div>
              </div>
            </div>
          );
        })()}
      {efNew && (
        <EasyformNewFill
          webClient={efNew.webClient}
          rowsCount={efNew.rowsCount}
          total={efNew.total}
          history={efNew.history}
          similar={efNew.similar}
          onConfirm={(c) => efNew.resolve(c)}
          onManual={() => efNew.resolve('manual')}
          onCancel={() => efNew.resolve(null)}
        />
      )}
      {dialog && (
        <div className="aq-cdlg on" onClick={(e) => e.target === e.currentTarget && setDialog(null)}>
          <div className="aq-cdbox">
            <div className="aq-cdmsg" dangerouslySetInnerHTML={{ __html: sanitizeHtml(dialog.html) }} />
            <div className="aq-cdbtns">
              {/* 실패로 보이는 창이면 [실패 원인 복사하기]를 자동으로 붙인다(사용자 2026-11-25) */}
              {FAIL_RE.test(dialog.html) && !/복사했어요/.test(dialog.html) && !dialog.buttons.some((b) => b.label.includes('실패 원인')) && (
                <FailCopyButton title={dialog.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200)} className="sec" />
              )}
              {dialog.buttons.map((b, i) => (
                <button
                  key={i}
                  className={b.sec ? 'sec' : undefined}
                  onClick={() => {
                    setDialog(null);
                    b.fn?.();
                  }}
                >
                  {b.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
