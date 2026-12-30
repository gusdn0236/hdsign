import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import WorksheetThumbnail from '../../components/common/WorksheetThumbnail.jsx';
import KakaoShareButton from '../../components/common/KakaoShareButton.jsx';
import PrintCopiesPicker from '../../components/common/PrintCopiesPicker.jsx';
import { safeFileName } from '../../utils/shareImage.js';
import { fetchCompletedPages, fetchCompletedPage, appendUnique } from '../../utils/completedPages.js';
import { ALL_WORKERS, matchesWorker, isDoneFor, completedViaQr } from '../../data/workers.js';
import { getStoredWorker as readWorker, setStoredWorker as writeWorker } from '../../data/workerStorage.js';
import {
    sendPrintRequest,
    cancelPrintRequest,
    getTrackedPrintRequest,
    subscribePrintRequests,
} from '../../utils/printRequest.js';
import { FieldCardsSkeleton } from '../../components/common/Skeleton.jsx';
import './FieldViewer.css';

// 현장 PC 사이드바 뷰어 — Chrome --app=https://.../field 로 띄워 화면 한쪽에 박아두는 용도.
// 모바일 뷰어와 같은 endpoint(/api/public/worksheets, /worker-complete) 를 그대로 쓰고,
// [FS에서 열기] 만 로컬 에이전트(127.0.0.1) 에게 위임해 거래처 네트워크 폴더에서
// .fs 파일을 찾아 FlexiSIGN 으로 실행한다.

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:8080';
const AGENT_URL = import.meta.env.VITE_HDSIGN_AGENT_URL || 'http://127.0.0.1:17345';
// "내 지시서만 보기" 체크 상태 — 켜면 본인 부서 슬롯에 잡힌 지시서만 보임(미설정 시 기본 켜짐).
const MYONLY_KEY = 'hdsign_field_myonly';
function readMyOnly() {
    try {
        const v = localStorage.getItem(MYONLY_KEY);
        return v === null ? true : v === '1';   // 기본값: 켜짐
    } catch { return true; }
}
function writeMyOnly(value) {
    try { localStorage.setItem(MYONLY_KEY, value ? '1' : '0'); } catch { /* ignore */ }
}

function formatShortDate(dateStr) {
    if (!dateStr) return '';
    const d = new Date(dateStr + 'T00:00:00');
    if (Number.isNaN(d.getTime())) return dateStr;
    const dow = ['일', '월', '화', '수', '목', '금', '토'][d.getDay()];
    return `${d.getMonth() + 1}/${d.getDate()} (${dow})`;
}

function getDueBadge(dateStr) {
    if (!dateStr) return null;
    const d = new Date(dateStr + 'T00:00:00');
    if (Number.isNaN(d.getTime())) return null;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const diff = Math.round((d.getTime() - today.getTime()) / 86400000);
    if (diff < 0) return { kind: 'overdue', text: `${-diff}일 지남` };
    if (diff === 0) return { kind: 'today', text: '오늘' };
    if (diff === 1) return { kind: 'tomorrow', text: '내일' };
    return null;
}

// PDF24 자동저장 시각값 파일명(예: 260617_101021, 2026-06-17 10-10-21) 판별 —
// 현장 에이전트 _PDF24_TIMESTAMP_RE 와 동일 패턴. 시각값이면 이름으로 .fs 를 특정
// 못 하므로(재인쇄 필요) 주황으로 친다. 실제 이름(예: 'GATE2간판')으로 시작만 하고
// 뒤에 글자가 더 붙은 건 매치 안 돼 초록 유지(예: '260610 디아이엔에이크림(주)…').
const PDF24_TIMESTAMP_RE = /^(?:(\d{4})-(\d{2})-(\d{2})[ _-](\d{2})-(\d{2})-(\d{2})|(?:\d{2}|\d{4})(\d{2})(\d{2})[ _-]?(\d{2})(\d{2})(\d{2}))(?:[ _-]\w+|\s*\(\d+\))?$/;

// 썸네일 우상단 상태 점 판정. 초록=[FS에서 열기]가 열림 — UID 도장(originalFsUid)이
// 있으면 이름 바뀌어도 ADS UID로 정확 매칭, 없어도 PDF 파일명이 실제 이름이면 에이전트가
// 이름매칭으로 그 .fs 를 찾아 연다(오디 사례). 주황=재인쇄 필요 — UID 없고 PDF명이
// 시각값이거나 아예 없어 이름으로 .fs 를 특정 못 함(한국컷팅·원디자인 사례).
function fsThumbOpenable(it) {
    if (it.originalFsUid && String(it.originalFsUid).trim()) return true;
    const pdf = (it.originalPdfFilename || '').trim();
    if (!pdf) return false;
    const stem = pdf.replace(/\.[^.\\/]+$/, '');
    return !PDF24_TIMESTAMP_RE.test(stem);
}

