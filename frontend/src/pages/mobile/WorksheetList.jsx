import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { FailCopyButton } from '../../components/common/FailCopy';
import WorksheetThumbnail from '../../components/common/WorksheetThumbnail.jsx';
import { ALL_WORKERS, DEPT_TABLETS, matchesWorker, isDoneFor, isDeptTablet } from '../../data/workers.js';
import { getStoredWorker, setStoredWorker } from '../../data/workerStorage.js';
import { getAdminMode, isAdminWorker, setAdminMode } from '../../data/adminWorkers.js';
import { useAuth } from '../../context/AuthContext';
import { cardLook, fetchCards, toldAsks } from '../../utils/quoteNotes.js';
import QuoteAskPopup from './quote/QuoteAskPopup.jsx';
import { startAtTop } from '../../utils/startAtTop.js';
import AdminPasscode from '../../components/adminGate/AdminGate.jsx';
import DevTab, { useDevTab } from '../../components/DevTab.jsx';
import { applyPushMode, getStoredPushMode, isPushSupported } from '../../utils/push.js';
import { rememberAllListItems } from './pdfPrefetch.js';
import { fetchCompletedPages, fetchCompletedPage, appendUnique } from '../../utils/completedPages.js';
import {
    canInstallTabletApp, canKioskFullscreen, installTabletApp, isTabletScreen, onInstallAvailable, setKioskFullscreen, useScreenOrientation,
} from '../../utils/kioskFullscreen.js';
import './WorksheetList.css';

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:8080';
let worksheetListSnapshot = {
    items: null,
    completedItems: null,
    cards: {}, // 관리자모드 카드 색(주문번호 → 명세서·견적 상태)
    // 완료 목록은 30일씩 — 펼친 페이지 수/더 있음 여부도 화면 복귀 시 유지.
    donePages: 1,
    doneHasMore: false,
    syncedAt: null,
    scrollY: 0,
    dateFilter: 'all',
    companyFilter: 'ALL',
    companySearch: '',
    // 'due' = 진행중 지시서를 납기 임박순 그룹.
    // (작업현황 탭은 2026-12-16 빼고 지시서 안 로드맵으로 옮김 — ViewerProgress)
    // 'completed' = 발주관리 [작업완료] 탭(=deletedAt != null) 의 마감 건들을 완료일자 그룹으로.
    sortMode: 'due',
};

function rememberWorksheetListView(patch = {}) {
    worksheetListSnapshot = {
        ...worksheetListSnapshot,
        scrollY: window.scrollY || 0,
        ...patch,
    };
}

let worksheetViewerPreloadPromise = null;
function preloadWorksheetViewerChunk(immediate = false) {
    if (worksheetViewerPreloadPromise) return worksheetViewerPreloadPromise;
    const load = () => {
        worksheetViewerPreloadPromise = import('./WorksheetViewer.jsx').catch((err) => {
            worksheetViewerPreloadPromise = null;
            throw err;
        });
        return worksheetViewerPreloadPromise;
    };
    if (immediate) return load();
    if (typeof window !== 'undefined' && window.requestIdleCallback) {
        window.requestIdleCallback(load, { timeout: 1800 });
    } else {
        window.setTimeout(load, 600);
    }
    return null;
}

// "내 지시서만 보기" 를 사용자가 명시적으로 푼 직원 이름. 담당자가 설정되어 있으면 default 는 ON 이지만,
// 한 번 풀고 나면 다시 켜기 전까지는 OFF 유지(workerName 저장으로 직원이 바뀌면 다시 default ON).
const MINE_OFF_KEY = 'hdsign_mine_off_worker';

function getStoredMineOffWorker() {
    try {
        const v = localStorage.getItem(MINE_OFF_KEY);
        return v ? v.trim() : '';
    } catch {
        return '';
    }
}
function setStoredMineOffWorker(value) {
    try {
        if (value) localStorage.setItem(MINE_OFF_KEY, value);
        else localStorage.removeItem(MINE_OFF_KEY);
    } catch { /* ignore */ }
}

// 그룹 헤더용: '5월 6일 (수)'. 올해가 아니면 앞에 연도(예: '2027년 5월 7일 (금)') —
// 거래처 발주 폼에서 연도 오타로 들어온 미래 납기가 "올해의 5월 7일" 처럼 보여
// 이미 지난 작업으로 착각되던 문제 방지(주문-260506-15 사례).
function formatDueDateLabel(dateStr) {
    if (!dateStr) return '';
    const d = new Date(dateStr + 'T00:00:00');
    if (Number.isNaN(d.getTime())) return dateStr;
    const yearPrefix = d.getFullYear() !== new Date().getFullYear()
        ? `${d.getFullYear()}년 ` : '';
    const md = `${d.getMonth() + 1}월 ${d.getDate()}일`;
    const dow = ['일', '월', '화', '수', '목', '금', '토'][d.getDay()];
    return `${yearPrefix}${md} (${dow})`;
}

// 납기 상태 배지 — 오늘/내일/지남 만. 일반 미래 일자는 null 반환(헤더 날짜만 보임).
function getDueBadge(dateStr) {
    if (!dateStr) return null;
    const d = new Date(dateStr + 'T00:00:00');
    if (Number.isNaN(d.getTime())) return null;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const diffDays = Math.round((d.getTime() - today.getTime()) / 86400000);
    if (diffDays < 0) return { kind: 'overdue', text: `${-diffDays}일 지남` };
    if (diffDays === 0) return { kind: 'today', text: '오늘' };
    if (diffDays === 1) return { kind: 'tomorrow', text: '내일' };
    return null;
}

function getGroupKey(dateStr) {
    if (!dateStr) return 'none';
    return dateStr;
}

