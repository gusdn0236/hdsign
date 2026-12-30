import { FailCopyButton } from '../../components/common/FailCopy';
import { FAIL_COPY_GUIDE } from '../../utils/failReport';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Document, Page, pdfjs } from 'react-pdf';
import { TransformWrapper, TransformComponent } from 'react-zoom-pan-pinch';
import 'react-pdf/dist/Page/AnnotationLayer.css';
import 'react-pdf/dist/Page/TextLayer.css';
import './WorksheetViewer.css';
import { ALL_WORKERS, DEPT_TABLETS, completedViaQr, isDeptTablet } from '../../data/workers.js';
import { getStoredWorker, setStoredWorker } from '../../data/workerStorage.js';
import { getAdminMode } from '../../data/adminWorkers.js';
import { useAuth } from '../../context/AuthContext';
import { deleteQuoteDrawing, deleteQuotePhoto, fetchQuoteNote, replaceQuotePhotos, requestQuote, saveQuoteDrawing, hasStatement } from '../../utils/quoteNotes.js';
import StatementMenu from './quote/StatementMenu.jsx';
import QuoteSheet from './quote/QuoteSheet.jsx';
import QuotePhotos from './quote/QuotePhotos.jsx';
import QuotePad from './quote/QuotePad.jsx';
import DevTab, { useDevTab } from '../../components/DevTab.jsx';
import CompletionConfirmModal from '../../components/common/CompletionConfirmModal.jsx';
import PrintCopiesPicker from '../../components/common/PrintCopiesPicker.jsx';
import ViewerProgress from './ViewerProgress.jsx';
import { stepsOf } from '../../data/workProgress.js';
import { compressImage } from '../../utils/compressImage.js';
import {
    sendPrintRequest,
    cancelPrintRequest,
    getTrackedPrintRequest,
    subscribePrintRequests,
} from '../../utils/printRequest.js';
import {
    peekDetail,
    rememberDetail,
} from './pdfPrefetch.js';

import { lazyWithRetry } from '../../utils/lazyWithRetry.js';
import pdfjsWorkerUrl from '../../utils/pdfWorkerSrc';
import {
    isKioskFullscreen, isTabletScreen, useScreenOrientation,
} from '../../utils/kioskFullscreen.js';
pdfjs.GlobalWorkerOptions.workerSrc = pdfjsWorkerUrl;

const StatementView = lazyWithRetry(() => import('./quote/StatementView.jsx')); // 명세서 화면이 커서 누를 때만 받는다

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:8080';
const DEFAULT_PAGE_RATIO = 1 / Math.sqrt(2);
// PDF 렌더 DPR — 두 단계로 그린다. 첫 paint 는 FAST(낮은 DPR)로 빠르게 띄우고,
// onRenderSuccess 직후 requestIdleCallback 으로 DETAIL(높은 DPR)로 재렌더해 선명도를 올린다.
// 사용자가 핀치로 줌하면 onZoomStop 에서 도달한 줌 단계에 맞춰 추가 승급(qualityScale).
//
// 가독성 우선 튜닝(작은 글씨도 또렷, 핀치 중에도 벡터처럼):
//   - DETAIL_DPR 12 — idle 승급 후 캔버스가 deviceDpr 3 기준 4x 오버샘플 보유.
//     핀치 1~4x 구간은 캔버스 픽셀이 화면 device-pixel 보다 많아서 CSS 트랜스폼 보간이
//     생기지 않음 → 핀치 중에도 글자가 흐려지지 않고 종이처럼 또렷. 4x 초과는 onZoomStop
//     에서 qualityScale 재렌더로 보강.
//   - OVERSAMPLE 1.25 — deviceDpr×줌 위로 25% 더 샘플링해서 핀치 5~7x 구간 재렌더가 sharp.
//   - MAX_DPR 20 / MAX_CANVAS_PIXELS 80M / JS_MAX_IMAGE_BYTES 384MB — 핀치 5~7x 캔버스
//     상한. 5x 까지 완전 1:1 + 25% 오버샘플, 7x 에선 ~95% 해상도(살짝만 흐림) — 사용자가
//     허용한 "최대 확대 시 약간 흐린 정도".
//   - FAST_DPR 2.4 — 첫 paint(=loading 체감 시간) 는 그대로 유지. idle 승급은 첫 paint
//     이후라 로딩 속도에는 영향 없음.
//
// 비용: idle 승급 캔버스가 ~26M 픽셀(105MB) — 모던폰 충분. 캔버스 할당 실패 시
// PDF_RENDER_FALLBACK_FACTORS 가 단계적으로 DPR 을 낮춰 재시도해서 구형 iPhone(8 이하) 도
// 자연스럽게 fallback 으로 안착.
// 저사양 기기(메모리 4GB 이하 — 갤럭시탭 A9·구형 안드로이드) 는 위 idle 승급(수백 MB 캔버스)
// 이 10~20초 걸리거나 메모리 부족으로 아예 안 열림(사용자 2026-12-18). 그런 기기는
// 첫 화면 해상도 그대로 두고, 확대했을 때만 작은 상한으로 승급. 확대 디테일은 보이는 영역만
// 다시 그리는 고해상 오버레이가 맡는다. deviceMemory 미지원(iOS 등)이면 기존 그대로.
const LOW_END_DEVICE = (() => {
    if (typeof navigator === 'undefined') return false;
    const mem = navigator.deviceMemory;
    return typeof mem === 'number' && mem > 0 && mem <= 4;
})();
const PDF_FAST_DPR = 2.4;
const PDF_DETAIL_DPR = LOW_END_DEVICE ? 4 : 12;
const PDF_MAX_DPR = LOW_END_DEVICE ? 8 : 20;
const PDF_OVERSAMPLE = 1.25;
const PDF_MAX_CANVAS_PIXELS = LOW_END_DEVICE ? 16_000_000 : 80_000_000;
const PDF_JS_MAX_IMAGE_BYTES = (LOW_END_DEVICE ? 128 : 384) * 1024 * 1024;
const PINCH_MAX_SCALE = 10; // 오버레이가 보이는 영역을 device 해상도로 재렌더하므로 더 깊게 확대해도 선명
const PDF_ZOOM_RENDER_STEPS = [1, 2, 3, 5, 7, 10];
// 최고 DPR 에서 캔버스 할당 실패/pdf.js 내부 에러가 나면 DPR 을 단계적으로 낮추며
// 재시도. 빈 화면으로 멈추는 대신 약간 낮은 화질로라도 보이게 하는 안전망.
// 35% 까지 내려가도 deviceDpr 3 환경에선 여전히 6 DPR 안팎이라 옛 설정(MAX=14)과
// 비슷한 화질이 유지된다. 마지막 단계까지 가도 안 되면 거기서 멈춤(무한루프 방지).
const PDF_RENDER_FALLBACK_FACTORS = [1, 0.7, 0.5, 0.35];
// 고해상 뷰포트 오버레이 — 확대 후 손을 떼면 "보이는 영역만" 화면 크기 캔버스에 device 해상도로
// 다시 그려 얹는다(웹 PdfViewer 와 동일 원리). 전체 페이지 거대 캔버스(메모리 한계로 폴백되어
// 흐려지던 원인)를 우회 → 600dpi 원본 디테일을 고배율에서도 그대로 보여준다. 실패 시 그냥
// 안 띄워 기존 베이스 렌더가 유지되므로 절대 깨지지 않는다(점진적 향상).
const OVERLAY_DPR_CAP = 3; // 화면 크기 캔버스라 3이면 충분(메모리 안전)
const OVERLAY_MIN_SCALE = 1.05; // 이 배율 초과부터 오버레이 표시(1x 부근은 베이스로 충분)
// 제스처 멈춘 뒤 오버레이 그리기까지 대기 — 연속 터치 중엔 안 그려 터치가 안 끊기게.
const OVERLAY_SETTLE_MS = LOW_END_DEVICE ? 450 : 150;

const AUTO_ROTATE_KEY = 'hd_ws_auto_rotate';

function getPdfQualityScale(scale) {
    const value = Number.isFinite(scale) ? Math.max(1, Math.min(PINCH_MAX_SCALE, scale)) : 1;
    return PDF_ZOOM_RENDER_STEPS.find((step) => value <= step) || PINCH_MAX_SCALE;
}

const DELIVERY_LABELS = {
    CARGO: '화물/택배', QUICK: '퀵', DIRECT: '우리가 납', PICKUP: '찾으러오심', LOCAL_CARGO: '용달',
};