export default function FieldViewer() {
    const [items, setItems] = useState([]);
    // 발주관리 '작업완료' 탭(=deletedAt != null) 의 주문들. 보관 3년, 목록은 30일씩 받는다.
    const [completedItems, setCompletedItems] = useState([]);
    const donePagesRef = useRef(1);                       // 펼친 30일 페이지 수(폴링도 이만큼 다시 받음)
    const [donePages, setDonePages] = useState(1);
    const [doneHasMore, setDoneHasMore] = useState(false);
    const [doneLoadingMore, setDoneLoadingMore] = useState(false);
    const doneLoadingMoreRef = useRef(false);
    const doneSentinelRef = useRef(null);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [error, setError] = useState('');
    const [tab, setTab] = useState('active'); // 'active' | 'done'
    const [dateFilter, setDateFilter] = useState('all'); // 'all'|'overdue'|'today'|'3days'
    const [companyFilter, setCompanyFilter] = useState('ALL');
    const [searchTerm, setSearchTerm] = useState('');
    const [worker, setWorker] = useState(() => readWorker());
    const [myOnly, setMyOnly] = useState(() => readMyOnly());
    const [showWorkerModal, setShowWorkerModal] = useState(false);
    const [workerDraft, setWorkerDraft] = useState('');
    const [openingFs, setOpeningFs] = useState(null);     // orderNumber 진행중
    const [openingFolder, setOpeningFolder] = useState(null); // orderNumber 진행중
    const [completing, setCompleting] = useState(null);   // orderNumber 진행중
    const [toast, setToast] = useState(null);             // {kind, text}
    const [confirmAction, setConfirmAction] = useState(null); // {message, confirmText, onConfirm}
    const [selectedIndex, setSelectedIndex] = useState(-1);   // 키보드 선택 카드(검색→↓ 로 진입)
    // '여시겠습니까?' 확인창 — { item }. openChoice 로 [FS에서 열기]/[폴더열기] 중 선택.
    const [openConfirm, setOpenConfirm] = useState(null);
    const [openChoice, setOpenChoice] = useState('fs'); // 'fs'=FS에서 열기(기본) | 'folder'=폴더열기
    const aliveRef = useRef(true);
    const cardsRef = useRef(null);
    const searchInputRef = useRef(null);
    // '여시겠습니까?' 확인창 arm 플래그 — 확인창을 띄운 그 키를 한 번 뗀 뒤(keyup)에만
    // Enter 확정을 허용한다. askOpen 에서 false 로 리셋 → 항상 켜진 keyup 리스너가 true 로.
    const confirmArmRef = useRef(false);
    // 완료/취소 낙관적 갱신이 일어날 때마다 +1. 백그라운드 폴링 fetch 가 시작 시점의
    // 값과 응답 시점의 값이 다르면(=폴링이 도는 사이 사용자가 완료/취소를 누름) 그 응답은
    // 옛 데이터라 버린다 — 방금 누른 [완료]가 폴링 응답에 덮여 되돌아가는 race 방지.
    const mutationGenRef = useRef(0);

    const fetchList = useCallback(async ({ manual = false, silent = false } = {}) => {
        if (manual) setRefreshing(true);
        const genAtStart = mutationGenRef.current;
        try {
            // 작업중(IN_PROGRESS) + 작업완료(deletedAt != null) 를 병렬 fetch. 각각 별도 엔드포인트.
            const [activeRes, done] = await Promise.all([
                fetch(`${BASE_URL}/api/public/worksheets?_=${Date.now()}`, { cache: 'no-store' }),
                // 작업완료 — 지금까지 펼친 30일 페이지들만(기본 최근 30일).
                fetchCompletedPages(`${BASE_URL}/api/public/worksheets/completed?_=${Date.now()}`,
                    donePagesRef.current, { cache: 'no-store' }),
            ]);
            if (!activeRes.ok) {
                const body = await activeRes.json().catch(() => ({}));
                throw new Error(body.message || '목록을 불러오지 못했습니다.');
            }
            const activeData = await activeRes.json();
            const doneData = done.items;
            if (!aliveRef.current) return;
            // 백그라운드 폴링이 도는 사이 사용자가 완료/취소를 눌렀으면, 그 낙관적 갱신을
            // 폴링이 가져온 옛 데이터로 덮어쓰지 않도록 이번 응답은 버린다(다음 폴링이 반영).
            if (silent && mutationGenRef.current !== genAtStart) return;
            setItems(Array.isArray(activeData) ? activeData : []);
            setCompletedItems(Array.isArray(doneData) ? doneData : []);
            setDoneHasMore(done.hasMore);
            setError('');
        } catch (err) {
            if (!aliveRef.current) return;
            // 백그라운드 폴링 실패는 화면에 노출하지 않는다 — 일시적 네트워크 끊김에
            // 에러 배너가 깜빡이는 잡음 방지. 마지막 정상 목록을 그대로 두고 다음 폴링이 복구.
            if (!silent) setError(err.message || '오류가 발생했습니다.');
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
        // 도는 중인 폴링 응답(옛 페이지 수 기준)이 방금 붙인 목록을 덮지 않게 — 기존 race 가드 재사용.
        mutationGenRef.current += 1;
        try {
            const page = donePagesRef.current;
            const r = await fetchCompletedPage(`${BASE_URL}/api/public/worksheets/completed?_=${Date.now()}`,
                page, { cache: 'no-store' });
            if (!aliveRef.current) return;
            setCompletedItems((prev) => appendUnique(prev, r.items));
            donePagesRef.current = page + 1;
            setDonePages(page + 1);
            setDoneHasMore(r.hasMore);
        } catch (err) {
            if (aliveRef.current) setToast({ kind: 'error', text: err.message || '이전 작업완료를 불러오지 못했습니다.' });
        } finally {
            doneLoadingMoreRef.current = false;
            if (aliveRef.current) setDoneLoadingMore(false);
        }
    }, []);

    // 목록 끝 감지점이 화면에 닿으면 자동으로 이전 30일 로드(무한 스크롤).
    useEffect(() => {
        const el = doneSentinelRef.current;
        if (!el || !doneHasMore || tab !== 'done') return undefined;
        const io = new IntersectionObserver((entries) => {
            if (entries.some((e) => e.isIntersecting)) loadMoreDone();
        }, { rootMargin: '300px' });
        io.observe(el);
        return () => io.disconnect();
    });

    // 현장 뷰어 전용 — launcher.vbs 가 띄우는 브라우저 --app 창은 페이지 파비콘을
    // 작업표시줄/제목줄 아이콘으로 쓴다. 사이트 기본 파비콘(검정 HD 로고) 대신
    // 연파랑 로고로 바꿔, 사무실 지시서 프로그램과 헷갈리지 않게 한다.
    useEffect(() => {
        const prevTitle = document.title;
        document.title = 'HD사인 현장';
        const links = Array.from(document.querySelectorAll("link[rel~='icon']"));
        const restore = links.map((l) => ({ l, href: l.getAttribute('href'), type: l.getAttribute('type') }));
        let ours = links;
        if (ours.length === 0) {
            const l = document.createElement('link');
            l.setAttribute('rel', 'icon');
            document.head.appendChild(l);
            ours = [l];
        }
        ours.forEach((l) => {
            l.setAttribute('type', 'image/png');
            l.setAttribute('href', '/favicon-field-192.png');
        });
        return () => {
            document.title = prevTitle;
            restore.forEach(({ l, href, type }) => {
                if (href) l.setAttribute('href', href); else l.removeAttribute('href');
                if (type) l.setAttribute('type', type); else l.removeAttribute('type');
            });
        };
    }, []);

    useEffect(() => {
        aliveRef.current = true;
        fetchList();
        // 백→포 복귀(작업표시줄 클릭/창 활성화) 시 1회 새로고침 + 검색창 자동 포커스 — 바로 키보드 입력 가능.
        // 모달이 떠 있을 때만 양보(모달이 focus 주인). 직전에 거래처를 열어 카드가 선택돼 남아 있어도
        // 작업표시줄로 다시 켜면 선택을 풀고 검색창에 포커스한다 — 언제 켜도 바로 검색할 수 있도록.
        const focusSearchSoon = () => {
            // 약간 지연 — 브라우저가 창 활성화 직후 처리하는 native focus 와 충돌하지 않도록.
            window.setTimeout(() => {
                const el = searchInputRef.current;
                if (!el) return;
                // 확인/담당자 모달이 떠 있으면 그쪽이 focus 주인 — 가로채지 않는다.
                if (document.querySelector('.fv-modal-bg')) return;
                // 직전에 키보드/열기로 골라둔 카드 선택은 해제 — 검색창부터 새로 시작(↓ 가 0번부터,
                // 엉뚱한 카드가 강조된 채 남지 않음). 이게 없으면 .fv-card.selected 가 남아
                // 다음번 작업표시줄 클릭 때 포커스가 안 잡혔다.
                setSelectedIndex(-1);
                el.focus();
                el.select?.();
                // 검색창에 포커스가 갈 때마다 로컬 에이전트에 "전면 창 IME 를 한글로" 요청 —
                // 작업자가 한/영 키를 안 눌러도 늘 한글이 먼저 쳐지게. 웹 JS 로는 OS IME 를 못
                // 바꾸므로 에이전트(IMM32)가 처리. 에이전트 없거나 실패해도 무해(조용히 무시).
                fetch(`${AGENT_URL}/ime-korean`, {
                    method: 'POST',
                    mode: 'cors',
                    headers: { 'X-HDSign-Field': '1' },
                }).catch(() => {});
            }, 50);
        };
        const onVisible = () => {
            if (document.visibilityState === 'visible') {
                fetchList();
                focusSearchSoon();
            }
        };
        const onWindowFocus = () => focusSearchSoon();
        document.addEventListener('visibilitychange', onVisible);
        window.addEventListener('focus', onWindowFocus);
        // 현장 PC 는 항상 켜진 데스크톱(데이터 요금 무관) — 모바일 지시서에서 누른 [완료]가
        // 현장 화면에도 자동으로 반영되도록 주기적으로 목록을 다시 가져온다. 모바일 목록과 달리
        // 폴링을 켜는 이유. silent: 스피너·에러배너 없이 조용히 갱신. 창이 최소화돼 안 보일
        // 땐 건너뛰고, 다시 보이면 onVisible 이 즉시 1회 당겨오므로 공백 없이 이어진다.
        const pollTimer = window.setInterval(() => {
            if (document.visibilityState === 'visible') fetchList({ silent: true });
        }, 20000);
        // 초기 마운트에도 1회 포커스 — Chrome --app 으로 띄우자마자 키보드 입력 가능.
        focusSearchSoon();
        return () => {
            aliveRef.current = false;
            document.removeEventListener('visibilitychange', onVisible);
            window.removeEventListener('focus', onWindowFocus);
            window.clearInterval(pollTimer);
        };
    }, [fetchList]);

    const toastTimerRef = useRef(null);
    const showToast = useCallback((kind, text, ms = 4000, action = null) => {
        window.clearTimeout(toastTimerRef.current);
        setToast({ kind, text, action });
        toastTimerRef.current = window.setTimeout(() => setToast(null), ms);
    }, []);

    // 사무실 인쇄 요청(사용자 2026-12-15) — [🖨] 누르면 사무실 워처에 팝업, 누가 [인쇄하기] 누르면 여기 알림.
    const [printSending, setPrintSending] = useState(null); // 보내는 중인 orderNumber
    const [printPicker, setPrintPicker] = useState(null); // 장수 고르는 중인 지시서
    const [, setPrintTick] = useState(0);
    useEffect(() => subscribePrintRequests((evt) => {
        setPrintTick((n) => n + 1);
        const label = evt.req?.label || evt.orderNumber;
        if (evt.type === 'printed') {
            showToast('success', `🖨 '${label}' 지시서 인쇄됐어요${evt.req?.printedBy ? ` (${evt.req.printedBy})` : ''} — 사무실에서 가져가세요`, 15000);
        } else if (evt.type === 'dismissed') {
            showToast('warn', `'${label}' 인쇄 요청을 사무실에서 거절했어요`, 10000);
        } else if (evt.type === 'canceled') {
            showToast('warn', `'${label}' 인쇄 요청을 취소했어요`, 4000);
        } else if (evt.type === 'expired') {
            showToast('error', `'${label}' 인쇄 요청이 하루 동안 처리되지 않아 취소됐어요`, 8000);
        }
    }), [showToast]);
    // [인쇄] — 장수 고르는 창 먼저(사용자 2026-12-15)
    const handlePrintRequest = (it) => {
        if (!it.orderNumber || printSending) return;
        setPrintPicker(it);
    };
    const sendPrint = async (it, copies) => {
        setPrintPicker(null);
        const on = it.orderNumber;
        if (!on || printSending) return;
        const cancelAction = { label: '요청 취소', on, run: () => handlePrintCancel(on) };
        setPrintSending(on);
        try {
            const r = await sendPrintRequest(on, {
                requester: worker || '',
                source: 'FIELD',
                copies,
                label: it.companyName || it.title || on,
            });
            showToast('success', r.alreadyPending
                ? `${r.copies}장으로 바꿨어요 · 사무실에서 [인쇄하기]를 누르면 나와요`
                : `사무실에 ${r.copies}장 인쇄 요청을 보냈어요 · 인쇄되면 알려드릴게요`, 8000, cancelAction);
        } catch (err) {
            showToast('error', err.message || '인쇄 요청을 보내지 못했습니다.', 8000);
        } finally {
            setPrintSending(null);
        }
    };
    const handlePrintCancel = async (on) => {
        setToast(null);
        try {
            const ok = await cancelPrintRequest(on);
            if (!ok) showToast('warn', '이미 사무실에서 인쇄했어요', 5000);
        } catch (err) {
            showToast('error', err.message || '취소하지 못했습니다.', 6000);
        }
    };

    // '내 지시서만 보기' 가 켜져 있고 담당자가 설정돼 있을 때만 본인 슬롯에 잡힌 것만 보여준다.
    // 끄면(또는 담당자 미설정) 전 부서 전체가 다 보인다.
    const effectiveMyOnly = myOnly && !!worker;
    // 작업중(IN_PROGRESS) — myOnly 면 본인 슬롯만, 아니면 전부.
    const visibleActive = useMemo(() => {
        if (!effectiveMyOnly) return items;
        return items.filter((it) => matchesWorker(it.departmentSlots, worker));
    }, [items, effectiveMyOnly, worker]);
    // 작업완료(발주관리 '작업완료' 탭과 동일 = deletedAt != null) — myOnly 면 본인 슬롯만, 아니면 전부.
    const visibleDone = useMemo(() => {
        if (!effectiveMyOnly) return completedItems;
        return completedItems.filter((it) => matchesWorker(it.departmentSlots, worker));
    }, [completedItems, effectiveMyOnly, worker]);

    // 탭 선택 — 작업중 / 완료. 본인이 [완료] 버튼을 눌렀는지 여부는 더 이상 탭 분기에 영향 없음.
    // (완료 신고는 백엔드 per-worker 기록 → 홈페이지 '작업현황' 탭만 갱신.)
    const tabFiltered = tab === 'active' ? visibleActive : visibleDone;

    const dateFiltered = useMemo(() => {
        if (dateFilter === 'all') return tabFiltered;
        return tabFiltered.filter((it) => {
            if (typeof it.daysUntilDue !== 'number') return dateFilter === 'overdue' ? false : false;
            if (dateFilter === 'overdue') return it.daysUntilDue < 0;
            if (dateFilter === 'today') return it.daysUntilDue === 0;
            if (dateFilter === '3days') return it.daysUntilDue >= 0 && it.daysUntilDue <= 2;
            return true;
        });
    }, [tabFiltered, dateFilter]);

    const searchFiltered = useMemo(() => {
        const q = searchTerm.trim().toLowerCase();
        if (!q) return dateFiltered;
        return dateFiltered.filter((it) =>
            (it.companyName || '').toLowerCase().includes(q)
            || (it.title || '').toLowerCase().includes(q)
            || (it.orderNumber || '').toLowerCase().includes(q),
        );
    }, [dateFiltered, searchTerm]);

    const companyOptions = useMemo(() => {
        const counts = new Map();
        searchFiltered.forEach((it) => {
            if (it.companyName) counts.set(it.companyName, (counts.get(it.companyName) || 0) + 1);
        });
        return Array.from(counts.entries())
            .map(([name, count]) => ({ name, count }))
            .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    }, [searchFiltered]);

    // 거래처 옵션 풀에서 선택값이 사라지면 자동 ALL 로 리셋.
    useEffect(() => {
        if (companyFilter === 'ALL') return;
        if (!companyOptions.some((c) => c.name === companyFilter)) setCompanyFilter('ALL');
    }, [companyFilter, companyOptions]);

    const filtered = useMemo(() => {
        if (companyFilter === 'ALL') return searchFiltered;
        return searchFiltered.filter((it) => it.companyName === companyFilter);
    }, [searchFiltered, companyFilter]);

    // 정렬 — 작업중: 납기 임박순(null 납기는 뒤). 완료: 작업완료일(deletedAt) 최신순(없으면 worksheetUpdatedAt 폴백).
    const sorted = useMemo(() => {
        if (tab === 'done') {
            return [...filtered].sort((a, b) => {
                const ad = a.deletedAt || a.worksheetUpdatedAt || '';
                const bd = b.deletedAt || b.worksheetUpdatedAt || '';
                return bd.localeCompare(ad);
            });
        }
        return [...filtered].sort((a, b) => {
            const ad = a.dueDate || '9999-12-31';
            const bd = b.dueDate || '9999-12-31';
            if (ad !== bd) return ad < bd ? -1 : 1;
            return (b.worksheetUpdatedAt || '').localeCompare(a.worksheetUpdatedAt || '');
        });
    }, [filtered, tab]);

    // sorted 가 바뀌면(필터/검색/탭/새로고침) 선택 인덱스를 범위 안으로 정리.
    useEffect(() => {
        setSelectedIndex((i) => (i >= sorted.length ? -1 : i));
    }, [sorted.length]);

    // 검색어가 바뀌면 선택 해제 — 엉뚱한 카드가 강조된 채 남지 않도록.
    useEffect(() => { setSelectedIndex(-1); }, [searchTerm]);

    // 선택된 카드가 sticky 헤더에 가려지지 않게 스크롤. scrollIntoView 는 sticky 헤더 높이를
    // 모르기 때문에 카드가 헤더 뒤에 숨어도 '보인다'고 판단하거나, focus() 가 일으킨 스크롤과
    // 겹쳐 첫 카드가 헤더 밑으로 들어가던 문제 → 헤더 높이만큼 빼고 직접 스크롤한다.
    // 이미 다 보이는 위치면 아예 안 움직임(첫 카드 선택 시 불필요한 한 칸 밀림 제거).
    useEffect(() => {
        if (selectedIndex < 0) return;
        const el = cardsRef.current?.querySelector(`[data-card-index="${selectedIndex}"]`);
        if (!el) return;
        const header = document.querySelector('.fv-header');
        const headerH = header ? header.getBoundingClientRect().height : 0;
        const rect = el.getBoundingClientRect();
        const margin = 8;
        if (rect.top < headerH + margin) {
            // 카드 위쪽이 헤더에 가려짐 → 헤더 바로 아래로 내려오게.
            window.scrollBy({ top: rect.top - headerH - margin, behavior: 'smooth' });
        } else if (rect.bottom > window.innerHeight - margin) {
            // 카드 아래쪽이 화면 밖으로 벗어남 → 위로 끌어올림.
            window.scrollBy({ top: rect.bottom - window.innerHeight + margin, behavior: 'smooth' });
        }
    }, [selectedIndex]);

    const handleOpenFs = useCallback(async (it) => {
        // 에이전트가 거래처 폴더를 찾는 키는 networkFolderName(우선) → companyName(폴백) 순 — 둘 다
        // 없을 일은 거의 없다. originalPdfFilename 이 없는 옛 건도 막지 않는다: 에이전트가 .fs
        // 자동매칭 대신 거래처 폴더만 열어주므로(버튼이 죽어있는 것보다 낫다).
        if (!(it.networkFolderName || it.companyName)) {
            showToast(
                'warn',
                '거래처 정보가 비어 있어 폴더를 찾을 수 없는 지시서입니다.',
                5000,
            );
            return;
        }
        setOpeningFs(it.orderNumber);
        try {
            // POST + 커스텀 헤더 — 단순 GET fetch 로는 다른 사이트가 트리거 못 하도록(에이전트가
            // X-HDSign-Field 헤더 필수 + Origin 화이트리스트 검사. preflight 강제.)
            const res = await fetch(`${AGENT_URL}/open`, {
                method: 'POST',
                mode: 'cors',
                headers: {
                    'Content-Type': 'application/json',
                    'X-HDSign-Field': '1',
                },
                body: JSON.stringify({ orderNumber: it.orderNumber }),
            });
            if (!res.ok) {
                const body = await res.json().catch(() => ({}));
                throw new Error(body.message || `에이전트 응답 ${res.status}`);
            }
            const body = await res.json();
            if (body.opened) {
                showToast('success', `FlexiSIGN 으로 여는 중… (${body.matchedFile || it.originalPdfFilename})`);
            } else {
                showToast('warn', body.message || '파일을 찾지 못해 거래처 폴더를 열었습니다.', 5000);
            }
        } catch {
            showToast(
                'error',
                '에이전트 연결 실패 — 트레이의 HD사인 작업뷰어 프로그램이 켜져있는지 확인하세요.',
                6000,
            );
        } finally {
            setOpeningFs(null);
        }
    }, [showToast]);

    // [폴더열기] — 에이전트가 그 지시서의 .fs(찾으면) 가 든 폴더, 못 찾으면 거래처 폴더를 탐색기로 연다.
    const handleOpenFolder = useCallback(async (it) => {
        if (!(it.networkFolderName || it.companyName)) {
            showToast('warn', '거래처 정보가 비어 있어 폴더를 찾을 수 없는 지시서입니다.', 5000);
            return;
        }
        setOpeningFolder(it.orderNumber);
        try {
            const res = await fetch(`${AGENT_URL}/open-folder`, {
                method: 'POST',
                mode: 'cors',
                headers: {
                    'Content-Type': 'application/json',
                    'X-HDSign-Field': '1',
                },
                body: JSON.stringify({ orderNumber: it.orderNumber }),
            });
            if (!res.ok) {
                const body = await res.json().catch(() => ({}));
                throw new Error(body.message || `에이전트 응답 ${res.status}`);
            }
            const body = await res.json();
            if (body.opened) {
                showToast('success', body.message || '폴더를 열었습니다.');
            } else {
                showToast('warn', body.message || '폴더를 열지 못했습니다.', 5000);
            }
        } catch {
            showToast(
                'error',
                '에이전트 연결 실패 — 트레이의 HD사인 작업뷰어 프로그램이 켜져있는지 확인하세요.',
                6000,
            );
        } finally {
            setOpeningFolder(null);
        }
    }, [showToast]);

    // 키보드로 지시서 열기 — Enter 로 '여시겠습니까?' 확인창을 띄운다. 확인창에서 ←/→ 로
    // [FS에서 열기]/[폴더열기] 를 고르고 Enter 로 실행. preferChoice 로 처음 선택을 정한다
    // (카드 ↓ 선택·라이트박스 = FS, 카드 [폴더열기] 버튼 키보드 활성화 = 폴더). 카드 키보드
    // 조작·라이트박스·카드 버튼(키보드 활성화)이 모두 같은 함수를 쓴다 — 키보드로 열 땐 늘
    // 확인창을 거치고, 마우스 클릭만 곧바로 실행. 거래처 정보가 없으면 어느 쪽도 폴더를 못
    // 찾으므로 바로 handleOpenFs 가 안내 토스트를 띄운다.
    const askOpen = useCallback((it, preferChoice = 'fs') => {
        if (!it) return;
        const fsReady = !!(it.networkFolderName || it.companyName);
        if (!fsReady) {
            handleOpenFs(it);
            return;
        }
        setOpenChoice(preferChoice === 'folder' ? 'folder' : 'fs');
        // 확인창을 띄운 그 Enter 로는 확정 못 하게 — 키를 한 번 떼야(keyup) arm 된다.
        confirmArmRef.current = false;
        setOpenConfirm({ item: it });
    }, [handleOpenFs]);

    // 확인창에서 고른 동작 실행 — 기본 Enter=FS, →+Enter=폴더.
    const runOpenChoice = useCallback((choice) => {
        const it = openConfirm?.item;
        setOpenConfirm(null);
        if (!it) return;
        if (choice === 'folder') handleOpenFolder(it);
        else handleOpenFs(it);
    }, [openConfirm, handleOpenFolder, handleOpenFs]);

    // 돋보기 — 지시서를 새 브라우저 창(팝업)으로 띄운다. 모달이 아니라 별도 창이라, 다 본 뒤
    // 그 창을 닫아도 사이드바(현장 프로그램)는 그대로 살아 있고, 사이드바 닫기버튼과 헷갈릴
    // 일도 없다. PDF 는 전용 뷰어(/field/zoom — 휠 확대/축소·드래그 이동)로, 화면 중앙에 띄우고
    // PDF 비율에 맞춰 창 크기를 맞춘다(뷰어가 로드 후 보정). 이미지뿐이면 브라우저 기본 뷰어로.
    const openEnlarged = useCallback((it) => {
        const url = it.worksheetPdfUrl || it.worksheetThumbnailUrl;
        if (!url) {
            showToast('warn', '확대해서 볼 지시서가 아직 없습니다.', 4000);
            return;
        }
        // 화면 중앙 + 세로형 지시서 기본 크기(A4 세로 ≈ 0.71). 뷰어가 실제 비율로 다시 맞춘다.
        const sw = window.screen.availWidth;
        const sh = window.screen.availHeight;
        const sl = window.screen.availLeft || 0;
        const st = window.screen.availTop || 0;
        const h = Math.round(sh * 0.92);
        const w = Math.round(Math.min(h * 0.72, sw * 0.92));
        const left = Math.round(sl + (sw - w) / 2);
        const top = Math.round(st + (sh - h) / 2);
        const feat = `popup,width=${w},height=${h},left=${left},top=${top}`;
        if (it.worksheetPdfUrl) {
            const viewer = `${window.location.origin}/field/zoom?src=${encodeURIComponent(url)}`;
            window.open(viewer, '_blank', feat);
        } else {
            window.open(url, '_blank', feat);
        }
    }, [showToast]);

    // 확인창 arm — 마운트 때부터 항상 듣는 keyup 리스너. 확인창을 띄운 키를 떼는 순간을
    // 절대 놓치지 않으려고 여기서 잡는다(아래 확인창 이펙트의 리스너는 저사양 현장 PC 에서
    // 늦게 붙어, 확인창을 연 그 Enter 의 keyup 을 지나치곤 했다 → 그래서 Enter 를 두 번
    // 눌러야 열렸다). askOpen 이 confirmArmRef 를 false 로 리셋 → 키를 한 번 떼면 true.
    useEffect(() => {
        const onUp = () => { confirmArmRef.current = true; };
        window.addEventListener('keyup', onUp);
        return () => window.removeEventListener('keyup', onUp);
    }, []);

    // '여시겠습니까?' 확인창 키 처리 — ←/→ 로 선택, Enter 실행, Esc 취소.
    // 라이트박스가 떠 있어도 이 확인창이 우선이며, 라이트박스 키 핸들러는 confirmActive 로 양보한다.
    // Enter 확정 조건 = 새로 누른 Enter(!e.repeat) + confirmArmRef(확인창을 연 키를 한 번 뗐음).
    // 확인창을 띄운 그 Enter keydown 이 갓 붙은 이 리스너에 그대로 잡히거나 누른 채 오토리피트가
    // 돌아도 arm 전이라 확정되지 않는다 → 확인창이 떠 있을 땐 Enter 한 번이면 열린다.
    useEffect(() => {
        if (!openConfirm) return undefined;
        const onKey = (e) => {
            if (e.key === 'Escape') { e.preventDefault(); setOpenConfirm(null); }
            else if (e.key === 'ArrowLeft') { e.preventDefault(); setOpenChoice('fs'); }
            else if (e.key === 'ArrowRight') { e.preventDefault(); setOpenChoice('folder'); }
            else if (e.key === 'Enter') {
                e.preventDefault();
                if (!e.repeat && confirmArmRef.current) runOpenChoice(openChoice);
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [openConfirm, openChoice, runOpenChoice]);

    // fv-cards 영역(검색창에서 ↓ 로 진입)에서의 키 처리.
    const handleCardsKeyDown = useCallback((e) => {
        // 확인창이 떠 있으면 그쪽 키 핸들러가 처리 — 카드 영역은 양보(중복 방지).
        if (openConfirm) return;
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            setSelectedIndex((i) => Math.min((i < 0 ? -1 : i) + 1, sorted.length - 1));
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setSelectedIndex((i) => {
                if (i <= 0) { searchInputRef.current?.focus({ preventScroll: true }); return -1; }
                return i - 1;
            });
        } else if (e.key === 'Enter') {
            if (selectedIndex >= 0 && selectedIndex < sorted.length) {
                e.preventDefault();
                askOpen(sorted[selectedIndex]);
            }
        }
    }, [sorted, selectedIndex, askOpen, openConfirm]);

    const handleComplete = useCallback((it) => {
        if (!worker) {
            setWorkerDraft('');
            setShowWorkerModal(true);
            return;
        }
        setConfirmAction({
            message: `[${it.title || it.orderNumber}] 완료하시겠습니까?`,
            confirmText: '완료',
            onConfirm: async () => {
                setCompleting(it.orderNumber);
                try {
                    const res = await fetch(
                        `${BASE_URL}/api/public/worksheets/${encodeURIComponent(it.orderNumber)}/worker-complete`,
                        {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ worker }),
                        },
                    );
                    if (!res.ok) {
                        const body = await res.json().catch(() => ({}));
                        throw new Error(body.message || '완료 신고 실패');
                    }
                    // 낙관적 갱신 — 다음 fetch 까지 기다리지 않고 [완료]→[완료취소하기] 로 즉시 토글.
                    // (탭 이동 없음 — 완료 신고는 홈페이지 작업현황 탭만 갱신.)
                    // gen 을 올려, 진행 중이던 폴링 응답이 이 갱신을 덮어쓰지 못하게 한다.
                    mutationGenRef.current += 1;
                    const stamp = new Date().toISOString();
                    setItems((prev) => prev.map((p) => p.orderNumber === it.orderNumber
                        ? {
                            ...p,
                            workerCompletions: [
                                ...(p.workerCompletions || []),
                                { worker, completedAt: stamp },
                            ],
                        }
                        : p));
                    showToast('success', '완료 신고 — 사무실에 알림이 갔습니다.');
                } catch (err) {
                    showToast('error', err.message || '완료 신고 실패');
                } finally {
                    setCompleting(null);
                }
            },
        });
    }, [worker, showToast]);

    const handleUncomplete = useCallback((it) => {
        if (!worker) return;
        setConfirmAction({
            message: `[${it.title || it.orderNumber}] 완료를 취소하시겠습니까?`,
            confirmText: '취소',
            onConfirm: async () => {
                setCompleting(it.orderNumber);
                try {
                    const res = await fetch(
                        `${BASE_URL}/api/public/worksheets/${encodeURIComponent(it.orderNumber)}/worker-uncomplete`,
                        {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ worker }),
                        },
                    );
                    if (!res.ok) {
                        const body = await res.json().catch(() => ({}));
                        throw new Error(body.message || '완료 취소 실패');
                    }
                    // gen 을 올려, 진행 중이던 폴링 응답이 이 갱신을 덮어쓰지 못하게 한다.
                    mutationGenRef.current += 1;
                    setItems((prev) => prev.map((p) => p.orderNumber === it.orderNumber
                        ? {
                            ...p,
                            workerCompletions: (p.workerCompletions || []).filter((c) => c.worker !== worker),
                        }
                        : p));
                    showToast('success', '완료를 취소했습니다.');
                } catch (err) {
                    showToast('error', err.message || '완료 취소 실패');
                } finally {
                    setCompleting(null);
                }
            },
        });
    }, [worker, showToast]);

    const submitWorker = () => {
        const v = (workerDraft || '').trim();
        if (!v) return;
        setWorker(v);
        writeWorker(v);
        setShowWorkerModal(false);
    };

    const counts = useMemo(() => ({
        active: visibleActive.length,
        done: visibleDone.length,
    }), [visibleActive, visibleDone]);

    const toggleMyOnly = useCallback(() => {
        const next = !myOnly;
        setMyOnly(next);
        writeMyOnly(next);
        // 켜려는데 담당자가 없으면 — 먼저 담당자부터 고르게 안내(설정 안 하면 필터가 무의미).
        if (next && !worker) {
            setWorkerDraft('');
            setShowWorkerModal(true);
        }
    }, [myOnly, worker]);

    return (
        <div className="fv-page">
            <header className="fv-header">
                <div className="fv-header-row">
                    <h1 className="fv-title">현장 지시서</h1>
                    <div className="fv-header-actions">
                        <button
                            type="button"
                            className={`fv-refresh${refreshing ? ' spinning' : ''}`}
                            onClick={() => fetchList({ manual: true })}
                            disabled={refreshing}
                            aria-label="새로고침"
                        >
                            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M13.5 8a5.5 5.5 0 1 1-1.611-3.889" />
                                <path d="M13.5 2.5v3h-3" />
                            </svg>
                            <span>{refreshing ? '갱신 중…' : '새로고침'}</span>
                        </button>
                    </div>
                </div>

                <div className="fv-tabs" role="tablist">
                    <button
                        role="tab"
                        type="button"
                        aria-selected={tab === 'active'}
                        className={`fv-tab${tab === 'active' ? ' on' : ''}`}
                        onClick={() => setTab('active')}
                    >
                        작업중 <span className="fv-tab-count">{counts.active}</span>
                    </button>
                    <button
                        role="tab"
                        type="button"
                        aria-selected={tab === 'done'}
                        className={`fv-tab${tab === 'done' ? ' on' : ''}`}
                        onClick={() => setTab('done')}
                    >
                        완료 <span className="fv-tab-count">{counts.done}</span>
                    </button>
                </div>

                <div className="fv-filters">
                    <select
                        className="fv-select"
                        value={dateFilter}
                        onChange={(e) => setDateFilter(e.target.value)}
                        aria-label="납기 필터"
                    >
                        <option value="all">전체 납기</option>
                        <option value="overdue">지난 납기</option>
                        <option value="today">오늘</option>
                        <option value="3days">3일내</option>
                    </select>
                    <select
                        className="fv-select"
                        value={companyFilter}
                        onChange={(e) => setCompanyFilter(e.target.value)}
                        aria-label="거래처 필터"
                    >
                        <option value="ALL">전체 거래처 ({searchFiltered.length})</option>
                        {companyOptions.map(({ name, count }) => (
                            <option key={name} value={name}>{name} ({count})</option>
                        ))}
                    </select>
                </div>

                <div className="fv-search">
                    <span className="fv-search-icon" aria-hidden="true">
                        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                            <circle cx="7" cy="7" r="4.5" />
                            <path d="M10.5 10.5L13.5 13.5" />
                        </svg>
                    </span>
                    <input
                        ref={searchInputRef}
                        type="search"
                        className="fv-search-input"
                        placeholder="거래처/주문번호/제목 검색 (↓ 로 목록 이동)"
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'ArrowDown') {
                                e.preventDefault();
                                if (sorted.length > 0) {
                                    // 이미 키보드로 골라둔 카드가 있으면 그 자리에서 이어서 —
                                    // 0번(맨 위)으로 되돌리지 않는다.
                                    setSelectedIndex((i) => (i >= 0 && i < sorted.length ? i : 0));
                                    // preventScroll — focus() 기본 동작이 fv-cards 컨테이너를
                                    // 보이게 하려 페이지를 한 칸 밀어 첫 카드가 헤더에 가려지던 문제 차단.
                                    cardsRef.current?.focus({ preventScroll: true });
                                }
                            }
                        }}
                    />
                    {searchTerm && (
                        <button
                            type="button"
                            className="fv-search-clear"
                            onClick={() => setSearchTerm('')}
                            aria-label="검색어 지우기"
                        >×</button>
                    )}
                </div>

                <div className="fv-worker-row">
                    <label className={`fv-myonly${myOnly ? ' on' : ''}`} title="끄면 타 부서 지시서까지 전체가 보입니다">
                        <input
                            type="checkbox"
                            checked={myOnly}
                            onChange={toggleMyOnly}
                        />
                        <span>내 지시서만 보기</span>
                    </label>
                    <button
                        type="button"
                        className="fv-worker-chip"
                        onClick={() => { setWorkerDraft(worker || ''); setShowWorkerModal(true); }}
                    >
                        <span className="fv-worker-prefix">담당</span>
                        <span className="fv-worker-text">{worker || '미설정'}</span>
                    </button>
                </div>
            </header>

            <main className="fv-main">
                {loading && <FieldCardsSkeleton />}
                {!loading && error && <div className="fv-empty error">{error}</div>}
                {!loading && !error && sorted.length === 0 && (
                    <div className="fv-empty">
                        {tab === 'done' ? '작업완료된 지시서가 없습니다.' : '표시할 지시서가 없습니다.'}
                    </div>
                )}

                <div
                    className="fv-cards"
                    ref={cardsRef}
                    tabIndex={-1}
                    onKeyDown={handleCardsKeyDown}
                >
                    {sorted.map((it, idx) => {
                        const dueBadge = getDueBadge(it.dueDate);
                        // 거래처 폴더는 networkFolderName 우선·companyName 폴백으로 에이전트가 찾는다.
                        // 버튼 활성 조건은 그 둘 중 하나만 있으면 OK — .fs 경로/원본 PDF명이 없는 옛 건은
                        // .fs 자동매칭 대신 거래처 폴더만 열림(에이전트가 처리).
                        const fsReady = !!(it.networkFolderName || it.companyName);
                        // originalFsPath(워처가 못 박은 .fs 전체 경로) 나 originalPdfFilename 이 있으면
                        // 자동매칭 가능 — 둘 다 없는 옛 건은 버튼은 살리되 안내만 다르게(거래처 폴더만 열림).
                        const fsAutoMatch = fsReady && !!(it.originalFsPath || it.originalPdfFilename);
                        const isCompleted = isDoneFor(it.workerCompletions, worker);   // 본인 완료 또는 QR 기계
                        // QR 기계로만 끝난 건 — 본인 이름 기록이 없어 여기서 취소 못 함(취소는 사무실에서).
                        const qrOnly = isCompleted && completedViaQr(it.workerCompletions, worker)
                            && !it.workerCompletions.some((c) => c.worker === worker);
                        const opening = openingFs === it.orderNumber;
                        const openingDir = openingFolder === it.orderNumber;
                        const closing = completing === it.orderNumber;
                        // 썸네일 우상단 상태 점(fsThumbOpenable 참고). 초록=열림(UID 도장 OR 실제
                        // PDF명→이름매칭), 주황=재인쇄 필요(UID 없고 시각값/단서없음).
                        const fsOpenable = fsThumbOpenable(it);
                        return (
                            <article
                                key={it.orderNumber}
                                data-card-index={idx}
                                className={`fv-card${selectedIndex === idx ? ' selected' : ''}`}
                                onClick={() => setSelectedIndex(idx)}
                            >
                                {/* 위: 거래처·납기·번호(카드 전체폭) / 아래: 큰 썸네일 | 버튼 세로(FS·폴더·카톡) */}
                                <div className="fv-card-head">
                                    <div className="fv-card-header">
                                        <div className="fv-card-company">{it.companyName || '거래처 미상'}</div>
                                        {dueBadge && (
                                            <span className={`fv-badge ${dueBadge.kind}`}>{dueBadge.text}</span>
                                        )}
                                    </div>
                                    {it.title && (
                                        <div className="fv-card-title" title={it.title}>
                                            {it.title}
                                        </div>
                                    )}
                                    <div className="fv-card-meta">
                                        {it.dueDate && (
                                            <span className="fv-card-due">납기 {formatShortDate(it.dueDate)}{it.dueTime ? ` ${it.dueTime}` : ''}</span>
                                        )}
                                        <span className="fv-card-no">{it.orderNumber}</span>
                                    </div>
                                </div>
                                <div className="fv-card-thumb">
                                    <span
                                        className={`fv-fs-dot ${fsOpenable ? 'ok' : 'warn'}`}
                                        title={fsOpenable
                                            ? '[FS에서 열기]로 열립니다.'
                                            : '주의 — 시각값으로 저장돼 자동으로 못 엽니다. FlexiSIGN 에서 저장 후 다시 인쇄(웹반영)하면 정확히 열립니다.'}
                                        aria-label={fsOpenable ? '정상적으로 열리는 파일' : '재인쇄(웹반영) 필요'}
                                    />
                                    <WorksheetThumbnail
                                        pdfUrl={it.worksheetPdfUrl}
                                        thumbnailUrl={it.worksheetThumbnailUrl}
                                    />
                                    {(it.worksheetPdfUrl || it.worksheetThumbnailUrl) && (
                                        <button
                                            type="button"
                                            className="fv-thumb-zoom"
                                            onClick={(e) => { e.stopPropagation(); openEnlarged(it); }}
                                            title="크게 보기 (새 창)"
                                            aria-label="작업지시서 크게 보기"
                                        >
                                            <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                                <circle cx="8.5" cy="8.5" r="5.5" />
                                                <path d="M13 13l4 4" />
                                            </svg>
                                        </button>
                                    )}
                                </div>
                                <div className="fv-card-body">
                                    <div className="fv-card-actions">
                                        {/* FS·폴더 버튼 — 마우스 클릭(e.detail>0)은 곧바로 실행하고,
                                            키보드 활성화(버튼에 Tab 포커스 후 Enter/Space → e.detail===0)는
                                            askOpen 으로 '여시겠습니까?' 확인창을 거친다. 키보드로 조작할 땐
                                            ↓ 선택·라이트박스와 마찬가지로 늘 한 번 물어보게 통일. */}
                                        <button
                                            type="button"
                                            className="fv-btn fv-btn-fs"
                                            onClick={(e) => (e.detail === 0 ? askOpen(it, 'fs') : handleOpenFs(it))}
                                            disabled={!fsReady || opening}
                                            title={!fsReady
                                                ? '거래처 정보가 비어 있어 폴더를 찾을 수 없습니다'
                                                : (fsAutoMatch
                                                    ? 'FlexiSIGN 으로 열기'
                                                    : '원본 PDF명이 없는 옛 건 — 누르면 거래처 폴더가 열립니다(.fs 직접 선택)')}
                                        >
                                            {opening ? '여는 중…' : 'FS에서 열기'}
                                        </button>
                                        <button
                                            type="button"
                                            className="fv-btn fv-btn-folder"
                                            onClick={(e) => (e.detail === 0 ? askOpen(it, 'folder') : handleOpenFolder(it))}
                                            disabled={!fsReady || openingDir}
                                            title={!fsReady
                                                ? '거래처 정보가 비어 있어 폴더를 찾을 수 없습니다'
                                                : '이 지시서의 .fs(찾으면) 가 든 폴더를 탐색기로 엽니다'}
                                        >
                                            {openingDir ? '여는 중…' : '폴더열기'}
                                        </button>
                                        {it.worksheetPdfUrl && (() => {
                                            const pending = getTrackedPrintRequest(it.orderNumber)?.status === 'PENDING';
                                            const sending = printSending === it.orderNumber;
                                            return (
                                                <button
                                                    type="button"
                                                    className={`fv-btn fv-btn-print${pending ? ' is-pending' : ''}`}
                                                    onClick={(e) => { e.stopPropagation(); handlePrintRequest(it); }}
                                                    disabled={sending}
                                                    title={pending ? '인쇄 요청됨 — 사무실에서 [인쇄하기]를 누르면 나와요' : '사무실 프린터로 1장 인쇄 요청'}
                                                    aria-label="사무실에 인쇄 요청"
                                                >
                                                    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                                        <path d="M6 7V3h8v4" />
                                                        <rect x="2.5" y="7" width="15" height="7" rx="1.5" />
                                                        <path d="M6 12h8v5H6z" />
                                                    </svg>
                                                    <span>{sending ? '보내는 중…' : pending ? '요청됨' : '인쇄'}</span>
                                                </button>
                                            );
                                        })()}
                                        {it.worksheetPdfUrl && (
                                            <KakaoShareButton
                                                className="fv-btn-share"
                                                iconOnly
                                                getSource={() => ({ type: 'pdf', url: it.worksheetPdfUrl })}
                                                fileName={() => safeFileName(`${it.title || it.orderNumber || '지시서'}_지시서`, 'jpg')}
                                            />
                                        )}
                                        {/* '완료'/'완료취소' 는 '작업중' 탭의 '내 지시서만 보기' 모드에서만.
                                            완료 신고는 홈페이지 '작업현황' 탭만 갱신하고 탭 분기에는 영향 없음.
                                            완료 탭(=발주관리 작업완료) 카드는 이미 사무실에서 마감된 작업이라 노출 X. */}
                                        {tab === 'active' && effectiveMyOnly && (qrOnly ? (
                                            <button type="button" className="fv-btn fv-btn-completed" disabled title="QR 기계로 완료된 작업입니다">
                                                QR로 완료됨
                                            </button>
                                        ) : isCompleted ? (
                                            <button
                                                type="button"
                                                className="fv-btn fv-btn-completed"
                                                onClick={() => handleUncomplete(it)}
                                                disabled={closing}
                                                title="누르면 완료를 취소할 수 있습니다"
                                            >
                                                {closing ? '처리 중…' : '완료취소하기'}
                                            </button>
                                        ) : (
                                            <button
                                                type="button"
                                                className="fv-btn fv-btn-done"
                                                onClick={() => handleComplete(it)}
                                                disabled={closing}
                                            >
                                                {closing ? '처리 중…' : '완료'}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            </article>
                        );
                    })}
                </div>

                {!loading && !error && tab === 'done' && (doneHasMore || doneLoadingMore) && (
                    <div className="fv-load-more" ref={doneSentinelRef}>
                        <button
                            type="button"
                            className="fv-load-more-btn"
                            onClick={loadMoreDone}
                            disabled={doneLoadingMore}
                        >
                            {doneLoadingMore
                                ? '불러오는 중…'
                                : (searchTerm.trim() ? '이전 30일에서 더 찾기' : '이전 30일 더보기')}
                        </button>
                        <span className="fv-load-more-hint">최근 {donePages * 30}일치 표시 중</span>
                    </div>
                )}
            </main>

            <PrintCopiesPicker
                open={!!printPicker}
                label={printPicker ? (printPicker.companyName || printPicker.title || printPicker.orderNumber) : ''}
                pendingCopies={printPicker && getTrackedPrintRequest(printPicker.orderNumber)?.status === 'PENDING'
                    ? (getTrackedPrintRequest(printPicker.orderNumber)?.copies || 1) : null}
                onCancel={() => setPrintPicker(null)}
                onConfirm={(n) => printPicker && sendPrint(printPicker, n)}
                onCancelRequest={() => { const on = printPicker?.orderNumber; setPrintPicker(null); if (on) handlePrintCancel(on); }}
            />
            {toast && (
                <div className={`fv-toast fv-toast-${toast.kind}`} role="status">
                    {toast.text}
                    {toast.action && getTrackedPrintRequest(toast.action.on)?.status === 'PENDING' && (
                        <button type="button" className="fv-toast-action" onClick={toast.action.run}>
                            {toast.action.label}
                        </button>
                    )}
                </div>
            )}

            {openConfirm && (
                <div
                    className="fv-modal-bg fv-modal-bg--over"
                    onClick={() => setOpenConfirm(null)}
                >
                    <div className="fv-modal" onClick={(e) => e.stopPropagation()}>
                        <p className="fv-modal-desc" style={{ fontSize: 16, color: '#1f2937' }}>
                            [{openConfirm.item.title || openConfirm.item.orderNumber}] 작업지시서를 여시겠습니까?
                        </p>
                        <div className="fv-open-choices">
                            <button
                                type="button"
                                className={`fv-open-btn${openChoice === 'fs' ? ' on' : ''}`}
                                onClick={() => runOpenChoice('fs')}
                            >FS에서 열기</button>
                            <button
                                type="button"
                                className={`fv-open-btn${openChoice === 'folder' ? ' on' : ''}`}
                                onClick={() => runOpenChoice('folder')}
                            >폴더열기</button>
                        </div>
                        <p className="fv-open-hint">← → 로 선택 · Enter 로 열기 · Esc 취소</p>
                    </div>
                </div>
            )}

            {confirmAction && (
                <div className="fv-modal-bg" onClick={() => setConfirmAction(null)}>
                    <div
                        className="fv-modal"
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => { if (e.key === 'Escape') setConfirmAction(null); }}
                    >
                        <p className="fv-modal-desc" style={{ fontSize: 16, color: '#1f2937' }}>
                            {confirmAction.message}
                        </p>
                        <div className="fv-modal-actions">
                            <button
                                type="button"
                                className="fv-modal-cancel"
                                onClick={() => setConfirmAction(null)}
                            >아니오</button>
                            <button
                                type="button"
                                className="fv-modal-confirm"
                                autoFocus
                                onClick={() => {
                                    const action = confirmAction.onConfirm;
                                    setConfirmAction(null);
                                    if (action) action();
                                }}
                            >{confirmAction.confirmText || '예'}</button>
                        </div>
                    </div>
                </div>
            )}

            {showWorkerModal && (
                <div className="fv-modal-bg" onClick={() => setShowWorkerModal(false)}>
                    <div className="fv-modal" onClick={(e) => e.stopPropagation()}>
                        <h2>담당자 설정</h2>
                        <p className="fv-modal-desc">
                            이 PC 에서 작업하는 본인 이름을 한 번 선택하세요. [완료] 누를 때 누가 신고했는지 기록됩니다.
                        </p>
                        <div className="fv-chips">
                            {ALL_WORKERS.map((name) => (
                                <button
                                    key={name}
                                    type="button"
                                    className={`fv-chip${workerDraft === name ? ' on' : ''}`}
                                    onClick={() => setWorkerDraft(name)}
                                >{name}</button>
                            ))}
                        </div>
                        <div className="fv-modal-actions">
                            <button
                                type="button"
                                className="fv-modal-cancel"
                                onClick={() => setShowWorkerModal(false)}
                            >취소</button>
                            <button
                                type="button"
                                className="fv-modal-confirm"
                                onClick={submitWorker}
                                disabled={!workerDraft.trim()}
                            >저장</button>
                        </div>
                    </div>
                </div>
            )}

        </div>
    );
}