// 완료일(timestamp) 그룹 헤더용 — '5월 6일 (수) 완료'. 올해가 아니면 연도 노출.
function formatCompletedDateLabel(dateStr) {
    if (!dateStr) return '완료일 미상';
    const d = new Date(dateStr + 'T00:00:00');
    if (Number.isNaN(d.getTime())) return dateStr;
    const yearPrefix = d.getFullYear() !== new Date().getFullYear()
        ? `${d.getFullYear()}년 ` : '';
    const md = `${d.getMonth() + 1}월 ${d.getDate()}일`;
    const dow = ['일', '월', '화', '수', '목', '금', '토'][d.getDay()];
    return `${yearPrefix}${md} (${dow})`;
}

// '5/14' 형식의 짧은 완료일. 올해가 아니면 'YYYY/M/D'.
function formatCompletedShort(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const md = `${d.getMonth() + 1}/${d.getDate()}`;
    return d.getFullYear() !== new Date().getFullYear()
        ? `${d.getFullYear()}/${md}` : md;
}

// 완료일 → 'X일 전' 라벨(7일 초과면 날짜 노출). 그룹 헤더 보조 표시용.
function formatCompletedRelative(iso) {
    if (!iso) return '';
    const t = new Date(iso).getTime();
    if (Number.isNaN(t)) return '';
    const diffDays = Math.floor((Date.now() - t) / 86400000);
    if (diffDays <= 0) return '오늘';
    if (diffDays === 1) return '어제';
    if (diffDays < 7) return `${diffDays}일 전`;
    return formatCompletedShort(iso);
}

// ISO timestamp(2026-05-14T12:34:56...) → 그룹 키로 쓸 'YYYY-MM-DD'.
function getCompletedGroupKey(iso) {
    if (!iso) return 'none';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return 'none';
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
}