export default function WorksheetViewer() {
    const { orderNumber } = useParams();
    const navigate = useNavigate();
    // 매출분석에서 [지시서 크게 보기]로 왔으면 목록 말고 보던 명세서로
    const cameFrom = useLocation();
    const goList = () => (cameFrom.state?.goBack ? navigate(-1) : navigate('/m/worksheets'));
    const cameraInputRef = useRef(null);
    const galleryInputRef = useRef(null);
    const stageRef = useRef(null);
    // TransformWrapper 의 onTransformed 콜백으로 매 transform 변화 시점에 갱신 — touchstart 에서
    // ref.instance.transformState 를 직접 읽으면 라이브러리 버전에 따라 path 가 안 잡혀
    // 1 로 떨어지던 문제(확대 후 한 손가락 패닝 → 스와이프 네비로 오인) 방지.
    const currentScaleRef = useRef(1);

    // 진입 즉시 캐시된 detail(목록 페이지가 채웠거나 직전에 본 지시서) 을 사용해
    // 회사명/제목/납기 와 PDF URL 을 즉시 표시. fetchDetail 은 백그라운드에서 새로
    // 가져와 갱신(stale-while-revalidate). 진입 시 첫 렌더부터 빈 화면이 사라진다.
    const [detail, setDetail] = useState(() => peekDetail(orderNumber));
    const [detailError, setDetailError] = useState('');
    const [loadingDetail, setLoadingDetail] = useState(() => !peekDetail(orderNumber));
    const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
    const [numPages, setNumPages] = useState(0);
    const [currentPage, setCurrentPage] = useState(1);
    const [pageRatio, setPageRatio] = useState(DEFAULT_PAGE_RATIO);
    const [pdfReady, setPdfReady] = useState(false);
    const [pdfError, setPdfError] = useState('');
    const [renderAttempt, setRenderAttempt] = useState(0);
    // [회전] 켜짐이면 가로형 PDF(/Rotate=90/270 또는 MediaBox 자체가 가로) 는 90° 추가 회전해
    // 화면을 portrait 으로 채워 글자를 크게 보여준다. 사용자는 폰을 좌측으로
    // 돌려서 읽으면 자연스럽게 landscape 로 보임. 0 = 회전 없음(=PDF 자체 /Rotate 사용).
    const [pageRotation, setPageRotation] = useState(0);
    // 썸네일 플레이스홀더가 PDF 와 같은 방향으로 보이도록, 뷰어가 가로 페이지에 추가로 주는
    // +90° 만 따로 보관(0 또는 90). 썸네일은 서버에서 /Rotate 적용해 렌더되므로 이 추가분만 필요.
    const [extraRotation, setExtraRotation] = useState(0);
    // 가로 지시서 90° 자동 회전 — 기본 꺼짐(사용자 2026-12-18: 세로 거치대 태블릿·세로로 든 폰에서
    // 돌리지 않고 바로 읽게). 상단 [회전] 버튼으로 켜면 이 기기에 기억(localStorage).
    // 책상 태블릿(전체화면 켠 기기)
    const [kioskMode] = useState(() => isKioskFullscreen());
    // 태블릿(화면 짧은 변 600px+ 또는 책상 태블릿 담당) — 기기 자동회전으로 화면 전체가 돌아가니
    // [회전] 버튼 없음(2026-12-18 사용자). 휴대폰만 가로 지시서 [회전](지시서만 돌리기) 유지.
    const [tabletOrient] = useState(() => isTabletScreen() || isDeptTablet(getStoredWorker()));
    const { landscape: screenLandscape } = useScreenOrientation();
    // 가로 화면 태블릿 = 지시서 왼쪽 크게 + 오른쪽 패널(로드맵·사진·작업완료)
    const landLayout = (tabletOrient || isTabletScreen()) && screenLandscape;
    const [autoRotate, setAutoRotate] = useState(() => {
        if (tabletOrient) return false; // 태블릿은 화면이 돌아가니 지시서 자체 회전은 안 씀
        try { return localStorage.getItem(AUTO_ROTATE_KEY) === '1'; } catch { return false; }
    });
    const autoRotateRef = useRef(autoRotate);
    const [pageIsLandscape, setPageIsLandscape] = useState(false);

    // 시트 (사진 큐가 있을 때 자동으로 열림 — 사용자가 직접 토글하진 않음)
    const [sheetOpen, setSheetOpen] = useState(false);
    // PDF 한 번 탭 → 상단/하단 chrome 보임/숨김 토글. 더블탭(줌 토글)과 충돌 막으려고 280ms 디바운스.
    // 처음 진입 시엔 보이게 시작 — 작업자가 액션 버튼을 인지할 수 있도록.
    const [chromeVisible, setChromeVisible] = useState(true);
    // 하단 [사진 ▾] 메뉴 — 사진보기/사진찍기/사진선택을 한 버튼으로 묶음(사용자 2026-12-14).
    const [photoMenuOpen, setPhotoMenuOpen] = useState(false);
    // 메뉴를 닫으려고 누른 탭이 지시서 탭(위아래 바 숨기기)으로도 처리되지 않게 하는 표시.
    const photoMenuDismissRef = useRef(false);
    const stageTapTimerRef = useRef(null);
    const [worker, setWorker] = useState(() => getStoredWorker());
    const [showWorkerModal, setShowWorkerModal] = useState(false);
    const devTab = useDevTab(showWorkerModal);
    const [workerDraft, setWorkerDraft] = useState('');
    const [queued, setQueued] = useState([]);
    const [compressing, setCompressing] = useState(false);
    const [uploading, setUploading] = useState(false);
    // 나눠 올리기 진행 — { done, total } (업로드 중일 때만).
    const [uploadProgress, setUploadProgress] = useState(null);
    const [uploadResult, setUploadResult] = useState(null);
    const [uploadError, setUploadError] = useState('');
    // 작업완료 신고 — 본인이 누르면 백엔드에 workerCompletedBy/At 기록되고, 모바일 리스트에서
    // 본인뿐 아니라 같은 슬롯 동료에게서도 사라진다(claim 모델). 멱등 — 이미 완료된 건이면 200.
    const [completing, setCompleting] = useState(false);
    const [completeError, setCompleteError] = useState('');
    // 작업완료 확인 모달 — window.confirm 대신 사용. null 이면 닫힘.
    // value: 'upload' (사진 업로드 직후 자동 노출) 또는 'manual' ([작업완료] 버튼 직접 클릭).
    const [completeConfirmKind, setCompleteConfirmKind] = useState(null);
    // PDF 전환 깜빡임 완화 — 캐시 히트로 빠르게 로드되는 경우(<300ms) "PDF 불러오는 중…"
    // 텍스트가 한 프레임 깜빡 떴다 사라지는 시각적 잡음을 없앤다. 진짜 느린 경우만 텍스트 노출.
    const [showSlowLoading, setShowSlowLoading] = useState(false);
    const [pdfViewKey, setPdfViewKey] = useState(0);
    const [highQualityRender, setHighQualityRender] = useState(false);
    const [qualityScale, setQualityScale] = useState(1);
    const transformRef = useRef(null);
    // 고해상 뷰포트 오버레이용.
    const overlayCanvasRef = useRef(null);
    const pageProxyRef = useRef(null); // react-pdf 가 넘겨준 pdf.js 페이지 객체(오버레이 재렌더에 재사용)
    const finalRotationRef = useRef(0); // 베이스와 동일한 최종 회전값
    const overlayTaskRef = useRef(null); // 진행 중 render task(새 요청 시 취소)
    const overlayRafRef = useRef(0);
    const overlayDelayRef = useRef(0);
    const [overlayOn, setOverlayOn] = useState(false);

    // 업로드된 증거사진 목록 — [사진보기] 시트 + 라이트박스 + 카톡 공유에 사용.
    // orderNumber 진입 시 1회 + 업로드 직후/시트 오픈 시 재조회. 인증 없는 공개 API.
    const [evidencePhotos, setEvidencePhotos] = useState([]);
    const [photosSheetOpen, setPhotosSheetOpen] = useState(false);
    const [lightboxIndex, setLightboxIndex] = useState(null);
    const [sharing, setSharing] = useState(false);
    const [shareToast, setShareToast] = useState('');
    // 지시서 자체(현재 페이지) 카톡 공유 — 캔버스를 JPEG 로 만들어 navigator.share files API 로.
    const [sharingWorksheet, setSharingWorksheet] = useState(false);
    const [worksheetShareToast, setWorksheetShareToast] = useState('');
    // 사무실 인쇄 요청(사용자 2026-12-15) — 보내면 사무실 워처에 팝업, 누가 [인쇄하기] 누르면 알림.
    const [printSending, setPrintSending] = useState(false);
    const [printPickerOpen, setPrintPickerOpen] = useState(false);
    const [printToast, setPrintToast] = useState(null); // { kind:'info'|'ok'|'error', text, cancelFor? }
    const [, setPrintTick] = useState(0);
    const printToastTimer = useRef(null);
    const showPrintToast = useCallback((t, ms = 6000) => {
        clearTimeout(printToastTimer.current);
        setPrintToast(t);
        if (t && ms) printToastTimer.current = setTimeout(() => setPrintToast(null), ms);
    }, []);
    useEffect(() => () => clearTimeout(printToastTimer.current), []);
    useEffect(() => subscribePrintRequests((evt) => {
        setPrintTick((n) => n + 1);
        const label = evt.req?.label || evt.orderNumber;
        if (evt.type === 'printed') {
            try { navigator.vibrate?.(200); } catch { /* 진동 없는 폰 */ }
            showPrintToast({
                kind: 'ok',
                text: `🖨 '${label}' 지시서 인쇄됐어요${evt.req?.printedBy ? ` (${evt.req.printedBy})` : ''} — 사무실에서 가져가세요`,
            }, 15000);
        } else if (evt.type === 'dismissed') {
            showPrintToast({
                kind: 'error',
                text: `'${label}' 인쇄 요청을 사무실에서 거절했어요`,
            }, 10000);
        } else if (evt.type === 'canceled') {
            showPrintToast({ kind: 'info', text: `'${label}' 인쇄 요청을 취소했어요` }, 4000);
        } else if (evt.type === 'expired') {
            showPrintToast({ kind: 'error', text: `'${label}' 인쇄 요청이 하루 동안 처리되지 않아 취소됐어요` }, 8000);
        }
    }), [showPrintToast]);

    // 관리자모드(사용자 2026-12-29) — [작업완료] 대신 [명세서]: 명세서 보기 / 견적 요청 / 손글씨 견적서
    const [adminMode] = useState(() => getAdminMode(getStoredWorker()));
    const { token, logout } = useAuth();
    const [note, setNote] = useState(null);
    const [noteBusy, setNoteBusy] = useState(false);
    const [noteToast, setNoteToast] = useState(null); // { text, error? }
    const [adminLayer, setAdminLayer] = useState(null); // 'statement' | 'pad' | 'photos'
    const pdfDocRef = useRef(null);
    const padOpenRef = useRef(false); // 견적서를 쓰거나 명세서를 보는 동안 지시서를 새로 받지 않게(보던 종이가 바뀌면 안 됨)
    useEffect(() => { padOpenRef.current = !!adminLayer; }, [adminLayer]);
    const noteFailed = useCallback((err) => {
        if (err.expired) logout();
        setNoteToast({ text: err.message, error: true });
        // logout 은 렌더마다 새 함수라 뺀다
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    useEffect(() => {
        setNote(null);
        if (!adminMode || !token) return undefined;
        let alive = true;
        fetchQuoteNote(token, orderNumber).then((n) => alive && setNote(n)).catch((err) => alive && noteFailed(err));
        return () => { alive = false; };
    }, [adminMode, token, orderNumber, noteFailed]);
    useEffect(() => {
        if (!noteToast || noteToast.error) return undefined;
        const t = setTimeout(() => setNoteToast(null), 3500);
        return () => clearTimeout(t);
    }, [noteToast]);
    // 로그인 전이면 로그인부터. 열 때는 늘 최신 상태를 다시 받는다(그새 다른 사람이 쓴 견적서 위에 덮지 않게).
    const withNote = async (action) => {
        if (!token) {
            navigate('/m/login', { replace: true, state: { to: `/m/worksheets/${encodeURIComponent(orderNumber)}` } });
            return;
        }
        if (noteBusy) return;
        setNoteBusy(true);
        setNoteToast(null);
        try {
            await action(await fetchQuoteNote(token, orderNumber));
        } catch (err) {
            noteFailed(err);
        } finally {
            setNoteBusy(false);
        }
    };
    const openStatement = () => withNote((n) => {
        setNote(n);
        if (hasStatement(n) || n.images.length) setAdminLayer('statement');
        else setNoteToast({ text: '아직 홈페이지에 명세서가 없어요' });
    });
    const toggleQuoteRequest = () => withNote(async () => {
        const on = !note?.quoteRequested;
        setNote(await requestQuote(token, orderNumber, on, worker));
        setNoteToast({ text: on ? '견적을 요청했어요 · 지시서 카드에 빨간 느낌표가 떠요' : '견적 요청을 취소했어요' });
    });
    // 요청은 한 번 물어보고(사용자 2026-12-30), 취소는 바로. 로그인 전이면 로그인부터.
    const [askQuoteOpen, setAskQuoteOpen] = useState(false);
    const onQuoteRequest = () => (token && !note?.quoteRequested ? setAskQuoteOpen(true) : toggleQuoteRequest());
    const openPad = () => withNote((n) => {
        setNote(n);
        if (pdfDocRef.current) setAdminLayer('pad');
        else setNoteToast({ text: '지시서가 다 열린 다음에 눌러 주세요' });
    });
    const openQuotePhotos = () => withNote((n) => {
        setNote(n);
        setAdminLayer('photos');
    });
    const uploadQuotePhotos = async (files) => {
        setNote(await replaceQuotePhotos(token, orderNumber, { files, by: worker }));
        setNoteToast({ text: '견적서 사진을 올렸어요' });
    };
    const eraseQuote = async () => {
        setNote(await deleteQuoteDrawing(token, orderNumber));
        setNoteToast({ text: '그린 견적서를 지웠어요' });
    };
    const saveQuote = async ({ images, drawing }) => {
        setNote(await saveQuoteDrawing(token, orderNumber, { images, drawing, by: worker }));
        setNoteToast({ text: '견적서를 저장했어요' });
    };

    const requestPdfQualityForScale = useCallback((scale) => {
        const nextScale = getPdfQualityScale(scale);
        setHighQualityRender(true);
        setQualityScale((prev) => (prev === nextScale ? prev : nextScale));
    }, []);

    // 증거사진 목록 새로고침 — 진입/업로드 후/시트 열기 직전에 호출.
    const refreshEvidencePhotos = useCallback(async () => {
        if (!orderNumber) return;
        try {
            const res = await fetch(
                `${BASE_URL}/api/public/orders/${encodeURIComponent(orderNumber)}/evidence?_=${Date.now()}`,
                { cache: 'no-store' }
            );
            if (!res.ok) return;
            const data = await res.json();
            setEvidencePhotos(Array.isArray(data?.items) ? data.items : []);
        } catch {
            /* 목록은 실패해도 흐름 차단 안 함 */
        }
    }, [orderNumber]);

    useEffect(() => {
        setEvidencePhotos([]);
        refreshEvidencePhotos();
    }, [refreshEvidencePhotos]);

    const openPhotosSheet = useCallback(() => {
        refreshEvidencePhotos();
        setPhotosSheetOpen(true);
    }, [refreshEvidencePhotos]);

    const closePhotosSheet = useCallback(() => {
        setPhotosSheetOpen(false);
    }, []);

    const closeLightbox = useCallback(() => setLightboxIndex(null), []);

    // 라이트박스에서 사진을 카톡/공유 — Web Share API 우선, files 미지원이면 URL 만 공유.
    // title/text 는 일부러 넘기지 않는다 — 안드로이드 카톡 공유에서 그 텍스트가 별도 채팅 메시지로
    // 같이 전송되어 사용자가 "사진만 보내고 싶다" 는 의도를 침해하기 때문(사진만 깔끔하게 전송).
    // 둘 다 안 되면 새 탭에 띄워 사용자가 길게 눌러 저장하도록 안내.
    const shareCurrentPhoto = useCallback(async () => {
        if (lightboxIndex === null) return;
        const photo = evidencePhotos[lightboxIndex];
        if (!photo) return;
        const url = `${BASE_URL}${photo.imageUrl}`;
        setSharing(true);
        setShareToast('');
        try {
            // 1) files 지원 — 카톡 공유에서 실제 사진이 첨부됨.
            try {
                const res = await fetch(url, { cache: 'no-store' });
                if (res.ok) {
                    const blob = await res.blob();
                    const fileName = photo.originalName || 'photo.jpg';
                    const file = new File([blob], fileName, {
                        type: blob.type || photo.contentType || 'image/jpeg',
                    });
                    if (typeof navigator !== 'undefined'
                        && navigator.canShare
                        && navigator.canShare({ files: [file] })) {
                        await navigator.share({ files: [file] });
                        return;
                    }
                }
            } catch (err) {
                if (err?.name === 'AbortError') return;
            }
            // 2) URL 만 공유 — 카톡엔 링크가 가고, 받은 사람이 클릭해서 본다.
            if (typeof navigator !== 'undefined' && navigator.share) {
                try {
                    await navigator.share({ url });
                    return;
                } catch (err) {
                    if (err?.name === 'AbortError') return;
                }
            }
            // 3) 최후 폴백 — 새 탭에 띄워 길게 눌러 저장 후 직접 카톡 전송.
            window.open(url, '_blank', 'noopener');
            setShareToast('새 창에서 사진을 길게 눌러 저장한 뒤 카톡으로 보내주세요.');
        } finally {
            setSharing(false);
        }
    }, [evidencePhotos, lightboxIndex]);

    // 지시서 공유 — 현재 화면에 그려진 PDF 페이지 캔버스를 JPEG 로 변환해 카톡 공유.
    // PDF 자체를 공유하면 카톡 미리보기가 깨지거나 다운로드를 강제하는 단말이 많아 이미지 방식이 가장 호환성 좋다.
    // 캔버스가 아직 그려지지 않은 상태(초기 로딩/에러) 면 토스트로 안내.
    const shareWorksheet = useCallback(async () => {
        if (sharingWorksheet) return;
        const canvas = stageRef.current?.querySelector('.wsv-page-canvas canvas');
        if (!canvas || !pdfReady) {
            setWorksheetShareToast('지시서가 다 열린 다음에 공유해 주세요.');
            return;
        }
        setSharingWorksheet(true);
        setWorksheetShareToast('');
        try {
            const blob = await new Promise((resolve) => {
                try {
                    canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.92);
                } catch {
                    resolve(null);
                }
            });
            if (!blob) {
                setWorksheetShareToast('지시서 이미지를 만들지 못했어요.');
                return;
            }
            const safeBase = (detail?.title || orderNumber || 'worksheet')
                .replace(/[\\/:*?"<>|]/g, '_')
                .slice(0, 80);
            const suffix = numPages > 1 ? `_p${currentPage}` : '';
            const fileName = `${safeBase}${suffix}.jpg`;
            const file = new File([blob], fileName, { type: 'image/jpeg' });
            // title/text 는 의도적으로 전달하지 않음 — 안드로이드 카톡 공유에서 그 텍스트가
            // 별도 채팅 메시지로 같이 전송되어 사용자 의도("사진만 보내기") 를 침해함.
            if (typeof navigator !== 'undefined'
                && navigator.canShare
                && navigator.canShare({ files: [file] })) {
                try {
                    await navigator.share({ files: [file] });
                    return;
                } catch (err) {
                    if (err?.name === 'AbortError') return;
                    // files 공유 실패 → 폴백 단계로 이어감
                }
            }
            // 폴백 — 이미지 파일을 다운로드해 사용자가 카톡 [+]→[사진] 으로 첨부.
            const objectUrl = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = objectUrl;
            a.download = fileName;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
            setWorksheetShareToast('지시서를 사진으로 저장했어요. 카톡 [+] → [사진] 으로 전송하세요.');
        } catch (err) {
            if (err?.name !== 'AbortError') {
                setWorksheetShareToast('공유 중 오류가 발생했어요.');
            }
        } finally {
            setSharingWorksheet(false);
        }
    }, [currentPage, detail?.title, numPages, orderNumber, pdfReady, sharingWorksheet]);

    useEffect(() => () => {
        if (stageTapTimerRef.current) clearTimeout(stageTapTimerRef.current);
    }, []);

    // [사진 ▾] 메뉴가 열려 있을 때 메뉴 밖 아무 곳이나 누르면 닫는다.
    // (투명 덮개는 하단바의 backdrop-filter 때문에 하단바 크기만 덮어서 지시서 쪽 탭을 못 받았음.)
    useEffect(() => {
        if (!photoMenuOpen) return undefined;
        const onDown = (e) => {
            const t = e.target;
            if (t instanceof Element && t.closest('.wsv-photo-menu-wrap:not(.wsv-stmt-wrap)')) return;
            setPhotoMenuOpen(false);
            photoMenuDismissRef.current = true;
            // 지시서가 아닌 곳(상단바 등)을 눌러 닫았으면 표시가 남지 않게 잠시 뒤 풀어 준다.
            // (메뉴가 닫히며 이 effect 가 정리돼도 이 타이머는 그대로 돌아야 하므로 정리하지 않음)
            setTimeout(() => { photoMenuDismissRef.current = false; }, 700);
        };
        document.addEventListener('pointerdown', onDown, true);
        return () => document.removeEventListener('pointerdown', onDown, true);
    }, [photoMenuOpen]);

    // PDF 영역 한 번 탭 → 상단/하단 chrome(주문번호바, 액션바) 토글.
    // react-zoom-pan-pinch 가 패닝/핀치 중에는 click 합성을 막아주므로 여기엔 단순 탭만 들어온다.
    // 더블탭(줌 토글) 과 충돌하지 않도록 280ms 디바운스: 두 번째 탭이 빠르게 오면 단발 탭 액션은
    // 취소(=라이브러리가 doubleClick 줌으로 처리하도록 양보).
    const handleStageTap = useCallback((e) => {
        if (photoMenuDismissRef.current) {
            photoMenuDismissRef.current = false;
            return;
        }
        if (e?.target instanceof Element) {
            const t = e.target;
            if (t.closest('.wsv-pager')) return;
            if (t.closest('.wsv-back-fab')) return;
        }
        if (stageTapTimerRef.current) {
            clearTimeout(stageTapTimerRef.current);
            stageTapTimerRef.current = null;
            return;
        }
        stageTapTimerRef.current = setTimeout(() => {
            stageTapTimerRef.current = null;
            setChromeVisible((v) => !v);
        }, 280);
    }, []);

    // v4 ref 의 state 는 라이브러리가 매 프레임 동기로 갱신 — 직접 읽어 항상 최신 값.
    // currentScaleRef 는 onTransform 콜백 보조용 (둘 중 큰 값으로 보수적 판정).
    const getCurrentScale = useCallback(() => {
        const fromRef = transformRef.current?.state?.scale;
        const fromCb = currentScaleRef.current;
        return Math.max(typeof fromRef === 'number' ? fromRef : 1, fromCb || 1);
    }, []);

    // iOS PWA standalone 에서 click 이벤트가 안 발사되는 케이스를 보강.
    // touchend 시점에 액션을 즉시 트리거하고 후속 synthetic click 은 preventDefault
    // 로 막아 중복 발사 방지. 데스크톱(터치 없는 환경) 에선 평범하게 onClick 만 발사.
    const tapHandler = useCallback((action) => (e) => {
        e.preventDefault();
        action(e);
    }, []);

    // 브라우저 페이지 줌은 막고, PDF 자체만 TransformWrapper 로 확대/이동한다.
    useEffect(() => {
        const meta = document.querySelector('meta[name="viewport"]');
        if (!meta) return undefined;
        const original = meta.getAttribute('content') || '';
        meta.setAttribute(
            'content',
            'width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover'
        );
        return () => meta.setAttribute('content', original);
    }, []);

    useEffect(() => {
        const measure = () => {
            if (!stageRef.current) return;
            const rect = stageRef.current.getBoundingClientRect();
            setStageSize({
                width: Math.max(0, Math.floor(rect.width)),
                height: Math.max(0, Math.floor(rect.height)),
            });
        };
        measure();
        // 화면 회전 중엔 크기 변경이 여러 번 연달아 온다 — 멈춘 뒤 한 번만 재측정해 지시서를
        // 한 번만 다시 그린다(매번 그리면 회전 때 버벅임).
        let timer = 0;
        const settle = () => {
            clearTimeout(timer);
            timer = setTimeout(measure, 90);
        };
        const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(settle) : null;
        if (observer && stageRef.current) observer.observe(stageRef.current);
        window.addEventListener('resize', settle);
        window.addEventListener('orientationchange', settle);
        return () => {
            clearTimeout(timer);
            observer?.disconnect();
            window.removeEventListener('resize', settle);
            window.removeEventListener('orientationchange', settle);
        };
    }, []);

    // 주문 상세 — 캐시버스터(_) + cache:'no-store' 로 워처가 방금 저장한 worksheetChangeNote
    // 등이 모바일/CDN 캐시 때문에 옛 값으로 보이는 문제 방지. 백→포(visibilitychange) /
    // 창 포커스 복귀에도 재조회 — 작업자가 뷰어를 띄워둔 상태에서 워처가 업데이트해도 곧 갱신.
    // ★ 진입 시: peekDetail() 로 채워둔 캐시가 있으면 initialState 가 이미 채워졌으므로
    //   fetch 는 백그라운드 갱신만 수행 — loading UI 는 안 보이고 사용자는 즉시 화면을 본다.
    useEffect(() => {
        if (!orderNumber) return;
        let alive = true;
        const aliveCheck = () => alive;
        // initial 의미 — 첫 화면이 비어있을 때만 loading/error 를 UI 에 표시(true).
        // 캐시로 이미 채워져 있으면 false → 조용히 백그라운드 갱신.
        const cachedDetail = peekDetail(orderNumber);
        const hadCachedDetail = !!cachedDetail;
        const canOpenFromCache = !!cachedDetail?.worksheetPdfUrl;

        const fetchDetail = async ({ initial = false } = {}) => {
            if (padOpenRef.current) return;
            if (initial && !hadCachedDetail) setLoadingDetail(true);
            try {
                const res = await fetch(
                    `${BASE_URL}/api/public/worksheets/${encodeURIComponent(orderNumber)}?_=${Date.now()}`,
                    { cache: 'no-store' },
                );
                if (!res.ok) {
                    const body = await res.json().catch(() => ({}));
                    throw new Error(body.message || '지시서 정보를 가져오지 못했습니다.');
                }
                const data = await res.json();
                if (!aliveCheck() || padOpenRef.current) return;
                rememberDetail(orderNumber, data);
                setDetail(data);
                setDetailError('');
            } catch (err) {
                if (!aliveCheck()) return;
                // 캐시 데이터로 화면이 이미 차있으면 굳이 에러를 띄워 사용자 흐름을 끊지 않는다.
                if (initial && !hadCachedDetail) setDetailError(err.message || '오류가 발생했습니다.');
            } finally {
                if (initial && !hadCachedDetail && aliveCheck()) setLoadingDetail(false);
            }
        };

        const refreshTimer = canOpenFromCache
            ? setTimeout(() => fetchDetail(), 1500)
            : null;
        if (!canOpenFromCache) fetchDetail({ initial: true });

        const onVisible = () => {
            if (document.visibilityState === 'visible') fetchDetail();
        };
        const onFocus = () => fetchDetail();
        document.addEventListener('visibilitychange', onVisible);
        window.addEventListener('focus', onFocus);
        window.addEventListener('hd-qr-scan', onFocus); // 책상 태블릿 — QR 기계로 찍힘

        return () => {
            alive = false;
            if (refreshTimer) clearTimeout(refreshTimer);
            document.removeEventListener('visibilitychange', onVisible);
            window.removeEventListener('focus', onFocus);
            window.removeEventListener('hd-qr-scan', onFocus);
        };
    }, [orderNumber]);

    // orderNumber 가 바뀌면(스와이프) detail 을 새 캐시로 교체. 새 orderNumber 에 캐시가
    // 있으면 즉시, 없으면 잠시 null → fetchDetail 이 채움.
    useEffect(() => {
        const cached = peekDetail(orderNumber);
        if (cached) {
            setDetail(cached);
            setLoadingDetail(false);
            setDetailError('');
        } else {
            setDetail(null);
            setLoadingDetail(true);
        }
    }, [orderNumber]);

    // 미리보기 URL revoke
    useEffect(() => () => {
        queued.forEach((q) => URL.revokeObjectURL(q.previewUrl));
    }, [queued]);

    const pdfFile = useMemo(() => {
        if (!detail?.worksheetPdfUrl || !orderNumber) return null;
        const version = detail.worksheetUpdatedAt || detail.worksheetPdfUrl;
        return {
            url: `${BASE_URL}/api/public/worksheets/${encodeURIComponent(orderNumber)}/pdf?v=${encodeURIComponent(version)}`,
        };
    }, [detail?.worksheetPdfUrl, detail?.worksheetUpdatedAt, orderNumber]);

    useEffect(() => {
        setHighQualityRender(false);
        setQualityScale(1);
    }, [pdfFile?.url]);

    // Document 에 넘길 file 객체 — 바이트가 있으면 data 모드, 없거나 실패면 url 폴백.
    // pdf.js 는 data 의 ArrayBuffer 를 worker 로 transfer 하면서 detach 하므로,
    // 매번 .slice() 로 새 사본을 만들어 넘긴다(원본 캐시 항상 무사).
    const pdfFileForDoc = pdfFile;

    const pdfOptions = useMemo(() => ({
        canvasMaxAreaInBytes: PDF_JS_MAX_IMAGE_BYTES,
        disableFontFace: false,
        disableAutoFetch: true,
        disableStream: false,
        isOffscreenCanvasSupported: true,
        rangeChunkSize: 512 * 1024,
        useSystemFonts: true,
    }), []);

    useEffect(() => {
        setNumPages(0);
        setCurrentPage(1);
        setPageRatio(DEFAULT_PAGE_RATIO);
        setPdfReady(false);
        setPdfError('');
        pdfDocRef.current = null;
        setPdfViewKey((key) => key + 1);
        setRenderAttempt(0);
        setPageRotation(0);
        setExtraRotation(0);
    }, [detail?.worksheetPdfUrl]);

    // 빠른 캐시 히트 전환에선 로딩 텍스트를 표시하지 않음(깜빡임 제거). 300ms 넘게 걸리면 그제야 노출.
    useEffect(() => {
        if (pdfReady) {
            setShowSlowLoading(false);
            return undefined;
        }
        setShowSlowLoading(false);
        const t = setTimeout(() => setShowSlowLoading(true), 300);
        return () => clearTimeout(t);
    }, [pdfReady, detail?.worksheetPdfUrl]);

    const pageWidth = useMemo(() => {
        if (!stageSize.width || !stageSize.height) return 0;
        const padding = 16;
        const maxWidth = Math.max(260, stageSize.width - padding);
        const maxHeight = Math.max(260, stageSize.height - padding);
        return Math.floor(Math.min(maxWidth, maxHeight * pageRatio));
    }, [pageRatio, stageSize.height, stageSize.width]);

    // PDF 가 처음 그려진 후라도 stage 크기/페이지 비율/페이지 폭이 비동기로 늦게 도착하면
    // 라이브러리의 transform 좌표가 옛 크기 기준에 머물러 한쪽으로 치우친 채 보일 수 있다.
    // (모바일 회전, 화면 가상키보드 닫힘, onPageLoad 의 pageRatio 후속 갱신 등)
    // 사용자가 줌/이동을 하지 않은 상태(스케일 ≈ 1)일 때만 자동 가운데 재정렬 — 사용자가
    // 일부러 확대/패닝해둔 상태를 가로채지 않도록.
    useEffect(() => {
        if (!pdfReady || !pageWidth) return;
        const t = setTimeout(() => {
            const api = transformRef.current;
            if (!api) return;
            // getCurrentScale() 사용 — api.instance?.transformState?.scale 직접 읽기는
            // 라이브러리 버전에 따라 path 가 안 잡혀 undefined → 1 로 떨어질 수 있다(위 getCurrentScale
            // 주석 참고). 그 버그 때문에 사용자가 확대+패닝해둔 상태에서 모바일 주소창 표시/숨김 등으로
            // stageSize 가 미세하게 바뀔 때마다(터치 제스처 도중에도 발생) 이 effect 가 재실행되며
            // "확대 안 한 상태"로 오판 → resetTransform+centerView 로 화면 중앙까지 스냅되어 버리고,
            // 사용자는 그 상태에서 패닝이 다시 시작되는 것처럼 보였다. currentScaleRef 도 함께 보는
            // getCurrentScale() 로 바꿔 실제 확대 상태를 안정적으로 판정한다.
            if (getCurrentScale() > 1.05) return;
            api.resetTransform?.(0);
            api.centerView?.(1, 0);
        }, 60);
        return () => clearTimeout(t);
    }, [pdfReady, pageWidth, stageSize.width, stageSize.height, getCurrentScale]);

    const pdfDevicePixelRatio = useMemo(() => {
        const deviceDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
        const pageHeight = pageRatio > 0 ? pageWidth / pageRatio : 0;
        const cssPixels = pageWidth > 0 && pageHeight > 0 ? pageWidth * pageHeight : 0;
        const areaLimitedDpr = cssPixels > 0
            ? Math.sqrt(PDF_MAX_CANVAS_PIXELS / cssPixels)
            : PDF_MAX_DPR;
        const minDpr = highQualityRender ? PDF_DETAIL_DPR : PDF_FAST_DPR;
        const cap = Math.max(minDpr, Math.min(PDF_MAX_DPR, areaLimitedDpr));

        // Render only for the zoom tier the user actually reached. This keeps
        // the first high-quality pass light, then sharpens further after zoom.
        const targetScale = highQualityRender ? qualityScale : 1;
        const ideal = Math.min(cap, Math.max(minDpr, deviceDpr * targetScale * PDF_OVERSAMPLE));

        // 렌더 실패 회차마다 fallback factor 를 곱해 단계적으로 낮춘다.
        const factor = PDF_RENDER_FALLBACK_FACTORS[
            Math.min(renderAttempt, PDF_RENDER_FALLBACK_FACTORS.length - 1)
        ];
        // Pinch zoom needs a real minimum DPR; below this, text gets visibly soft.
        return Math.max(minDpr, ideal * factor);
    }, [highQualityRender, pageRatio, pageWidth, qualityScale, renderAttempt]);

    const onDocLoad = useCallback((pdf) => {
        const { numPages: n } = pdf;
        pdfDocRef.current = pdf;
        setNumPages(n);
        setCurrentPage((page) => Math.min(Math.max(1, page), n || 1));
        setPdfError('');
    }, []);

    const onDocError = useCallback((err) => {
        setPdfError(err?.message || 'PDF 를 표시할 수 없습니다.');
    }, []);

    // 페이지 방향 결정 — onPageLoad 와 [회전] 버튼이 같이 쓴다.
    const applyPageRotation = useCallback((page, rotate) => {
        if (!page) return;
        // page.rotate = PDF 자체 /Rotate 값. getViewport({scale:1}) 인자 생략 시
        // 이 값을 적용한 dim 을 돌려준다 (즉 사용자가 보는 자연 방향 기준).
        const naturalRotation = (page?.rotate ?? 0) % 360;
        const naturalVp = page.getViewport({ scale: 1 });
        if (!naturalVp?.width || !naturalVp?.height) return;
        const isLandscape = naturalVp.width > naturalVp.height;
        setPageIsLandscape(isLandscape);

        // 자동 회전 켜짐 + 가로면 +90° 추가 — 스크린엔 portrait 으로 채워지고 사용자가 폰을
        // 좌측으로 90° 기울이면 콘텐츠가 정방향으로 읽힌다. 꺼짐(기본)이면 가로 그대로 폭에 맞춤.
        const turn = rotate && isLandscape;
        const finalRotation = turn
            ? (naturalRotation + 90) % 360
            : naturalRotation;

        finalRotationRef.current = finalRotation;
        setPageRotation((prev) => (prev === finalRotation ? prev : finalRotation));
        // 썸네일 플레이스홀더에 줄 추가 회전 — 돌릴 때만 +90°.
        setExtraRotation(turn ? 90 : 0);

        // 비율은 우리가 실제 그릴 회전 기준으로 — landscape 를 추가 회전해
        // portrait 가 됐으면 그 portrait 의 width/height 로 계산해야 stage fit 이 맞다.
        const finalVp = page.getViewport({ scale: 1, rotation: finalRotation });
        const nextRatio = finalVp.width / finalVp.height;
        setPageRatio((currentRatio) => (
            Math.abs(currentRatio - nextRatio) > 0.001 ? nextRatio : currentRatio
        ));
    }, []);

    const onPageLoad = useCallback((page) => {
        // 오버레이 재렌더에 같은 페이지 객체를 재사용. 페이지가 바뀌면 오버레이는 숨겼다 다음 settle 에 재렌더.
        pageProxyRef.current = page;
        setOverlayOn(false);
        applyPageRotation(page, autoRotateRef.current);
    }, [applyPageRotation]);

    // [회전] 버튼 — 가로 지시서 자동 회전 켜기/끄기. 이 기기에 기억하고 지금 페이지에 바로 적용.
    const toggleAutoRotate = useCallback(() => {
        const next = !autoRotateRef.current;
        autoRotateRef.current = next;
        setAutoRotate(next);
        try { localStorage.setItem(AUTO_ROTATE_KEY, next ? '1' : '0'); } catch { /* noop */ }
        setOverlayOn(false);
        setQualityScale(1);
        applyPageRotation(pageProxyRef.current, next);
        // 확대해 둔 상태였어도 새 방향은 전체 보기로 시작.
        requestAnimationFrame(() => {
            const api = transformRef.current;
            api?.resetTransform?.(0);
            api?.centerView?.(1, 0);
        });
    }, [applyPageRotation]);

    // 캔버스 할당 실패/메모리 부족 등 렌더 단계 실패 — 다음 회차에 더 낮은 DPR 로
    // 자동 재시도. 마지막 폴백 단계까지 가도 안 되면 거기서 멈추고 그대로 둔다(무한루프 차단).
    const onPageRenderError = useCallback((err) => {
        if (typeof console !== 'undefined') {
            // eslint-disable-next-line no-console
            console.warn('[worksheet pdf render]', err?.message || err);
        }
        setRenderAttempt((a) => (
            a < PDF_RENDER_FALLBACK_FACTORS.length - 1 ? a + 1 : a
        ));
    }, []);

    // 보이는 영역만 device 해상도로 다시 그려 오버레이에 얹는다. 베이스 캔버스의 실제 화면 위치
    // (getBoundingClientRect)를 읽어 정확히 정렬 — 라이브러리 transform 좌표계에 의존하지 않는다.
    const renderDetailOverlay = useCallback(() => {
        const page = pageProxyRef.current;
        const cv = overlayCanvasRef.current;
        const stage = stageRef.current;
        if (!page || !cv || !stage) return;
        const baseCanvas = stage.querySelector('.wsv-page-canvas canvas');
        if (!baseCanvas) return;
        const vpRect = cv.getBoundingClientRect(); // 오버레이(=stage) 화면 박스
        const pgRect = baseCanvas.getBoundingClientRect(); // 현재 확대/이동된 페이지 화면 박스
        if (!vpRect.width || !pgRect.width) return;

        const dpr = Math.min(window.devicePixelRatio || 1, OVERLAY_DPR_CAP);
        const bw = Math.round(vpRect.width * dpr);
        const bh = Math.round(vpRect.height * dpr);
        if (cv.width !== bw) cv.width = bw;
        if (cv.height !== bh) cv.height = bh;

        const rot = finalRotationRef.current;
        const natural = page.getViewport({ scale: 1, rotation: rot });
        if (!natural.width) return;
        // 페이지 전체가 화면에서 pgRect.width 만큼 보이도록 하는 pt→device 배율.
        const renderScale = (pgRect.width / natural.width) * dpr;
        const viewport = page.getViewport({ scale: renderScale, rotation: rot });
        const tx = (pgRect.left - vpRect.left) * dpr; // 페이지 좌상단을 오버레이 안 좌표로
        const ty = (pgRect.top - vpRect.top) * dpr;

        const ctx = cv.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, bw, bh); // 페이지 밖은 투명 → 베이스/배경이 비침

        if (overlayTaskRef.current) {
            try { overlayTaskRef.current.cancel(); } catch { /* noop */ }
            overlayTaskRef.current = null;
        }
        // pdf.js 는 그리기 전에 캔버스 '전체'를 흰색으로 칠한다(beginDrawing) — 오버레이는 화면 크기라
        // 확대 후 손을 떼면 페이지 밖까지 하얗게 덮였다(사용자 2026-12-18). 종이 자리만 직접 흰색으로
        // 칠하고 pdf.js 배경은 투명으로 → 페이지 밖은 그대로 검정 배경.
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(tx, ty, viewport.width, viewport.height);
        try {
            const task = page.render({
                canvasContext: ctx,
                viewport,
                transform: [1, 0, 0, 1, tx, ty],
                background: 'rgba(0, 0, 0, 0)',
            });
            overlayTaskRef.current = task;
            task.promise.then(
                () => { overlayTaskRef.current = null; setOverlayOn(true); },
                () => { /* 취소/실패 — 베이스 렌더가 그대로 유지됨 */ },
            );
        } catch {
            /* 베이스 유지 */
        }
    }, []);

    // 제스처가 멈춘 뒤 잠깐 기다렸다가(연속 터치면 안 그림) 레이아웃이 확정되도록 rAF 후 렌더.
    // 저사양 기기는 더 오래 기다림 — 연달아 끌 때마다 그리기가 시작돼 터치와 겹치며 버벅이던 것(사용자 2026-12-18).
    const cancelOverlay = useCallback(() => {
        if (overlayDelayRef.current) { clearTimeout(overlayDelayRef.current); overlayDelayRef.current = 0; }
        if (overlayRafRef.current) { cancelAnimationFrame(overlayRafRef.current); overlayRafRef.current = 0; }
        if (overlayTaskRef.current) {
            try { overlayTaskRef.current.cancel(); } catch { /* noop */ }
            overlayTaskRef.current = null;
        }
        setOverlayOn(false);
    }, []);

    // 화면이 가로↔세로로 바뀌면 확대·고해상 덧그림은 버리고 새 방향 전체 보기로(재측정이 끝난 뒤).
    const firstOrientRef = useRef(true);
    useEffect(() => {
        if (firstOrientRef.current) { firstOrientRef.current = false; return undefined; }
        cancelOverlay();
        currentScaleRef.current = 1;
        const t = setTimeout(() => {
            const api = transformRef.current;
            api?.resetTransform?.(0);
            api?.centerView?.(1, 0);
        }, 160);
        return () => clearTimeout(t);
    }, [screenLandscape, cancelOverlay]);

    const scheduleOverlay = useCallback(() => {
        if (overlayDelayRef.current) clearTimeout(overlayDelayRef.current);
        if (overlayRafRef.current) cancelAnimationFrame(overlayRafRef.current);
        overlayDelayRef.current = setTimeout(() => {
            overlayDelayRef.current = 0;
            overlayRafRef.current = requestAnimationFrame(() => {
                overlayRafRef.current = 0;
                renderDetailOverlay();
            });
        }, OVERLAY_SETTLE_MS);
    }, [renderDetailOverlay]);

    useEffect(() => () => {
        if (overlayDelayRef.current) clearTimeout(overlayDelayRef.current);
        if (overlayRafRef.current) cancelAnimationFrame(overlayRafRef.current);
        if (overlayTaskRef.current) {
            try { overlayTaskRef.current.cancel(); } catch { /* noop */ }
        }
    }, []);

    const handlePickFiles = async (e) => {
        const files = Array.from(e.target.files || []);
        if (!files.length) return;
        setCompressing(true);
        setUploadResult(null);
        setUploadError('');
        const processed = [];
        for (const file of files) {
            let f = file;
            try { f = await compressImage(file); } catch { f = file; }
            processed.push({ file: f, previewUrl: URL.createObjectURL(f) });
            // 여러 장 연속 처리 시 직전 캔버스/버퍼가 GC 될 틈을 준다 — 안드로이드 메모리 압박 완화.
            await new Promise((r) => setTimeout(r, 0));
        }
        setQueued((prev) => [...prev, ...processed]);
        setSheetOpen(true);
        setCompressing(false);
        if (e.target) e.target.value = '';
    };

    const removeQueued = (idx) => {
        setQueued((prev) => {
            const next = [...prev];
            const [removed] = next.splice(idx, 1);
            if (removed) URL.revokeObjectURL(removed.previewUrl);
            return next;
        });
    };

    const triggerCamera = () => {
        if (compressing || uploading) return;
        if (!worker) {
            setWorkerDraft('');
            setShowWorkerModal(true);
            return;
        }
        cameraInputRef.current?.click();
    };

    const triggerGallery = () => {
        if (compressing || uploading) return;
        if (!worker) {
            setWorkerDraft('');
            setShowWorkerModal(true);
            return;
        }
        galleryInputRef.current?.click();
    };

    const handleUpload = async () => {
        if (!queued.length || uploading) return;
        if (!worker) {
            setWorkerDraft('');
            setShowWorkerModal(true);
            return;
        }
        setUploading(true);
        setUploadError('');
        setUploadResult(null);
        // 여러 장을 한 번에 보내면 서버가 R2 저장·썸네일을 한 장씩 처리하는 동안 요청이 길어져
        // 10장 넘게 올리면 실패했다(사용자 2026-12-14) → 안전하게 몇 장씩 나눠 차례로 올린다.
        // 한 묶음이 실패하면 한 번 더 시도, 그래도 실패한 사진은 목록에 남겨 다시 올릴 수 있게.
        const BATCH = 3;
        const items = [...queued];
        const failed = [];
        let uploadedCount = 0;
        let lastError = '';
        setUploadProgress({ done: 0, total: items.length });
        const sendBatch = async (batch) => {
            const fd = new FormData();
            // 백엔드 evidence API 의 'department' 필드명은 그대로(uploadedDepartment 컬럼) — 의미만
            // "업로더 식별자" 로 확장돼 직원 이름이 들어간다. 관리자 모달의 표시 라벨은 동일하게 잘 동작.
            fd.append('department', worker);
            batch.forEach((q) => fd.append('files', q.file, q.file.name));
            const res = await fetch(
                `${BASE_URL}/api/public/orders/${encodeURIComponent(orderNumber)}/evidence`,
                { method: 'POST', body: fd }
            );
            if (!res.ok) {
                const body = await res.json().catch(() => ({}));
                throw new Error(body.message || '업로드에 실패했습니다.');
            }
            const body = await res.json().catch(() => ({}));
            return typeof body.count === 'number' ? body.count : batch.length;
        };
        for (let i = 0; i < items.length; i += BATCH) {
            const batch = items.slice(i, i + BATCH);
            let ok = false;
            for (let attempt = 0; attempt < 2 && !ok; attempt += 1) {
                try {
                    uploadedCount += await sendBatch(batch);
                    ok = true;
                } catch (err) {
                    lastError = err.message || '업로드 중 오류';
                    if (attempt === 0) await new Promise((r) => setTimeout(r, 1200));
                }
            }
            if (ok) batch.forEach((q) => URL.revokeObjectURL(q.previewUrl));
            else failed.push(...batch);
            setUploadProgress({ done: Math.min(i + BATCH, items.length), total: items.length });
        }
        setQueued(failed);
        setUploadProgress(null);
        setUploading(false);
        if (uploadedCount > 0) {
            setUploadResult({ count: uploadedCount });
            // 사진보기 시트의 카운트/그리드를 즉시 최신 상태로.
            refreshEvidencePhotos();
        }
        if (failed.length > 0) {
            setUploadError(`${failed.length}장은 올리지 못했어요. [업로드]를 다시 눌러 주세요. (${lastError})`);
            return;
        }
        // 업로드 직후 작업완료 흐름 — 따로 다시 [작업완료] 누르지 않아도 한 번에 끝나도록.
        // 본인이 이미 완료했거나 직원 미설정이거나 이미 마감된(완료작업건) 건이면 묻지 않는다.
        if (!adminMode && !completedByMe && !completedByQr && worker && !isArchived) {
            setCompleteConfirmKind('upload');
        }
    };

    // [인쇄] — 장수 고르는 창 먼저(사용자 2026-12-15). 대기 중이면 장수 바꾸기·요청 취소.
    const handlePrintRequest = () => {
        if (printSending || !orderNumber) return;
        setPrintPickerOpen(true);
    };
    const sendPrint = async (copies) => {
        setPrintPickerOpen(false);
        if (printSending || !orderNumber) return;
        setPrintSending(true);
        try {
            const r = await sendPrintRequest(orderNumber, {
                requester: worker || '',
                source: 'MOBILE',
                copies,
                label: detail?.companyName || detail?.title || orderNumber,
            });
            showPrintToast({
                kind: 'info',
                text: r.alreadyPending
                    ? `${r.copies}장으로 바꿨어요 · 사무실에서 [인쇄하기]를 누르면 나와요`
                    : `사무실에 ${r.copies}장 인쇄 요청을 보냈어요 · 인쇄되면 알려드릴게요`,
                cancelFor: orderNumber,
            }, 8000);
        } catch (err) {
            showPrintToast({ kind: 'error', text: err.message || '인쇄 요청을 보내지 못했습니다.' }, 8000);
        } finally {
            setPrintSending(false);
        }
    };
    const handlePrintCancel = async (on) => {
        try {
            const ok = await cancelPrintRequest(on);
            if (!ok) showPrintToast({ kind: 'info', text: '이미 사무실에서 인쇄했어요' }, 5000);
        } catch (err) {
            showPrintToast({ kind: 'error', text: err.message || '취소하지 못했습니다.' }, 6000);
        }
    };
    const printPending = getTrackedPrintRequest(orderNumber)?.status === 'PENDING';

    // [작업완료] — 본인 작업이 끝났음을 신고. 성공해도 이 지시서에 그대로 머물고 버튼만 '완료됨'.
    // confirm 다이얼로그는 호출 측(CompletionConfirmModal) 에서 처리한다.
    const handleWorkerComplete = async () => {
        if (completing) return;
        if (!worker) {
            setWorkerDraft('');
            setShowWorkerModal(true);
            return;
        }
        setCompleting(true);
        setCompleteError('');
        try {
            const res = await fetch(
                `${BASE_URL}/api/public/worksheets/${encodeURIComponent(orderNumber)}/worker-complete`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ worker }),
                }
            );
            if (!res.ok) {
                const body = await res.json().catch(() => ({}));
                throw new Error(body.message || '작업완료 신고에 실패했습니다.');
            }
            // 완료해도 그 지시서에 그대로 머문다(사용자 2026-12-14) — 예전엔 다음 지시서로 자동 이동했다.
            // 버튼은 바로 '완료됨'으로 바뀌도록 화면의 완료 기록만 먼저 채운다(목록은 다음 갱신 때 반영).
            const completedAt = new Date().toISOString();
            setDetail((d) => (d ? {
                ...d,
                workerCompletions: [
                    ...(Array.isArray(d.workerCompletions) ? d.workerCompletions.filter((c) => c.worker !== worker) : []),
                    { worker, completedAt },
                ],
            } : d));
        } catch (err) {
            setCompleteError(err.message || '작업완료 처리 중 오류');
        } finally {
            setCompleting(false);
        }
    };

    // [완료됨] 다시 누르기 → 완료취소(사용자 2026-12-15). 사무실 워처에 '완료 취소' 알림이 감.
    const handleWorkerUncomplete = async () => {
        if (completing || !worker) return;
        setCompleting(true);
        setCompleteError('');
        try {
            const res = await fetch(
                `${BASE_URL}/api/public/worksheets/${encodeURIComponent(orderNumber)}/worker-uncomplete`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ worker }),
                }
            );
            if (!res.ok) {
                const body = await res.json().catch(() => ({}));
                throw new Error(body.message || '완료 취소에 실패했습니다.');
            }
            setDetail((d) => (d ? {
                ...d,
                workerCompletions: Array.isArray(d.workerCompletions)
                    ? d.workerCompletions.filter((c) => c.worker !== worker)
                    : [],
            } : d));
        } catch (err) {
            setCompleteError(err.message || '완료 취소 중 오류');
        } finally {
            setCompleting(false);
        }
    };

    const submitWorker = () => {
        const v = (workerDraft || '').trim();
        if (!v) return;
        setWorker(v);
        setStoredWorker(v);
        setShowWorkerModal(false);
    };
    const openChangeWorker = () => {
        setWorkerDraft(worker || '');
        setShowWorkerModal(true);
    };

    const totalSize = useMemo(
        () => queued.reduce((s, q) => s + (q.file?.size || 0), 0),
        [queued]
    );

    // 본인이 이미 [작업완료] 누른 건 — 액션바의 작업완료 버튼을 회색 "완료됨" 으로 비활성.
    const completedByMe = !!worker
        && Array.isArray(detail?.workerCompletions)
        && detail.workerCompletions.some((c) => c.worker === worker);
    // QR 기계로 끝난 건(본인이 누른 기록은 없음) — '완료됨'으로 보이되 취소 버튼은 없음.
    const completedByQr = !completedByMe && completedViaQr(detail?.workerCompletions, worker);
    // 발주관리 [작업완료] 탭으로 이동된 건(=마감). 모바일 [완료작업건] 탭에서 진입한 경우 등.
    // worker-complete 흐름(자동/수동) 자체를 차단해 이미 끝난 작업을 다시 누르는 사고를 막는다.
    const isArchived = !!detail?.deletedAt || detail?.status === 'COMPLETED';

    // 진행도 줄(부서 칩) 있으면 지시서 영역을 그만큼 위로 — 하단 바가 지시서를 가리지 않게
    const hasProgress = !!detail && !isArchived && stepsOf(detail).length > 0;

    return (
        <div className={`wsv-page${hasProgress ? ' wsv-has-progress' : ''}${kioskMode ? ' wsv-kiosk' : ''}${tabletOrient ? ' wsv-tablet' : ''}${landLayout ? ' wsv-land' : ''}${adminMode ? ' wsv-admin' : ''}`}>
            <header className={`wsv-topbar${chromeVisible ? '' : ' wsv-topbar-hidden'}`}>
                {/* Link + onClick 조합:
                    - PWA standalone 에서 평범한 <a href> 는 외부 사파리로 빠져나가는 케이스가
                      있어 React Router 의 SPA 내비게이션(pushState) 으로 처리해야 PWA 안에서
                      목록으로 이동.
                    - onClick 으로 navigate() 명시 호출 + Link 의 anchor href 가 fallback. */}
                <Link
                    to="/m/worksheets"
                    onClick={(e) => {
                        e.preventDefault();
                        goList();
                    }}
                    onTouchEnd={tapHandler(() => goList())}
                    className="wsv-back"
                    aria-label="목록으로"
                >
                    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M16.5 10H3.5M8.5 4.5L3 10l5.5 5.5" />
                    </svg>
                    <span className="wsv-back-text">목록으로</span>
                </Link>
                <div className="wsv-topbar-text">
                    <div className="wsv-topbar-company">
                        {detail?.companyName || (loadingDetail ? '…' : '거래처 미상')}
                    </div>
                    <div className="wsv-topbar-title">
                        {detail?.title || orderNumber}
                    </div>
                </div>
                {detail?.dueDate && (
                    <div className="wsv-topbar-due">
                        납기 {detail.dueDate.slice(5).replace('-', '/')}
                        {detail.dueTime ? ` ${detail.dueTime}` : ''}
                    </div>
                )}
                <button
                    type="button"
                    className={`wsv-topbar-print${printPending ? ' is-pending' : ''}`}
                    onClick={handlePrintRequest}
                    onTouchEnd={tapHandler(handlePrintRequest)}
                    disabled={printSending || (!detail?.worksheetPdfUrl && !loadingDetail)}
                    aria-label={printPending ? '사무실 인쇄 요청됨' : '사무실에 인쇄 요청'}
                    title={printPending ? '인쇄 요청됨 — 사무실에서 누르면 나와요' : '사무실 프린터로 1장 인쇄 요청'}
                >
                    {printSending ? (
                        <span className="wsv-topbar-share-spinner" aria-hidden="true" />
                    ) : (
                        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M6 7V3h8v4" />
                            <rect x="2.5" y="7" width="15" height="7" rx="1.5" />
                            <path d="M6 12h8v5H6z" />
                        </svg>
                    )}
                    {printPending && <span className="wsv-topbar-print-dot" aria-hidden="true" />}
                </button>
                <button
                    type="button"
                    className="wsv-topbar-share"
                    onClick={shareWorksheet}
                    onTouchEnd={tapHandler(shareWorksheet)}
                    disabled={sharingWorksheet || !pdfReady}
                    aria-label="지시서 공유"
                >
                    {sharingWorksheet ? (
                        <span className="wsv-topbar-share-spinner" aria-hidden="true" />
                    ) : (
                        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <circle cx="5" cy="10" r="2.2" />
                            <circle cx="15" cy="5" r="2.2" />
                            <circle cx="15" cy="15" r="2.2" />
                            <path d="M7 9l6-3M7 11l6 3" />
                        </svg>
                    )}
                </button>
            </header>

            {/* stage onClick — PDF 영역 한 번 탭 → 상단/하단 chrome 보임/숨김 토글.
                줌인 상태(scale > 1)에선 라이브러리 패닝과 충돌하지 않도록 가로채지 않음. */}
            <div
                className="wsv-stage"
                ref={stageRef}
                onClick={handleStageTap}
            >
                {loadingDetail && <div className="wsv-msg">불러오는 중…</div>}
                {!loadingDetail && detailError && <div className="wsv-msg error">{detailError}</div>}
                {!loadingDetail && !detailError && !pdfFile && (
                    <div className="wsv-msg">PDF 가 아직 등록되지 않았습니다.</div>
                )}
                {pdfFile && pageWidth > 0 && !pdfError && !pdfReady && showSlowLoading && (
                    <div className="wsv-msg wsv-pdf-loading">PDF 불러오는 중…</div>
                )}
                {/* 즉시 표시 — 목록에서 이미 받아둔 720px 썸네일을 PDF 가 그려질 때까지 깔아둔다.
                    벡터 원본은 폰에서 렌더에 잠깐 걸리므로, 빈 화면 대신 흐릿한 지시서를 먼저 보여주고
                    선명한 벡터가 준비되면(pdfReady) 페이드아웃. PDF 와 같은 박스·방향으로 정렬. */}
                {pdfFile && pageWidth > 0 && !pdfError && detail?.worksheetThumbnailUrl && (
                    <div
                        className={`wsv-thumb-ph${pdfReady ? ' is-ready' : ''}`}
                        style={{ width: pageWidth, height: pageRatio > 0 ? pageWidth / pageRatio : pageWidth }}
                        aria-hidden="true"
                    >
                        <img
                            src={detail.worksheetThumbnailUrl}
                            alt=""
                            className="wsv-thumb-ph-img"
                            style={extraRotation
                                ? {
                                    width: pageRatio > 0 ? pageWidth / pageRatio : pageWidth,
                                    height: pageWidth,
                                    transform: 'translate(-50%, -50%) rotate(90deg)',
                                }
                                : {
                                    width: pageWidth,
                                    height: pageRatio > 0 ? pageWidth / pageRatio : pageWidth,
                                    transform: 'translate(-50%, -50%)',
                                }}
                        />
                    </div>
                )}
                {pdfFile && pageWidth > 0 && (
                  <>
                    <TransformWrapper
                        key={`pdf-view-${pdfViewKey}`}
                        ref={transformRef}
                        initialScale={1}
                        minScale={1}
                        maxScale={PINCH_MAX_SCALE}
                        centerOnInit
                        centerZoomedOut
                        // 확대 시 지시서 가장자리를 화면 중앙까지 끌어다 볼 수 있도록 패닝 한계 해제.
                        // 그래도 minScale=1 + centerZoomedOut=true 라 손을 떼고 1x 로 돌아가면
                        // 라이브러리가 자동으로 가운데로 스냅 — 축소했을 땐 기존대로 PDF 만큼만 표시.
                        limitToBounds={false}
                        // limitToBounds 는 드래그 "도중"의 클램프만 끈다 — 라이브러리는 그와 별개로
                        // panning 종료 시 autoAlignment(기본 sizeX/sizeY=100) 로 지시서 쪽으로 다시
                        // 스냅시킨다. 그래서 확대 후 지시서 밖으로 드래그하면 손을 뗄 때 "툭" 튕겨
                        // 돌아갔음. 자유 패닝이 의도이므로 이 스냅도 꺼야 한다.
                        autoAlignment={{ disabled: true }}
                        // 더블탭 확대/축소 끔(사용자 2026-12-18) — 확대·축소는 두 손가락으로만.
                        doubleClick={{ disabled: true }}
                        onTransform={(_, state) => {
                            // v4 콜백명은 onTransform (onTransformed 아님). 매 변환마다 ref 갱신.
                            currentScaleRef.current = state?.scale ?? 1;
                        }}
                        onPinchStart={(ref) => {
                            currentScaleRef.current = ref?.state?.scale ?? currentScaleRef.current;
                            cancelOverlay(); // 제스처 중엔 베이스(부드러운 CSS 확대)만 + 그리던 오버레이 즉시 중단
                        }}
                        onPinchStop={(ref) => {
                            // 핀치(두 손가락) 줌은 onZoomStop 이 아니라 여기서 끝난다 — 손 떼면 오버레이 재렌더.
                            const nextScale = ref?.state?.scale ?? currentScaleRef.current;
                            currentScaleRef.current = nextScale;
                            if (nextScale > OVERLAY_MIN_SCALE) scheduleOverlay();
                            else setOverlayOn(false);
                        }}
                        onZoomStart={cancelOverlay}
                        onPanningStart={cancelOverlay}
                        onZoomStop={(ref) => {
                            const nextScale = ref?.state?.scale ?? currentScaleRef.current;
                            currentScaleRef.current = nextScale;
                            // 선명도는 오버레이가 전담 → 베이스 전체페이지 고DPR 재렌더(느림·메모리 부담)는
                            // 더 하지 않는다. 줌을 멈추면 가벼운 오버레이만 다시 그려 얹는다(팬과 동일 속도).
                            if (nextScale > OVERLAY_MIN_SCALE) scheduleOverlay();
                            else setOverlayOn(false);
                        }}
                        onPanningStop={() => {
                            if (currentScaleRef.current > OVERLAY_MIN_SCALE) scheduleOverlay();
                        }}
                        wheel={{
                            step: 0.18,
                            excluded: ['wsv-back', 'wsv-action-btn', 'wsv-action-photo', 'wsv-photo-menu-item', 'wsv-action-photos',
                                       'wsv-action-camera', 'wsv-action-gallery',
                                       'wsv-action-complete', 'wsv-action-completed', 'wsv-action-back'],
                        }}
                        pinch={{ step: 5 }}
                        panning={{
                            velocityDisabled: true,
                            // 라이브러리가 window mousedown 을 듣는데, 만에 하나 버튼 영역
                            // 탭이 흘러들어가면 preventDefault 가 click 합성을 막을 수 있음.
                            // 명시적으로 제외해 라이브러리가 절대 가로채지 못하게.
                            excluded: ['wsv-back', 'wsv-action-btn', 'wsv-action-photo', 'wsv-photo-menu-item', 'wsv-action-photos',
                                       'wsv-action-camera', 'wsv-action-gallery',
                                       'wsv-action-complete', 'wsv-action-completed', 'wsv-action-back',
                                       'wsv-action-icon', 'wsv-action-text',
                                       'wsv-action-badge', 'wsv-pager-btn', 'wsv-rotate-fab', 'wsv-rotate-fab-text', 'wsv-rotate-fab-sub',
                                       'wsv-back-fab', 'wsv-back-fab-text'],
                        }}
                    >
                        <TransformComponent
                            wrapperClass="wsv-pdf-wrapper"
                            contentClass="wsv-pdf-content"
                        >
                            {pdfFileForDoc && (
                            <Document
                                file={pdfFileForDoc}
                                options={pdfOptions}
                                onLoadSuccess={onDocLoad}
                                onLoadError={onDocError}
                                loading={null}
                                error={<div className="wsv-msg error">PDF 표시 실패</div>}
                                noData={<div className="wsv-msg">PDF 가 비어있습니다.</div>}
                            >
                                {numPages > 0 && (
                                    <Page
                                        pageNumber={currentPage}
                                        width={pageWidth}
                                        // Fast first render, then sharpen only to the zoom tier the user needs.
                                        devicePixelRatio={pdfDevicePixelRatio}
                                        // 가로형 PDF 는 [회전] 켜짐일 때만 +90° 추가 회전(기본은 가로 그대로 폭 맞춤).
                                        rotate={pageRotation}
                                        renderAnnotationLayer={false}
                                        renderTextLayer={false}
                                        onLoadSuccess={onPageLoad}
                                        onRenderError={onPageRenderError}
                                        onRenderSuccess={() => {
                                            setPdfReady(true);
                                            const upgrade = () => requestPdfQualityForScale(currentScaleRef.current);
                                            // 저사양 기기는 첫 화면 뒤 자동 승급 안 함 — 확대(onZoomStop)할 때만.
                                            if (!highQualityRender && !LOW_END_DEVICE) {
                                                if (typeof window !== 'undefined' && window.requestIdleCallback) {
                                                    window.requestIdleCallback(upgrade, { timeout: 1200 });
                                                } else {
                                                    window.setTimeout(upgrade, 700);
                                                }
                                            }
                                            if (highQualityRender) return;
                                            // Page 가 실제로 그려진 직후 가운데 정렬 — centerOnInit 이 빈 콘텐츠
                                            // 기준으로 계산돼 어긋나는 케이스 방지. RAF 두 번(레이아웃 사이클 한 바퀴
                                            // 보장) 후 호출 — 첫 RAF 시점엔 onPageLoad 의 pageRatio 변경이 아직
                                            // 반영 안 됐을 수 있어 한쪽으로 치우치던 산발적 증상 잡음.
                                            // resetTransform 만 부르면 일부 케이스에서 변환 좌표(0,0) 만
                                            // 복원돼 가운데가 안 맞을 때가 있어 centerView 도 추가 호출.
                                            requestAnimationFrame(() => {
                                                requestAnimationFrame(() => {
                                                    const api = transformRef.current;
                                                    api?.resetTransform?.(0);
                                                    api?.centerView?.(1, 0);
                                                });
                                            });
                                        }}
                                        loading={null}
                                        className="wsv-page-canvas"
                                    />
                                )}
                            </Document>
                            )}
                        </TransformComponent>
                    </TransformWrapper>
                    {/* 고해상 뷰포트 오버레이 — 확대 후 멈추면 보이는 영역만 device 해상도로 그려 얹는다.
                        pointer-events:none 라 핀치/팬은 아래 TransformWrapper 가 그대로 처리. */}
                    <canvas
                        ref={overlayCanvasRef}
                        className={'wsv-detail-overlay' + (overlayOn ? ' on' : '')}
                        aria-hidden="true"
                    />
                  </>
                )}
                {pdfError && <div className="wsv-msg error">{pdfError}</div>}

                {/* 가로 지시서 돌려 보기 — 상단바 버튼들과 떨어진 지시서 칸 오른쪽 위에 크게(잘못 눌림 방지, 사용자 2026-12-18). */}
                {!tabletOrient && pageIsLandscape && (
                    <button
                        type="button"
                        className={`wsv-rotate-fab${autoRotate ? ' is-on' : ''}`}
                        onClick={(e) => { e.stopPropagation(); toggleAutoRotate(); }}
                        onTouchEnd={(e) => { e.preventDefault(); e.stopPropagation(); toggleAutoRotate(); }}
                        aria-pressed={autoRotate}
                        aria-label={autoRotate ? '가로 지시서 회전 끄기' : '가로 지시서 회전 켜기'}
                    >
                        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M15.5 8.5A6 6 0 1 0 16 12" />
                            <path d="M16 4.5v4h-4" />
                        </svg>
                        <span className="wsv-rotate-fab-text">회전</span>
                    </button>
                )}


                {numPages > 1 && (
                    <div
                        className={`wsv-pager${chromeVisible ? '' : ' wsv-pager-chrome-hidden'}`}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <button
                            type="button"
                            className="wsv-pager-btn"
                            onClick={() => {
                                setPdfReady(false);
                                setCurrentPage((p) => Math.max(1, p - 1));
                            }}
                            disabled={currentPage <= 1}
                            aria-label="이전 페이지"
                        >
                            <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M11 4L6 9l5 5" />
                            </svg>
                        </button>
                        <span className="wsv-pager-text">{currentPage} / {numPages}</span>
                        <button
                            type="button"
                            className="wsv-pager-btn"
                            onClick={() => {
                                setPdfReady(false);
                                setCurrentPage((p) => Math.min(numPages, p + 1));
                            }}
                            disabled={currentPage >= numPages}
                            aria-label="다음 페이지"
                        >
                            <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M7 4l5 5-5 5" />
                            </svg>
                        </button>
                    </div>
                )}
            </div>

            <div className={`wsv-actionbar${chromeVisible ? '' : ' wsv-actionbar-hidden'}`}>
                {hasProgress && <ViewerProgress order={detail} />}
                {/* 태블릿만 — 키오스크처럼 버튼을 한 줄에: [← 목록으로] [사진] [작업완료] (사용자 2026-12-18) */}
                {tabletOrient && (
                    <button
                        type="button"
                        className="wsv-action-btn wsv-action-back"
                        onClick={(e) => { e.stopPropagation(); goList(); }}
                        onTouchEnd={tapHandler(() => goList())}
                        aria-label="목록으로"
                    >
                        <span className="wsv-action-row">
                            <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M16.5 10H3.5M8.5 4.5L3 10l5.5 5.5" />
                            </svg>
                            <span className="wsv-action-text">목록으로</span>
                        </span>
                    </button>
                )}
                <div className="wsv-photo-menu-wrap">
                    {photoMenuOpen && (
                        <>
                            <div className="wsv-photo-menu" role="menu">
                                <button
                                    type="button"
                                    role="menuitem"
                                    className="wsv-photo-menu-item"
                                    onClick={() => { setPhotoMenuOpen(false); openPhotosSheet(); }}
                                    onTouchEnd={tapHandler(() => { setPhotoMenuOpen(false); openPhotosSheet(); })}
                                >
                                    <svg viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                        <rect x="3" y="4" width="16" height="13" rx="2" />
                                        <circle cx="8" cy="9" r="1.5" />
                                        <path d="M3 14l4.5-4 4 4 3-2.5 4.5 4" />
                                    </svg>
                                    <span>{adminMode ? '작업완료 사진보기' : '사진보기'}</span>
                                    {evidencePhotos.length > 0 && (
                                        <span className="wsv-photo-menu-count">
                                            {evidencePhotos.length > 99 ? '99+' : evidencePhotos.length}
                                        </span>
                                    )}
                                </button>
                                {!adminMode && (<>
                                <button
                                    type="button"
                                    role="menuitem"
                                    className="wsv-photo-menu-item"
                                    disabled={uploading || compressing}
                                    onClick={() => { setPhotoMenuOpen(false); triggerCamera(); }}
                                    onTouchEnd={tapHandler(() => { setPhotoMenuOpen(false); triggerCamera(); })}
                                >
                                    <svg viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                        <path d="M4 7.5h2.5l1.5-2h6l1.5 2H18a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 18 18.5H4A1.5 1.5 0 0 1 2.5 17V9A1.5 1.5 0 0 1 4 7.5z" />
                                        <circle cx="11" cy="13" r="3.2" />
                                    </svg>
                                    <span>사진찍기</span>
                                </button>
                                <button
                                    type="button"
                                    role="menuitem"
                                    className="wsv-photo-menu-item"
                                    disabled={uploading || compressing}
                                    onClick={() => { setPhotoMenuOpen(false); triggerGallery(); }}
                                    onTouchEnd={tapHandler(() => { setPhotoMenuOpen(false); triggerGallery(); })}
                                >
                                    <svg viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                        <path d="M11 14V4M7 8l4-4 4 4" />
                                        <path d="M4 13v4a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 18 17v-4" />
                                    </svg>
                                    <span>사진선택 (앨범)</span>
                                </button>
                                </>)}
                            </div>
                        </>
                    )}
                    <button
                        type="button"
                        className={`wsv-action-btn wsv-action-photo${photoMenuOpen ? ' is-open' : ''}`}
                        aria-haspopup="menu"
                        aria-expanded={photoMenuOpen}
                        onClick={() => setPhotoMenuOpen((v) => !v)}
                        onTouchEnd={tapHandler(() => setPhotoMenuOpen((v) => !v))}
                    >
                        <span className="wsv-action-row">
                            <svg viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M4 7.5h2.5l1.5-2h6l1.5 2H18a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 18 18.5H4A1.5 1.5 0 0 1 2.5 17V9A1.5 1.5 0 0 1 4 7.5z" />
                                <circle cx="11" cy="13" r="3.2" />
                            </svg>
                            <span className="wsv-action-text">사진</span>
                            {evidencePhotos.length > 0 && (
                                <span className="wsv-photo-count">{evidencePhotos.length > 99 ? '99+' : evidencePhotos.length}</span>
                            )}
                            <svg className="wsv-caret" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M3 7.5L6 4.5l3 3" />
                            </svg>
                        </span>
                    </button>
                </div>
                {adminMode ? (
                    <StatementMenu
                        note={note}
                        busy={noteBusy}
                        dismissRef={photoMenuDismissRef}
                        onView={openStatement}
                        onRequest={onQuoteRequest}
                        onWrite={openPad}
                        onPhotos={openQuotePhotos}
                    />
                ) : isArchived ? (
                    <div className="wsv-action-btn wsv-action-completed" aria-disabled="true" title="발주관리에서 작업완료로 이동된 마감 작업입니다.">
                        <span className="wsv-action-icon" aria-hidden="true">
                            <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M3 9l4 4 8-9" />
                            </svg>
                        </span>
                        <span className="wsv-action-text">마감됨</span>
                    </div>
                ) : completedByQr ? (
                    <div className="wsv-action-btn wsv-action-completed" aria-disabled="true" title={isDeptTablet(worker) ? '부서에서 이미 완료한 작업입니다.' : 'QR 기계·부서 태블릿으로 완료된 작업입니다.'}>
                        <span className="wsv-action-icon" aria-hidden="true">
                            <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M3 9l4 4 8-9" />
                            </svg>
                        </span>
                        <span className="wsv-action-text">{isDeptTablet(worker) ? '부서 완료' : 'QR 완료'}</span>
                    </div>
                ) : completedByMe ? (
                    <button
                        type="button"
                        className="wsv-action-btn wsv-action-completed is-undoable"
                        onClick={() => setCompleteConfirmKind('undo')}
                        onTouchEnd={tapHandler(() => setCompleteConfirmKind('undo'))}
                        disabled={completing}
                        title="누르면 완료를 취소할 수 있어요"
                    >
                        <span className="wsv-action-icon" aria-hidden="true">
                            <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M3 9l4 4 8-9" />
                            </svg>
                        </span>
                        <span className="wsv-action-text">완료됨</span>
                    </button>
                ) : (
                    <button
                        type="button"
                        className="wsv-action-btn wsv-action-complete"
                        onClick={() => setCompleteConfirmKind('manual')}
                        onTouchEnd={tapHandler(() => setCompleteConfirmKind('manual'))}
                        disabled={completing}
                    >
                        <span className="wsv-action-icon" aria-hidden="true">
                            <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M3 9l4 4 8-9" />
                            </svg>
                        </span>
                        <span className="wsv-action-text">작업완료</span>
                    </button>
                )}
            </div>
            {noteToast && (
                <div className={`wsv-toast${noteToast.error ? ' error' : ''}`} role="status" onClick={() => setNoteToast(null)}>
                    <div>{noteToast.text}</div>
                    {noteToast.error && (
                        <div style={{ marginTop: 8 }} onClick={(e) => e.stopPropagation()}>
                            <FailCopyButton title="모바일 명세서·견적 실패" msg={`${orderNumber} · ${noteToast.text}`} />
                            <div style={{ marginTop: 4, fontSize: 12, opacity: 0.85 }}>{FAIL_COPY_GUIDE}</div>
                        </div>
                    )}
                </div>
            )}
            {adminLayer === 'statement' && note && hasStatement(note) && (
                <Suspense fallback={<div style={{ position: 'fixed', inset: 0, zIndex: 1500, display: 'grid', placeItems: 'center', background: '#0e1620', color: '#aeb6c2' }}>명세서 불러오는 중…</div>}>
                    <StatementView orderId={note.orderId} pdfDoc={pdfDocRef.current} onClose={() => setAdminLayer(null)} />
                </Suspense>
            )}
            {adminLayer === 'statement' && note && !hasStatement(note) && (
                <QuoteSheet
                    company={detail?.companyName || orderNumber}
                    quoteImages={note.images}
                    tablet={tabletOrient}
                    onClose={() => setAdminLayer(null)}
                />
            )}
            {adminLayer === 'photos' && note && (
                <QuotePhotos
                    company={detail?.companyName || orderNumber}
                    photos={note.photos || []}
                    onUpload={uploadQuotePhotos}
                    onDelete={async (url) => setNote(await deleteQuotePhoto(token, orderNumber, url))}
                    onClose={() => setAdminLayer(null)}
                />
            )}
            {adminLayer === 'pad' && note && pdfDocRef.current && (
                <QuotePad
                    pdfDoc={pdfDocRef.current}
                    orderNumber={orderNumber}
                    company={detail?.companyName || orderNumber}
                    savedDrawing={note.drawing}
                    savedAt={note.drawing ? note.images[0] : null}
                    startRot={extraRotation}
                    onSave={saveQuote}
                    onErase={eraseQuote}
                    onClose={() => setAdminLayer(null)}
                />
            )}
            {completeError && <div className="wsv-toast error">{completeError}</div>}
            <PrintCopiesPicker
                open={printPickerOpen}
                label={detail?.companyName || detail?.title || orderNumber}
                pendingCopies={printPending ? (getTrackedPrintRequest(orderNumber)?.copies || 1) : null}
                onCancel={() => setPrintPickerOpen(false)}
                onConfirm={sendPrint}
                onCancelRequest={() => { setPrintPickerOpen(false); handlePrintCancel(orderNumber); }}
            />
            {printToast && (
                <div
                    className={`wsv-toast wsv-print-toast${printToast.kind === 'error' ? ' error' : ''}${printToast.kind === 'ok' ? ' ok' : ''}`}
                    onClick={() => showPrintToast(null)}
                >
                    <span>{printToast.text}</span>
                    {printToast.cancelFor && getTrackedPrintRequest(printToast.cancelFor)?.status === 'PENDING' && (
                        <button
                            type="button"
                            className="wsv-print-toast-cancel"
                            onClick={(e) => { e.stopPropagation(); showPrintToast(null); handlePrintCancel(printToast.cancelFor); }}
                        >
                            요청 취소
                        </button>
                    )}
                </div>
            )}
            {worksheetShareToast && (
                <div
                    className="wsv-toast"
                    onClick={() => setWorksheetShareToast('')}
                >
                    {worksheetShareToast}
                </div>
            )}
            <input
                ref={cameraInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handlePickFiles}
                style={{ display: 'none' }}
            />
            <input
                ref={galleryInputRef}
                type="file"
                accept="image/*"
                multiple
                onChange={handlePickFiles}
                style={{ display: 'none' }}
            />

            {/* 바닥 시트 — 업로드된 사진 보기(그리드). 탭하면 라이트박스로. */}
            {photosSheetOpen && (
                <div className="wsv-sheet-backdrop" onClick={closePhotosSheet}>
                    <div className="wsv-sheet" onClick={(e) => e.stopPropagation()}>
                        <div className="wsv-sheet-handle" />
                        <div className="wsv-sheet-head">
                            <div>
                                <div className="wsv-sheet-title">업로드된 작업 사진</div>
                                <div className="wsv-sheet-sub">
                                    {evidencePhotos.length > 0
                                        ? `${evidencePhotos.length}장 · ${orderNumber}`
                                        : orderNumber}
                                </div>
                            </div>
                            <button
                                type="button"
                                className="wsv-sheet-close"
                                onClick={closePhotosSheet}
                                aria-label="닫기"
                            >
                                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <path d="M4 4l8 8M12 4l-8 8" />
                                </svg>
                            </button>
                        </div>
                        {evidencePhotos.length === 0 ? (
                            <div className="wsv-photos-empty">
                                <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <rect x="6" y="10" width="36" height="28" rx="4" />
                                    <circle cx="16" cy="20" r="3" />
                                    <path d="M6 32l11-10 9 9 6-5 10 9" />
                                </svg>
                                <div className="wsv-photos-empty-title">아직 업로드된 사진이 없어요</div>
                                <div className="wsv-photos-empty-sub">
                                    [사진찍기] 또는 [사진선택] 으로 작업 사진을 업로드하면 여기 나타납니다.
                                </div>
                            </div>
                        ) : (
                            <div className="wsv-photos-grid">
                                {evidencePhotos.map((p, idx) => {
                                    // thumbnailUrl 은 두 종류:
                                    //  - 신규 업로드: 미리 만들어둔 R2 public URL(절대 — http... 로 시작)
                                    //  - 레거시: /api/public/.../image?thumb=1 (상대)
                                    // 절대 URL 이면 그대로 쓰고, 상대면 BASE_URL 을 붙인다.
                                    const raw = p.thumbnailUrl || p.imageUrl;
                                    const src = raw && /^https?:\/\//i.test(raw)
                                        ? raw
                                        : `${BASE_URL}${raw}`;
                                    return (
                                        <button
                                            key={p.id}
                                            type="button"
                                            className="wsv-photos-cell"
                                            onClick={() => setLightboxIndex(idx)}
                                            aria-label={`사진 ${idx + 1}장 보기`}
                                        >
                                            <img
                                                src={src}
                                                alt={p.originalName || ''}
                                                loading="lazy"
                                                decoding="async"
                                            />
                                            {p.uploadedDepartment && (
                                                <span className="wsv-photos-cell-tag">
                                                    {p.uploadedDepartment}
                                                </span>
                                            )}
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* 라이트박스 — 사진 한 장을 풀스크린으로 + 카톡 공유 버튼 */}
            {lightboxIndex !== null && evidencePhotos[lightboxIndex] && (
                <div className="wsv-lightbox" onClick={closeLightbox}>
                    <div className="wsv-lightbox-bar" onClick={(e) => e.stopPropagation()}>
                        <button
                            type="button"
                            className="wsv-lightbox-btn"
                            onClick={closeLightbox}
                            aria-label="닫기"
                        >
                            <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M4 4l10 10M14 4l-10 10" />
                            </svg>
                        </button>
                        <div className="wsv-lightbox-counter">
                            {lightboxIndex + 1} / {evidencePhotos.length}
                        </div>
                        <button
                            type="button"
                            className="wsv-lightbox-btn wsv-lightbox-share"
                            onClick={shareCurrentPhoto}
                            disabled={sharing}
                            aria-label="공유"
                        >
                            {sharing ? (
                                <span className="wsv-lightbox-spinner" aria-hidden="true" />
                            ) : (
                                <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <circle cx="5" cy="10" r="2.2" />
                                    <circle cx="15" cy="5" r="2.2" />
                                    <circle cx="15" cy="15" r="2.2" />
                                    <path d="M7 9l6-3M7 11l6 3" />
                                </svg>
                            )}
                            <span>공유</span>
                        </button>
                    </div>
                    <div
                        className="wsv-lightbox-stage"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <img
                            src={`${BASE_URL}${evidencePhotos[lightboxIndex].imageUrl}`}
                            alt={evidencePhotos[lightboxIndex].originalName || ''}
                        />
                    </div>
                    <div className="wsv-lightbox-pager" onClick={(e) => e.stopPropagation()}>
                        <button
                            type="button"
                            className="wsv-lightbox-nav"
                            onClick={() => setLightboxIndex((idx) => Math.max(0, idx - 1))}
                            disabled={lightboxIndex <= 0}
                            aria-label="이전 사진"
                        >
                            <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M11 4L6 9l5 5" />
                            </svg>
                        </button>
                        <button
                            type="button"
                            className="wsv-lightbox-nav"
                            onClick={() => setLightboxIndex((idx) => Math.min(evidencePhotos.length - 1, idx + 1))}
                            disabled={lightboxIndex >= evidencePhotos.length - 1}
                            aria-label="다음 사진"
                        >
                            <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M7 4l5 5-5 5" />
                            </svg>
                        </button>
                    </div>
                    {shareToast && (
                        <div
                            className="wsv-lightbox-toast"
                            onClick={() => setShareToast('')}
                        >
                            {shareToast}
                        </div>
                    )}
                </div>
            )}

            {/* 바닥 시트 — 사진 업로드 */}
            {sheetOpen && (
                <div className="wsv-sheet-backdrop" onClick={() => setSheetOpen(false)}>
                    <div className="wsv-sheet" onClick={(e) => e.stopPropagation()}>
                        <div className="wsv-sheet-handle" />
                        <div className="wsv-sheet-head">
                            <div>
                                <div className="wsv-sheet-title">작업 사진 업로드</div>
                                <div className="wsv-sheet-sub">{orderNumber}</div>
                            </div>
                            <button
                                type="button"
                                className="wsv-sheet-close"
                                onClick={() => setSheetOpen(false)}
                                aria-label="닫기"
                            >
                                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <path d="M4 4l8 8M12 4l-8 8" />
                                </svg>
                            </button>
                        </div>

                        <div className="wsv-dept-row">
                            <span className="wsv-dept-label">담당</span>
                            <span className="wsv-dept-value">{worker || '미설정'}</span>
                            <button type="button" className="wsv-dept-change" onClick={openChangeWorker}>
                                변경
                            </button>
                        </div>

                        {compressing ? (
                            <button type="button" className="wsv-camera-btn" disabled>
                                <span>사진 처리 중…</span>
                            </button>
                        ) : (
                            <div className="wsv-pick-actions">
                                <button
                                    type="button"
                                    className="wsv-camera-btn"
                                    onClick={triggerCamera}
                                    disabled={uploading}
                                >
                                    <svg viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                        <path d="M4 7.5h2.5l1.5-2h6l1.5 2H18a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 18 18.5H4A1.5 1.5 0 0 1 2.5 17V9A1.5 1.5 0 0 1 4 7.5z" />
                                        <circle cx="11" cy="13" r="3.2" />
                                    </svg>
                                    <span>사진 찍기</span>
                                </button>
                                <button
                                    type="button"
                                    className="wsv-gallery-btn"
                                    onClick={triggerGallery}
                                    disabled={uploading}
                                >
                                    <svg viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                        <rect x="3" y="4" width="16" height="13" rx="2" />
                                        <circle cx="8" cy="9" r="1.5" />
                                        <path d="M3 14l4.5-4 4 4 3-2.5 4.5 4" />
                                    </svg>
                                    <span>선택하기</span>
                                </button>
                            </div>
                        )}

                        {queued.length > 0 && (
                            <div className="wsv-queue">
                                <div className="wsv-queue-head">
                                    <span>{queued.length}장 선택됨</span>
                                    <span className="wsv-queue-size">{(totalSize / (1024 * 1024)).toFixed(1)} MB</span>
                                </div>
                                <div className="wsv-thumbs">
                                    {queued.map((q, idx) => (
                                        <div key={`${q.file.name}-${idx}`} className="wsv-thumb">
                                            <img src={q.previewUrl} alt="" />
                                            <button
                                                type="button"
                                                className="wsv-thumb-x"
                                                onClick={() => removeQueued(idx)}
                                                disabled={uploading}
                                                aria-label="삭제"
                                            >
                                                <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                                    <path d="M3 3l6 6M9 3l-6 6" />
                                                </svg>
                                            </button>
                                        </div>
                                    ))}
                                </div>
                                <button
                                    type="button"
                                    className="wsv-upload-btn"
                                    onClick={handleUpload}
                                    disabled={uploading}
                                >
                                    {uploading
                                        ? (uploadProgress ? `업로드 중… ${uploadProgress.done}/${uploadProgress.total}장` : '업로드 중…')
                                        : `${queued.length}장 업로드`}
                                </button>
                            </div>
                        )}

                        {uploadError && (
                            <div className="wsv-feedback error">
                                {uploadError}
                                <div style={{ marginTop: 8 }}>
                                    <FailCopyButton title="모바일 사진 업로드 실패" msg={`${orderNumber} · ${uploadError}`} />
                                    <div style={{ marginTop: 4, fontSize: 12, opacity: 0.85 }}>{FAIL_COPY_GUIDE}</div>
                                </div>
                            </div>
                        )}
                        {uploadResult && (
                            <div className="wsv-feedback success">
                                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <path d="M3 8l3.5 3.5L13 5" />
                                </svg>
                                <span>{uploadResult.count}장 업로드 완료</span>
                            </div>
                        )}

                        {detail?.deliveryMethod && (
                            <div className="wsv-info-line">
                                배송 · {DELIVERY_LABELS[detail.deliveryMethod] || detail.deliveryMethod}
                            </div>
                        )}
                        {detail?.note && (
                            <div className="wsv-info-block">
                                <div className="wsv-info-key">메모</div>
                                <div className="wsv-info-value">{detail.note}</div>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {devTab.open && <DevTab onClose={devTab.close} />}

            {showWorkerModal && (
                <div className="wsv-modal-backdrop" onClick={() => worker && setShowWorkerModal(false)}>
                    <div className="wsv-modal" onClick={(e) => e.stopPropagation()}>
                        <h2>내 정보 설정</h2>
                        <p className="wsv-modal-desc">
                            이 휴대폰을 쓰는 본인 이름을 선택하세요. 워처 분배함의 본인 슬롯에 꽂힌
                            지시서만 보입니다. [작업완료] 누른 지시서도 목록에 남고 완료 표시가 붙습니다.
                            책상에 둔 태블릿은 아래에서 부서를 고르세요.
                        </p>
                        <div className="wsv-quick-chips-label">휴대폰 (본인 이름)</div>
                        <div className="wsv-quick-chips">
                            {ALL_WORKERS.map((name) => (
                                <button
                                    key={name}
                                    type="button"
                                    className={`wsv-chip ${workerDraft === name ? 'active' : ''}`}
                                    onClick={() => setWorkerDraft(devTab.tap(name) ? (worker || '') : name)}
                                >{name}</button>
                            ))}
                        </div>
                        <div className="wsv-quick-chips-label">책상 태블릿 (부서로 설정)</div>
                        <div className="wsv-quick-chips">
                            {DEPT_TABLETS.map((t) => (
                                <button
                                    key={t.name}
                                    type="button"
                                    className={`wsv-chip ${workerDraft === t.name ? 'active' : ''}`}
                                    onClick={() => setWorkerDraft(t.name)}
                                >{t.label}</button>
                            ))}
                        </div>
                        <div className="wsv-modal-actions">
                            {worker && (
                                <button
                                    type="button"
                                    className="wsv-modal-cancel"
                                    onClick={() => setShowWorkerModal(false)}
                                >취소</button>
                            )}
                            <button
                                type="button"
                                className="wsv-modal-confirm"
                                onClick={submitWorker}
                                disabled={!workerDraft.trim()}
                            >저장</button>
                        </div>
                    </div>
                </div>
            )}

            <CompletionConfirmModal
                open={askQuoteOpen}
                title="견적금액 올려달라고 요청해둘까요?"
                description="지시서 카드에 빨간 느낌표가 떠요."
                yesLabel="네, 요청할게요"
                noLabel="아니요"
                icon="!"
                onYes={() => { setAskQuoteOpen(false); toggleQuoteRequest(); }}
                onNo={() => setAskQuoteOpen(false)}
            />
            <CompletionConfirmModal
                open={completeConfirmKind !== null}
                {...(completeConfirmKind === 'undo' ? {
                    title: '완료를 취소할까요?',
                    description: '이 지시서가 다시 \'해야 할 작업\'으로 돌아가고, 사무실에 완료 취소 알림이 가요.',
                    yesLabel: '네, 완료 취소할게요',
                    noLabel: '아니요, 그대로 둘게요',
                    icon: '↺',
                    tone: 'undo',
                } : {
                    description: completeConfirmKind === 'upload'
                        ? '사진 업로드가 완료됐어요. 이번 작업을 완료 처리할까요?'
                        : '이번 작업을 완료 처리할까요?',
                })}
                busy={completing}
                onYes={() => {
                    const kind = completeConfirmKind;
                    setCompleteConfirmKind(null);
                    setSheetOpen(false);
                    if (kind === 'undo') handleWorkerUncomplete();
                    else handleWorkerComplete();
                }}
                onNo={() => setCompleteConfirmKind(null)}
                onClose={() => setCompleteConfirmKind(null)}
            />
        </div>
    );
}