export default function WorksheetList() {
    const [items, setItems] = useState(() => worksheetListSnapshot.items || []);
    // 발주관리 [작업완료] 탭(=deletedAt != null) 의 마감 건들. 30일 후 자동 삭제 전까지 남아 있음.
    const [completedItems, setCompletedItems] = useState(() => worksheetListSnapshot.completedItems || []);
    const [donePages, setDonePages] = useState(() => worksheetListSnapshot.donePages || 1);
    const [doneHasMore, setDoneHasMore] = useState(() => !!worksheetListSnapshot.doneHasMore);
    const [doneLoadingMore, setDoneLoadingMore] = useState(false);
    const doneLoadingMoreRef = useRef(false);
    const doneSentinelRef = useRef(null);
    const [loading, setLoading] = useState(() => !worksheetListSnapshot.items);
    const [refreshing, setRefreshing] = useState(false);
    // 책상 태블릿용 전체화면(상태바·아래 버튼바 숨김) — 기기별 기억
    // 태블릿은 기기 자동회전으로 가로/세로 — 화면은 실제 방향만 따라감(회전 버튼 없음, 2026-12-18 사용자)
    const { landscape, kioskOn: kioskFs } = useScreenOrientation();
    // 태블릿 앱 설치 — 브라우저 전체화면은 카메라·앨범 열 때마다 풀려서(크롬 규칙) 설치 앱(처음부터 전체화면)을 권함
    const [canInstall, setCanInstall] = useState(() => canInstallTabletApp());
    useEffect(() => onInstallAvailable(() => setCanInstall(canInstallTabletApp())), []);
    const [error, setError] = useState('');
    const [dateFilter, setDateFilter] = useState(() => worksheetListSnapshot.dateFilter); // 'today' | '3days' | 'all'
    const [companyFilter, setCompanyFilter] = useState(() => worksheetListSnapshot.companyFilter);
    const [companySearch, setCompanySearch] = useState(() => worksheetListSnapshot.companySearch);
    // 'due' = 진행중 지시서를 납기 임박순 날짜 그룹.
    // 'completed' = 발주관리 [작업완료] 처리된 작업건들을 완료일자 그룹으로(최신 일자가 위).
    const [sortMode, setSortMode] = useState(() => worksheetListSnapshot.sortMode);
    // 체크 시 본인 슬롯에 매핑된 지시서만 노출 + 본인이 [작업완료] 누른 건 자동 제외(per-worker).
    // 담당자가 있으면 default = ON. 사용자가 직접 풀면 그 직원 이름이 MINE_OFF_KEY 에 저장되어
    // 다음 진입에도 OFF 유지. 직원이 바뀌면 자동으로 default ON 복귀(이전 OFF 키와 다른 이름이라).
    const [worker, setWorker] = useState(() => getStoredWorker());
    const [mineOnly, setMineOnly] = useState(() => {
        const w = getStoredWorker();
        if (!w) return false;
        return getStoredMineOffWorker() !== w;
    });
    const [showWorkerModal, setShowWorkerModal] = useState(false);
    const devTab = useDevTab(showWorkerModal);
    const [askAdmin, setAskAdmin] = useState(false); // 관리자 칸을 켜는 중 — 비밀번호 묻기
    const navigate = useNavigate();
    // 관리자모드 — 관리자 담당자만. 켜면 모든 지시서가 보이고 '내 지시서만 보기' 자리에 [매출분석]
    const [adminMode, setAdminModeOn] = useState(() => getAdminMode(getStoredWorker()));
    // 관리자모드의 카드 = 발주관리 명세서 카드와 같은 색·표시. 목록을 새로 받을 때마다 같이 새로 받는다.
    const { token, loading: authLoading, logout } = useAuth();
    const [cards, setCards] = useState(() => worksheetListSnapshot.cards);
    const [cardsError, setCardsError] = useState('');
    const goLogin = () => { rememberWorksheetListView(); navigate('/m/login'); };
    const switchAdminMode = (name) => { setAdminMode(name); setAdminModeOn(!!name); };
    const [workerDraft, setWorkerDraft] = useState('');
    // 지시서 변경 알림 설정 — 'all' | 'mine' | 'off'.
    const [showPushModal, setShowPushModal] = useState(false);
    const [pushMode, setPushMode] = useState(() => getStoredPushMode());
    const [pushBusy, setPushBusy] = useState(false);
    const [pushMsg, setPushMsg] = useState('');
    const [lastSyncedAt, setLastSyncedAt] = useState(() => worksheetListSnapshot.syncedAt);
    // 거래처 검색줄 포커스 여부 — 포커스 링 스타일용.
    const [searchFocused, setSearchFocused] = useState(false);
    const aliveRef = useRef(true);

    const myWorker = worker.trim();
    const isTablet = isTabletScreen() || isDeptTablet(myWorker);
    const landLayout = isTablet && landscape;


    useEffect(() => {
        worksheetListSnapshot = {
            ...worksheetListSnapshot,
            dateFilter,
            companyFilter,
            companySearch,
            sortMode,
        };
    }, [dateFilter, companyFilter, companySearch, sortMode]);

    useLayoutEffect(() => {
        if (!worksheetListSnapshot.items) return undefined;
        let cancelled = false;
        // 보던 자리로 '바로' — html 의 scroll-behavior: smooth 때문에 기본 scrollTo 는
        // 천장부터 스르륵 내려감(사용자 2026-12-22). behavior:'instant' 로 애니메이션 없이.
        const restore = () => {
            if (!cancelled) window.scrollTo({ top: worksheetListSnapshot.scrollY || 0, behavior: 'instant' });
        };
        // 목록은 스냅샷으로 첫 렌더에 이미 그려져 있으니 그리기 전에 한 번 — 맨 위가 번쩍 보이지 않게.
        // 이미지·폰트로 높이가 늦게 잡히는 경우 대비해 두 프레임 뒤 한 번 더.
        restore();
        requestAnimationFrame(() => requestAnimationFrame(restore));
        return () => {
            cancelled = true;
            rememberWorksheetListView();
        };
    }, []);

    // mineOnly 체크했는데 직원 미설정이면 자동으로 설정 모달을 띄워 준다.
    // 모달을 닫고 안 정하면 myWorker 가 빈 문자열이라 결과는 off 와 동일하게 노출 — 동작 안전.
    useEffect(() => {
        if (mineOnly && !myWorker) {
            setWorkerDraft('');
            setShowWorkerModal(true);
        }
    }, [mineOnly, myWorker]);

    const submitWorker = () => {
        const v = workerDraft.trim();
        if (!v) return;
        setWorker(v);
        setStoredWorker(v);
        // 직원이 바뀌었거나 새로 설정된 시점 — mineOnly off 마커는 그 직원 한정이라 초기화하고
        // mineOnly 자동 ON 으로 복귀("담당자가 선택되었다면 항상 체크" 정책).
        setStoredMineOffWorker('');
        setMineOnly(true);
        setShowWorkerModal(false);
        setAdminModeOn(getAdminMode(v));
    };

    const handlePushModeChange = async (mode) => {
        setPushBusy(true);
        setPushMsg('');
        const result = await applyPushMode(mode, myWorker);
        setPushMode(result.mode);
        if (!result.ok && result.message) setPushMsg(result.message);
        setPushBusy(false);
    };

    // mineOnly 사용자 토글 — 풀면 MINE_OFF_KEY 에 현재 worker 저장, 켜면 키 제거.
    // 직원 미설정인데 켜면 모달 띄우는 기존 useEffect 가 그대로 동작.
    const handleMineToggle = (next) => {
        setMineOnly(next);
        if (!next && worker) {
            setStoredMineOffWorker(worker);
        } else {
            setStoredMineOffWorker('');
        }
    };

    const openWorkerModal = () => {
        setWorkerDraft(worker || '');
        setShowWorkerModal(true);
    };

    // 캐시버스터 + cache: no-store — 모바일/CDN 캐시로 인해 옛 데이터가 보이는 문제 방지.
    // 진행중(/worksheets) + 완료(/worksheets/completed) 를 병렬 fetch. 완료 fetch 실패는
    // 진행중 흐름을 막지 않는다(완료작업건 탭은 빈 화면 폴백).
    const fetchList = useCallback(async ({ manual = false } = {}) => {
        if (manual) {
            setRefreshing(true);
            toldAsks.clear(); // 직접 새로고침하면 남은 견적요청을 다시 알린다
        }
        // 완료 목록(수백 KB)은 따로 — 진행중 목록이 먼저 오면 기다리지 않고 바로 보여준다
        // (사용자 2026-12-18: 저사양 태블릿·구형 폰에서 목록이 늦게 뜸). 실패해도 진행중 흐름은 계속.
        const donePromise = fetchCompletedPages(`${BASE_URL}/api/public/worksheets/completed?_=${Date.now()}`,
            worksheetListSnapshot.donePages || 1, { cache: 'no-store' })
            .catch(() => null);
        try {
            const activeRes = await fetch(`${BASE_URL}/api/public/worksheets?_=${Date.now()}`, { cache: 'no-store' });
            if (!activeRes.ok) {
                const body = await activeRes.json().catch(() => ({}));
                throw new Error(body.message || '목록을 불러오지 못했습니다.');
            }
            const data = await activeRes.json();
            if (!aliveRef.current) return;
            const nextItems = Array.isArray(data) ? data : [];
            worksheetListSnapshot = {
                ...worksheetListSnapshot,
                items: nextItems,
                syncedAt: new Date(),
            };
            setItems(nextItems);
            setError('');
            setLastSyncedAt(worksheetListSnapshot.syncedAt);
            setLoading(false);
            const done = await donePromise;
            if (!aliveRef.current || !done) return;
            const nextCompleted = Array.isArray(done.items) ? done.items : [];
            worksheetListSnapshot = {
                ...worksheetListSnapshot,
                completedItems: nextCompleted,
                doneHasMore: done.hasMore,
            };
            setCompletedItems(nextCompleted);
            setDoneHasMore(done.hasMore);
        } catch (err) {
            if (!aliveRef.current) return;
            setError(err.message || '오류가 발생했습니다.');
        } finally {
            if (!aliveRef.current) return;
            setLoading(false);
            if (manual) setRefreshing(false);
        }
    }, []);

    // 완료 탭 '이전 30일' 더 받기 — 더보기 버튼 / 목록 끝 스크롤.
    const loadMoreDone = useCallback(async () => {
        if (doneLoadingMoreRef.current) return;
        doneLoadingMoreRef.current = true;
        setDoneLoadingMore(true);
        try {
            const page = worksheetListSnapshot.donePages || 1;
            const r = await fetchCompletedPage(`${BASE_URL}/api/public/worksheets/completed?_=${Date.now()}`,
                page, { cache: 'no-store' });
            if (!aliveRef.current) return;
            const merged = appendUnique(worksheetListSnapshot.completedItems || [], r.items);
            worksheetListSnapshot = {
                ...worksheetListSnapshot,
                completedItems: merged,
                donePages: page + 1,
                doneHasMore: r.hasMore,
            };
            setCompletedItems(merged);
            setDonePages(page + 1);
            setDoneHasMore(r.hasMore);
        } catch (err) {
            if (aliveRef.current) setError(err.message || '이전 완료 작업건을 불러오지 못했습니다.');
        } finally {
            doneLoadingMoreRef.current = false;
            if (aliveRef.current) setDoneLoadingMore(false);
        }
    }, []);

    // 목록 끝 감지점이 화면에 닿으면 자동으로 이전 30일 로드(무한 스크롤).
    useEffect(() => {
        const el = doneSentinelRef.current;
        if (!el || !doneHasMore || sortMode !== 'completed') return undefined;
        const io = new IntersectionObserver((entries) => {
            if (entries.some((e) => e.isIntersecting)) loadMoreDone();
        }, { rootMargin: '300px' });
        io.observe(el);
        return () => io.disconnect();
    });

    useEffect(() => {
        if (!adminMode || !token) return undefined;
        let alive = true;
        fetchCards(token, donePages).then((next) => {
            worksheetListSnapshot = { ...worksheetListSnapshot, cards: next };
            if (!alive) return;
            setCards(next);
            setCardsError('');
        }).catch((err) => {
            if (!alive) return;
            if (err.expired) logout();
            else setCardsError(err.message);
        });
        return () => { alive = false; };
        // logout 은 렌더마다 새 함수라 뺀다
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [adminMode, token, donePages, lastSyncedAt]);

    // 캐시버스터(_v) 가 URL 에 남아 있으면 한 번 들어온 뒤 깨끗하게 제거.
    useEffect(() => {
        if (window.location.search.includes('_v=')) {
            const url = new URL(window.location.href);
            url.searchParams.delete('_v');
            window.history.replaceState({}, '', url.pathname + url.search + url.hash);
        }
    }, []);

    useEffect(() => {
        aliveRef.current = true;
        fetchList();
        // 자동 폴링 없음 — 모바일 데이터 절약 목적. 두 자연 트리거 + 수동 새로고침만 사용:
        //  1) 앱 첫 마운트 시 1회 (위 fetchList())
        //  2) 백→포 복귀 시 1회 (visibilitychange) — 직원이 다른 앱 갔다 돌아오면 자동 반영
        //  3) 헤더 [새로고침] 버튼 — 워처가 방금 인쇄해서 즉시 보고 싶을 때
        // 워처 인쇄 빈도가 분 단위라 60초 폴링은 과했고, 직원 사용 패턴(앱→작업→앱 왕복)
        // 에서는 visibilitychange 가 자주 발생해 폴링 없이도 최신 상태 유지가 잘 됨.
        const onVisible = () => {
            if (document.visibilityState === 'visible') fetchList();
        };
        document.addEventListener('visibilitychange', onVisible);
        // 책상 태블릿 — 같은 부서 QR 기계로 찍으면 목록도 바로 갱신
        const onQrScan = () => fetchList();
        window.addEventListener('hd-qr-scan', onQrScan);
        return () => {
            aliveRef.current = false;
            window.removeEventListener('hd-qr-scan', onQrScan);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, [fetchList]);

    // 목록이 갱신될 때마다:
    //  1) 모든 항목의 detail 을 메모리 캐시에 저장 — 사용자가 어떤 카드를 탭해도 뷰어 진입
    //     시점에 회사명/제목/납기/PDF URL 이 이미 채워져 있어 첫 화면 빈공간이 없음.
    //  2) idle 시간에 뷰어 코드 청크를 미리 import — 탭 시 JS 번들 로드 대기시간 제거.
    // PDF 자체는 미리 받지 않는다 — sw.js 가 Range 를 우회하므로 byte-range 워밍은
    // 캐시에 못 들어가고 PDF.js 의 실제 fetch 와 경합만 한다. PDF 는 PDF.js + 브라우저
    // HTTP 캐시(?v= long max-age) + SW 의 자연 경로에 맡긴다.
    // 완료작업건도 동일하게 detail 캐시에 저장 — 완료 카드 탭 시 PDF 뷰어가 빈 화면 없이 즉시 표시.
    useEffect(() => {
        const all = [...(items || []), ...(completedItems || [])];
        if (all.length === 0) return;
        rememberAllListItems(all);
        preloadWorksheetViewerChunk(false);
    }, [items, completedItems]);

    // 활성 source — 'due' 는 진행중, 'completed' 는 발주관리 [작업완료] 처리된 마감 건.
    const activeSource = sortMode === 'completed' ? completedItems : items;

    // 날짜 필터까지만 적용한 중간 결과 — 거래처 옵션의 건수도 이걸 기준으로 매김.
    // 완료작업건 모드는 dueDate 대신 deletedAt 기준이라 '오늘/3일내' 필터를 적용하지 않는다(전체).
    const dateFilteredItems = useMemo(() => {
        if (sortMode !== 'due' || dateFilter === 'all') return activeSource;
        return activeSource.filter((it) => {
            if (typeof it.daysUntilDue !== 'number') return false;
            if (dateFilter === 'today') return it.daysUntilDue === 0;
            if (dateFilter === '3days') return it.daysUntilDue >= 0 && it.daysUntilDue <= 2;
            return true;
        });
    }, [activeSource, dateFilter, sortMode]);

    // 검색어로 한 번 더 좁힌 결과 — 거래처 드롭다운/카운트도 이걸 기준으로 한다.
    const searchFilteredItems = useMemo(() => {
        const term = companySearch.trim().toLowerCase();
        if (!term) return dateFilteredItems;
        return dateFilteredItems.filter((it) =>
            (it.companyName || '').toLowerCase().includes(term)
        );
    }, [dateFilteredItems, companySearch]);

    const companyFilteredItems = useMemo(() => {
        if (companyFilter === 'ALL') return searchFilteredItems;
        return searchFilteredItems.filter((it) => it.companyName === companyFilter);
    }, [searchFilteredItems, companyFilter]);

    // mineOnly 가 true + 직원 설정됨일 때만 슬롯 매칭으로 좁힌다.
    // 본인이 [작업완료] 누른 건은 기본 제외(per-worker independent) — 같은 슬롯 동료에겐 그대로 보임.
    // showCompleted ON 이면 완료건도 포함해서 보여주되, 썸네일에 완료 리본이 떠 시각적으로 구분된다.
    // 슬롯이 비어있는(워처 도입 이전) 지시서는 off 에서만 보여 누락 방지.
    const filtered = useMemo(() => {
        if (!mineOnly || !myWorker || adminMode) return companyFilteredItems;
        // [작업완료] 눌러도 목록에서 사라지지 않는다(사용자 2026-12-14) — 완료건은 썸네일 완료 리본으로만 구분.
        return companyFilteredItems.filter((it) => matchesWorker(it.departmentSlots, myWorker));
    }, [companyFilteredItems, mineOnly, myWorker, adminMode]);

    // 토글 라벨용 카운트(본인 슬롯이 매칭된, 본인이 아직 안 끝낸 지시서 개수).
    const myCount = useMemo(() => {
        if (!myWorker) return 0;
        return companyFilteredItems.filter((it) => {
            const done = isDoneFor(it.workerCompletions, myWorker);   // 본인 완료 또는 QR 기계로 끝남
            return !done && matchesWorker(it.departmentSlots, myWorker);
        }).length;
    }, [companyFilteredItems, myWorker]);

    const groups = useMemo(() => {
        // 완료작업건 — 작업완료 처리일(deletedAt) 기준 일자 그룹, 최신 일자가 위.
        // 같은 날 안에서는 처리시각 늦은 게 위.
        if (sortMode === 'completed') {
            const map = new Map();
            filtered.forEach((it) => {
                const key = getCompletedGroupKey(it.deletedAt);
                if (!map.has(key)) map.set(key, []);
                map.get(key).push(it);
            });
            map.forEach((list) => list.sort((a, b) => {
                const ta = a.deletedAt ? new Date(a.deletedAt).getTime() : 0;
                const tb = b.deletedAt ? new Date(b.deletedAt).getTime() : 0;
                return tb - ta;
            }));
            return Array.from(map.entries()).sort(([a], [b]) => {
                if (a === 'none') return 1;
                if (b === 'none') return -1;
                return b.localeCompare(a); // 최신 일자가 위.
            });
        }
        const map = new Map();
        filtered.forEach((it) => {
            const key = getGroupKey(it.dueDate);
            if (!map.has(key)) map.set(key, []);
            map.get(key).push(it);
        });
        // 같은 납기 안에서는 내가 완료 안 한 것 먼저, 완료(리본 붙은 것)는 아래로(2026-12-16 사용자).
        // 완료 여부는 사람마다 다름 — 본인 [작업완료] 또는 QR 기계로 끝난 것. 그 안 순서는 원래대로.
        // 관리자모드는 작업완료와 상관없이 원래 순서.
        if (!adminMode) map.forEach((list, k) => {
            const undone = list.filter((it) => !isDoneFor(it.workerCompletions, myWorker));
            const done = list.filter((it) => isDoneFor(it.workerCompletions, myWorker));
            map.set(k, [...undone, ...done]);
        });
        // 키 정렬 — 'none' 은 마지막
        return Array.from(map.entries()).sort(([a], [b]) => {
            if (a === 'none') return 1;
            if (b === 'none') return -1;
            return a.localeCompare(b);
        });
    }, [filtered, sortMode, myWorker, adminMode]);

    // 뷰어로 진입 시 좌·우 스와이프 네비게이션에 쓸 형제 orderNumber 배열.
    // 현재 화면에 보이는 그룹 순서대로 평탄화 — 사용자가 보는 순서 그대로 다음/이전.
    const siblingOrderNumbers = useMemo(
        () => groups.flatMap(([, list]) => list.map((it) => it.orderNumber)),
        [groups],
    );

    // 갱신 시각을 상대 시간('방금 전' / 'n분 전' / 'n시간 n분 전')으로. 30초마다 재렌더해 라벨 갱신.
    const [, setNowTick] = useState(0);
    useEffect(() => {
        const id = setInterval(() => setNowTick((t) => t + 1), 30000);
        return () => clearInterval(id);
    }, []);
    const formatSyncedAt = (d) => {
        if (!d) return '';
        const totalMin = Math.floor((Date.now() - d.getTime()) / 60000);
        if (totalMin <= 0) return '방금 전';
        const h = Math.floor(totalMin / 60);
        const m = totalMin % 60;
        if (h > 0) return m > 0 ? `${h}시간 ${m}분 전` : `${h}시간 전`;
        return `${m}분 전`;
    };

    // 검색 펼침 여부 — 포커스 중이거나 검색어가 있으면 상단 바로 펼침(결과 보는 동안 유지),
    // 둘 다 아니면 우측 가장자리에 반원 탭으로 접힘.
    const searchOpen = searchFocused || companySearch.trim().length > 0;

    return (
        <div className={`ws-list-page${landLayout ? ' ws-land' : ''}`}>
            <header className="ws-list-header">
                <div className="ws-list-title-row">
                    <h1 className="ws-list-title">
                        작업 지시서{adminMode && <span className="ws-admin-tag"> (관리자모드)</span>}
                    </h1>
                    <div className="ws-title-actions">
                    {canInstall && (
                        <button
                            type="button"
                            className="ws-refresh-btn ws-fs-btn ws-install-btn"
                            onClick={() => { installTabletApp().then(() => setCanInstall(canInstallTabletApp())); }}
                            title="홈 화면에 'HD 태블릿' 앱 설치 — 처음부터 전체화면, 사진 찍어도 안 풀림"
                        >
                            <span className="ws-refresh-icon" aria-hidden="true">
                                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M8 2.5v7M5 6.8l3 3 3-3M3 12.5h10" />
                                </svg>
                            </span>
                            <span>태블릿 앱 설치</span>
                        </button>
                    )}
                    {canKioskFullscreen() && (
                        <button
                            type="button"
                            className={`ws-refresh-btn ws-fs-btn${kioskFs ? ' is-on' : ''}`}
                            onClick={() => setKioskFullscreen(!kioskFs)}
                            aria-pressed={kioskFs}
                            aria-label={kioskFs ? '전체화면 끄기' : '전체화면 켜기'}
                        >
                            <span className="ws-refresh-icon" aria-hidden="true">
                                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />
                                </svg>
                            </span>
                            <span>전체화면</span>
                        </button>
                    )}
                    {isAdminWorker(myWorker) && (
                        <label className="ws-mine-toggle ws-admin-check">
                            <span className="ws-mine-text">관리자</span>
                            <input
                                type="checkbox"
                                className="ws-mine-checkbox"
                                checked={adminMode}
                                onChange={(e) => (e.target.checked ? setAskAdmin(true) : switchAdminMode(''))}
                            />
                        </label>
                    )}
                    <button
                        type="button"
                        className={`ws-refresh-btn ${refreshing ? 'spinning' : ''}`}
                        onClick={() => {
                            // PWA 의 "사파리 새로고침" 역할 — 쿼리 갱신 + replace 로 강제 리로드.
                            setRefreshing(true);
                            const url = new URL(window.location.href);
                            url.searchParams.set('_v', Date.now().toString());
                            window.location.replace(url.toString());
                        }}
                        disabled={refreshing}
                        aria-label="새로고침"
                    >
                        <span className="ws-refresh-icon" aria-hidden="true">
                            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M13.5 8a5.5 5.5 0 1 1-1.611-3.889" />
                                <path d="M13.5 2.5v3h-3" />
                            </svg>
                        </span>
                        <span>{refreshing ? '갱신 중…' : '새로고침'}</span>
                    </button>
                    </div>
                </div>

                <div className="ws-personal-row">
                    {adminMode ? (
                        // 관리자 버튼 줄 — 새 버튼은 여기에 같은 모양으로 이어 붙인다(넘치면 다음 줄로)
                        <div className="ws-admin-menu">
                            <button
                                type="button"
                                className="ws-dept-chip-btn ws-admin-btn"
                                onClick={() => { rememberWorksheetListView(); navigate('/m/analytics'); }}
                            >
                                매출분석
                            </button>
                        </div>
                    ) : (
                    <label className="ws-mine-toggle">
                        <input
                            type="checkbox"
                            className="ws-mine-checkbox"
                            checked={mineOnly}
                            onChange={(e) => handleMineToggle(e.target.checked)}
                        />
                        <span className="ws-mine-text">
                            내 지시서만 보기
                            {myWorker && <span className="ws-mine-count"> · {myCount}건</span>}
                        </span>
                    </label>
                    )}
                    {/* 담당 칩 + 푸시알림 칩을 오른쪽에 세로로 쌓는다. 이전엔 형제로 두어
                        그리드 2열을 넘겨 알림 칩이 왼쪽 아래로 흘렀다. */}
                    <div className="ws-chip-stack">
                        <button type="button" className="ws-dept-chip-btn" onClick={openWorkerModal}>
                            <span className="ws-dept-chip-prefix">담당</span>
                            <span className="ws-dept-chip-text">{worker || '미설정'}</span>
                        </button>
                        {isPushSupported() && (
                            <button
                                type="button"
                                className="ws-dept-chip-btn"
                                onClick={() => { setPushMsg(''); setShowPushModal(true); }}
                            >
                                <span className="ws-dept-chip-prefix">푸시알림</span>
                                <span className="ws-dept-chip-text">
                                    {pushMode === 'all' ? '전체' : pushMode === 'mine' ? '내 지시서만' : '꺼짐'}
                                </span>
                            </button>
                        )}
                    </div>
                </div>

                <p className="ws-list-meta">
                    <span className="ws-list-meta-count">{filtered.length}건</span>
                    {lastSyncedAt && (
                        <>
                            <span className="ws-list-meta-sep">·</span>
                            <span className="ws-list-meta-sync">갱신 {formatSyncedAt(lastSyncedAt)}</span>
                        </>
                    )}
                </p>

                <div className="ws-sort-toggle" role="tablist" aria-label="목록 모드">
                    <button
                        type="button"
                        role="tab"
                        aria-selected={sortMode === 'due'}
                        className={`ws-sort-tab ${sortMode === 'due' ? 'active' : ''}`}
                        onClick={() => setSortMode('due')}
                    >작업중</button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={sortMode === 'completed'}
                        className={`ws-sort-tab ${sortMode === 'completed' ? 'active' : ''}`}
                        onClick={() => setSortMode('completed')}
                    >완료작업건</button>
                </div>
            </header>

            {/* 거래처 검색 — 평소엔 우측 하단에 접힌 pill 로 걸쳐 있다가, 터치(포커스)하면
                목록 상단 sticky 바로 펼쳐진다. 검색어가 있으면 결과를 보는 동안 상단에 유지.
                열린 상태는 네이티브 sticky 라 스크롤 중 덜덜거림이 없다. */}
            <div className={`ws-search-dock ${searchOpen ? 'open' : ''}`}>
                <div className={`ws-search-row ${searchFocused ? 'focused' : ''}`}>
                    <span className="ws-search-icon" aria-hidden="true">
                        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                            <circle cx="7" cy="7" r="4.5" />
                            <path d="M10.5 10.5L13.5 13.5" />
                        </svg>
                    </span>
                    <input
                        type="search"
                        className="ws-search-input"
                        placeholder="거래처 검색"
                        value={companySearch}
                        onChange={(e) => setCompanySearch(e.target.value)}
                        onFocus={() => setSearchFocused(true)}
                        onBlur={() => setSearchFocused(false)}
                        enterKeyHint="search"
                        onKeyDown={(e) => {
                            // 모바일 키패드 '검색/확인' 누르면 키패드 닫기.
                            if (e.key === 'Enter') {
                                e.preventDefault();
                                e.currentTarget.blur();
                            }
                        }}
                    />
                    {companySearch && (
                        <button
                            type="button"
                            className="ws-search-clear"
                            onClick={() => setCompanySearch('')}
                            aria-label="검색어 지우기"
                        >×</button>
                    )}
                </div>
            </div>

            {adminMode && !authLoading && !token && (
                <div className="ws-admin-note">
                    <span>로그인하면 명세서 상태와 견적 요청이 보여요.</span>
                    <button type="button" className="ws-dept-chip-btn ws-admin-btn" onClick={goLogin}>관리자 로그인</button>
                </div>
            )}
            {adminMode && token && cardsError && (
                <div className="ws-admin-note" role="alert">
                    <span>명세서 상태를 불러오지 못했어요. {cardsError}</span>
                    <FailCopyButton title="모바일 명세서 상태 불러오기 실패" msg={cardsError} />
                </div>
            )}

            {loading && <div className="ws-empty">불러오는 중…</div>}
            {!loading && error && <div className="ws-empty error">{error}</div>}
            {!loading && !error && filtered.length === 0 && (
                <div className="ws-empty">
                    {sortMode === 'completed'
                        ? '표시할 완료 작업건이 없습니다.'
                        : '표시할 지시서가 없습니다.'}
                </div>
            )}

            {groups.map(([key, list]) => {
                const isCompletedMode = sortMode === 'completed';
                const isNoDate = key === 'none';
                const groupBadge = !isCompletedMode && !isNoDate ? getDueBadge(key) : null;
                return (
                    <section className="ws-group" key={key}>
                        <h2 className="ws-group-head">
                            {isCompletedMode ? (
                                <>
                                    <span className="ws-group-badge ws-group-badge--completed">완료</span>
                                    <span className="ws-group-date">{formatCompletedDateLabel(key)}</span>
                                </>
                            ) : isNoDate ? (
                                <span className="ws-group-date">납기 미정</span>
                            ) : (
                                <>
                                    {groupBadge && (
                                        <span className={`ws-group-badge ${groupBadge.kind}`}>{groupBadge.text}</span>
                                    )}
                                    <span className="ws-group-date">{formatDueDateLabel(key)}</span>
                                </>
                            )}
                            <span className="ws-group-count">{list.length}개</span>
                        </h2>
                        <div className="ws-grid">
                            {list.map((it) => {
                                const completedByMe = isDoneFor(it.workerCompletions, myWorker);
                                const look = adminMode ? cardLook(token ? cards[it.orderNumber] : null) : null;
                                return (
                                    <Link
                                        key={it.orderNumber}
                                        to={`/m/worksheets/${encodeURIComponent(it.orderNumber)}`}
                                        state={{ siblings: siblingOrderNumbers }}
                                        className={`ws-grid-card${look ? ` ws-stmt ws-stmt--${look.tone}` : ''}`}
                                        onPointerDown={() => {
                                            rememberWorksheetListView();
                                            preloadWorksheetViewerChunk(true);
                                        }}
                                        onClick={() => rememberWorksheetListView()}
                                    >
                                        {look?.alert && (
                                            <span className={`ws-stmt-mark ws-stmt-mark--alert${look.done ? ' is-beside' : ''}`} role="img" aria-label="견적 요청됨">
                                                <svg viewBox="0 0 24 24" aria-hidden="true">
                                                    <path d="M12 5v9" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" />
                                                    <circle cx="12" cy="19" r="1.9" fill="currentColor" />
                                                </svg>
                                            </span>
                                        )}
                                        {look?.done && (
                                            <span className="ws-stmt-mark" role="img" aria-label="명세서 완료">
                                                <svg viewBox="0 0 24 24" aria-hidden="true">
                                                    <path d="M6 12.5l4 4 8-9" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
                                                </svg>
                                            </span>
                                        )}
                                        <WorksheetThumbnail
                                            pdfUrl={it.worksheetPdfUrl}
                                            thumbnailUrl={it.worksheetThumbnailUrl}
                                            completed={!adminMode && (isCompletedMode || completedByMe)}
                                            evidenceCount={it.evidenceCount || 0}
                                        />
                                        <div className="ws-thumb-meta">
                                            <div className="ws-thumb-company">
                                                {it.companyName || '거래처 미상'}
                                            </div>
                                            {look?.text && <div className="ws-stmt-text">{look.text}</div>}
                                            {isCompletedMode && !adminMode && it.deletedAt && (
                                                <div className="ws-thumb-sub">
                                                    <span className="ws-thumb-completed-rel">
                                                        {formatCompletedRelative(it.deletedAt)} 완료
                                                    </span>
                                                </div>
                                            )}
                                        </div>
                                    </Link>
                                );
                            })}
                        </div>
                    </section>
                );
            })}

            {!loading && sortMode === 'completed' && (doneHasMore || doneLoadingMore) && (
                <div className="ws-load-more" ref={doneSentinelRef}>
                    <button
                        type="button"
                        className="ws-load-more-btn"
                        onClick={loadMoreDone}
                        disabled={doneLoadingMore}
                    >
                        {doneLoadingMore ? '불러오는 중…' : '이전 30일 더보기'}
                    </button>
                    <span className="ws-load-more-hint">최근 {donePages * 30}일치 표시 중</span>
                </div>
            )}


            {devTab.open && <DevTab onClose={devTab.close} />}

            {askAdmin && (
                <AdminPasscode
                    onClose={() => setAskAdmin(false)}
                    onOk={() => { setAskAdmin(false); switchAdminMode(myWorker); if (token) startAtTop(); else goLogin(); }}
                />
            )}
            {showWorkerModal && (
                <div
                    className="ws-dept-modal-backdrop"
                    onClick={() => {
                        // 직원 미설정 상태에서 백드롭 클릭으로 닫으면 mineOnly 자동 해제 — 무한 모달 방지.
                        setShowWorkerModal(false);
                        if (!worker && mineOnly) setMineOnly(false);
                    }}
                >
                    <div className="ws-dept-modal" onClick={(e) => e.stopPropagation()}>
                        <h2>내 정보 설정</h2>
                        <p className="ws-dept-modal-desc">
                            이 휴대폰을 쓰는 본인 이름을 선택하세요. 워처 분배함에서 본인 슬롯에 꽂힌 지시서만 보이고,
                            [작업완료] 를 누르면 같은 슬롯 동료에게서도 사라집니다.
                            책상에 둔 태블릿은 아래에서 부서를 고르세요.
                        </p>
                        <div className="ws-dept-quick-chips-label">휴대폰 (본인 이름)</div>
                        <div className="ws-dept-quick-chips">
                            {ALL_WORKERS.map((name) => (
                                <button
                                    key={name}
                                    type="button"
                                    className={`ws-dept-quick-chip ${workerDraft === name ? 'active' : ''}`}
                                    onClick={() => setWorkerDraft(devTab.tap(name) ? (worker || '') : name)}
                                >{name}</button>
                            ))}
                        </div>
                        <div className="ws-dept-quick-chips-label">책상 태블릿 (부서로 설정)</div>
                        <div className="ws-dept-quick-chips">
                            {DEPT_TABLETS.map((t) => (
                                <button
                                    key={t.name}
                                    type="button"
                                    className={`ws-dept-quick-chip ${workerDraft === t.name ? 'active' : ''}`}
                                    onClick={() => setWorkerDraft(t.name)}
                                >{t.label}</button>
                            ))}
                        </div>
                        <div className="ws-dept-modal-actions">
                            <button
                                type="button"
                                className="ws-dept-modal-cancel"
                                onClick={() => {
                                    setShowWorkerModal(false);
                                    if (!worker && mineOnly) setMineOnly(false);
                                }}
                            >취소</button>
                            <button
                                type="button"
                                className="ws-dept-modal-confirm"
                                onClick={submitWorker}
                                disabled={!workerDraft.trim()}
                            >저장</button>
                        </div>
                    </div>
                </div>
            )}

            {!showWorkerModal && !showPushModal && !askAdmin && <QuoteAskPopup worker={worker} syncedAt={lastSyncedAt} />}

            {showPushModal && (
                <div className="ws-dept-modal-backdrop" onClick={() => setShowPushModal(false)}>
                    <div className="ws-dept-modal" onClick={(e) => e.stopPropagation()}>
                        <h2>지시서 변경 푸시알림</h2>
                        <p className="ws-dept-modal-desc">
                            지시서가 재업로드로 변경(납기 변경 포함)되면 이 기기로 알림을 보냅니다.
                            처음 올라온 지시서(신규)는 알림이 오지 않습니다.
                        </p>
                        {/* 모달 배경이 흰색이라 목록용 .ws-mine-text(거의 흰색)를 쓰면 글씨가 안 보인다.
                            전용 클래스로 어두운 글씨 + 선택 카드 형태로 분리. */}
                        <div className="ws-push-options">
                            <label className={`ws-push-option${pushMode === 'all' ? ' active' : ''}`}>
                                <input
                                    type="radio"
                                    name="pushMode"
                                    className="ws-push-radio"
                                    checked={pushMode === 'all'}
                                    disabled={pushBusy}
                                    onChange={() => handlePushModeChange('all')}
                                />
                                <span className="ws-push-option-text">전체 알림 받기</span>
                            </label>
                            <label
                                className={`ws-push-option${pushMode === 'mine' ? ' active' : ''}${!myWorker ? ' disabled' : ''}`}
                            >
                                <input
                                    type="radio"
                                    name="pushMode"
                                    className="ws-push-radio"
                                    checked={pushMode === 'mine'}
                                    disabled={pushBusy || !myWorker}
                                    onChange={() => handlePushModeChange('mine')}
                                />
                                <span className="ws-push-option-text">
                                    내 지시서만 알림받기
                                    {!myWorker && <span className="ws-push-option-note"> (담당자 먼저 설정)</span>}
                                </span>
                            </label>
                            <label className={`ws-push-option${pushMode === 'off' ? ' active' : ''}`}>
                                <input
                                    type="radio"
                                    name="pushMode"
                                    className="ws-push-radio"
                                    checked={pushMode === 'off'}
                                    disabled={pushBusy}
                                    onChange={() => handlePushModeChange('off')}
                                />
                                <span className="ws-push-option-text">알림 끄기</span>
                            </label>
                        </div>
                        {pushMsg && <p className="ws-dept-modal-desc">{pushMsg}</p>}
                        <div className="ws-dept-modal-actions">
                            <button
                                type="button"
                                className="ws-dept-modal-confirm"
                                onClick={() => setShowPushModal(false)}
                            >닫기</button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
