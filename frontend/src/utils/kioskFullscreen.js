// 책상 태블릿용 전체화면 — 위 상태바·아래 버튼바를 숨긴다(기기별 켜기/끄기, localStorage).
// 브라우저는 터치 없이 전체화면을 못 켜서(보안 규칙), 켜져 있으면 /m/ 화면에서
// 전체화면이 풀린 뒤 첫 터치 때 다시 켠다(새로고침·뒤로 제스처로 풀려도 자동 복구).
//
// 가로/세로 고정(2026-12-18) — 태블릿을 가로 거치대에 두고 쓰도록 화면 방향을 OS 차원에서 고정한다
// (screen.orientation.lock). 화면을 CSS 로 돌리지 않고 기기 자체가 돌아가서 버벅임이 없다.
// 브라우저 규칙상 방향 고정은 전체화면일 때만 되므로 고르면 전체화면도 같이 켠다.

import { useEffect, useState } from 'react';
import { getStoredWorker } from '../data/workerStorage.js';
import { isDeptTablet } from '../data/workers.js';

const KEY = 'hd_kiosk_fullscreen';
const ORIENT_KEY = 'hd_kiosk_orient'; // 'landscape' | 'portrait' | '' (기기 자동회전)

// 태블릿 앱(홈 화면에 설치, manifest-tablet display=fullscreen)으로 열렸나 — 이미 전체화면이라
// 브라우저 전체화면(Fullscreen API)을 안 쓴다. 카메라·앨범 다녀와도 안 풀리고 '아래로 밀면 종료' 안내도 없음.
export function isAppFullscreen() {
    try { return typeof window !== 'undefined' && !!window.matchMedia?.('(display-mode: fullscreen)').matches; } catch { return false; }
}

export function canKioskFullscreen() {
    return typeof document !== 'undefined'
        && typeof document.documentElement?.requestFullscreen === 'function'
        && !isAppFullscreen();
}

// 태블릿 앱 설치(2026-12-18 사용자 — 브라우저 전체화면은 카메라·앨범 열 때마다 풀리고 크롬 안내가 계속 뜸).
// 태블릿이면 설치용 manifest 를 태블릿 앱(전체화면)으로 바꿔 끼우고, 크롬의 설치 신호를 잡아 둔다.
let installEvt = null;
const installListeners = new Set();
export function canInstallTabletApp() { return !!installEvt && !isAppFullscreen(); }
export function onInstallAvailable(fn) { installListeners.add(fn); return () => installListeners.delete(fn); }
export async function installTabletApp() {
    if (!installEvt) return false;
    const e = installEvt;
    installEvt = null;
    installListeners.forEach((fn) => fn());
    try {
        await e.prompt();
        const r = await e.userChoice;
        return r?.outcome === 'accepted';
    } catch { return false; }
}
function setupTabletManifest() {
    if (typeof window === 'undefined') return;
    if (!(isTabletScreen() || isDeptTablet(getStoredWorker()))) return;
    const link = document.querySelector('link[rel="manifest"]');
    if (link) link.setAttribute('href', '/manifest-tablet.webmanifest');
    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        installEvt = e;
        installListeners.forEach((fn) => fn());
    });
    window.addEventListener('appinstalled', () => {
        installEvt = null;
        installListeners.forEach((fn) => fn());
    });
}

export function isKioskFullscreen() {
    if (isAppFullscreen()) return false; // 앱이 이미 전체화면 — 브라우저 전체화면 안 씀
    try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
}

export function canLockOrientation() {
    return canKioskFullscreen()
        && typeof screen !== 'undefined'
        && typeof screen.orientation?.lock === 'function';
}

export function getKioskOrientation() {
    try {
        const v = localStorage.getItem(ORIENT_KEY);
        return v === 'landscape' || v === 'portrait' ? v : '';
    } catch { return ''; }
}

// 저장된 방향으로 고정 — 전체화면이 아니면 브라우저가 거절하므로 조용히 넘어간다.
function applyOrientationLock() {
    if (!canLockOrientation()) return Promise.resolve(false);
    const mode = getKioskOrientation();
    try {
        if (!mode) {
            screen.orientation.unlock?.();
            return Promise.resolve(true);
        }
        if (!document.fullscreenElement) return Promise.resolve(false);
        return screen.orientation.lock(mode).then(() => true, () => false);
    } catch {
        return Promise.resolve(false);
    }
}

function enter() {
    if (document.fullscreenElement) return applyOrientationLock();
    try {
        const p = document.documentElement.requestFullscreen({ navigationUI: 'hide' });
        if (p && typeof p.then === 'function') {
            return p.then(() => applyOrientationLock(), () => false);
        }
    } catch { /* 지원 안 함 */ }
    return Promise.resolve(false);
}

const listeners = new Set();
function emit() { listeners.forEach((fn) => fn()); }

// 버튼 클릭 안에서 불러야 바로 켜진다.
export function setKioskFullscreen(on) {
    try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* 무시 */ }
    if (!on) {
        // 전체화면을 끄면 방향 고정도 풀린다(브라우저 규칙) — 저장값도 같이 지움.
        try { localStorage.setItem(ORIENT_KEY, ''); } catch { /* 무시 */ }
    }
    emit();
    if (!canKioskFullscreen()) return;
    if (on) enter();
    else if (document.fullscreenElement) {
        try {
            const p = document.exitFullscreen();
            if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch { /* 무시 */ }
    }
}

/**
 * 가로/세로 고정. 버튼 클릭 안에서 불러야 한다(전체화면 켜기가 터치를 요구).
 * mode = 'landscape' | 'portrait' | '' — 빈 값이면 고정 풀고 기기 자동회전.
 * 반환: Promise<boolean> — 고정에 실패하면 false(브라우저/기기 미지원).
 */
export function setKioskOrientation(mode) {
    const m = mode === 'landscape' || mode === 'portrait' ? mode : '';
    try { localStorage.setItem(ORIENT_KEY, m); } catch { /* 무시 */ }
    if (m) {
        try { localStorage.setItem(KEY, '1'); } catch { /* 무시 */ }
    }
    emit();
    if (!canKioskFullscreen()) return Promise.resolve(false);
    if (!m) return applyOrientationLock();
    return enter();
}

let installed = false;
export function installKioskFullscreen() {
    setupTabletManifest();
    if (installed || !canKioskFullscreen()) return;
    installed = true;
    // 회전 버튼 폐기(2026-12-18 사용자 — 태블릿 자동회전으로 충분). 예전에 고정해 둔 기기는 풀어 준다.
    try { localStorage.removeItem(ORIENT_KEY); } catch { /* 무시 */ }
    const onTap = () => {
        if (!isKioskFullscreen()) return;
        if (!window.location.pathname.startsWith('/m/')) return;
        enter();
    };
    document.addEventListener('touchend', onTap, { capture: true, passive: true });
    document.addEventListener('click', onTap, { capture: true });
    // 전체화면이 다시 켜질 때마다 저장된 방향으로 재고정.
    document.addEventListener('fullscreenchange', () => {
        if (document.fullscreenElement) applyOrientationLock();
    });
}

// 태블릿 여부 — 화면 짧은 변이 600px 이상(일반 휴대폰은 가로로 돌려도 ~430px).
export function isTabletScreen() {
    if (typeof window === 'undefined') return false;
    const s = window.screen;
    const shortSide = Math.min(s?.width || 0, s?.height || 0)
        || Math.min(window.innerWidth, window.innerHeight);
    return shortSide >= 600;
}

const LANDSCAPE_MQ = '(orientation: landscape)';

/**
 * 화면 방향 훅 — { landscape: 지금 실제로 가로인가, lockMode: 저장된 고정값 }.
 * matchMedia 변경 이벤트 한 번에만 다시 그려 회전 중 여러 번 렌더하지 않는다.
 */
export function useScreenOrientation() {
    const [landscape, setLandscape] = useState(() => (
        typeof window !== 'undefined' && window.matchMedia
            ? window.matchMedia(LANDSCAPE_MQ).matches : false
    ));
    const [lockMode, setLockMode] = useState(() => getKioskOrientation());
    const [kioskOn, setKioskOn] = useState(() => isKioskFullscreen());
    useEffect(() => {
        if (!window.matchMedia) return undefined;
        const mq = window.matchMedia(LANDSCAPE_MQ);
        const onChange = () => setLandscape(mq.matches);
        onChange();
        if (mq.addEventListener) mq.addEventListener('change', onChange);
        else mq.addListener(onChange);
        const onStore = () => { setLockMode(getKioskOrientation()); setKioskOn(isKioskFullscreen()); };
        listeners.add(onStore);
        return () => {
            if (mq.removeEventListener) mq.removeEventListener('change', onChange);
            else mq.removeListener(onChange);
            listeners.delete(onStore);
        };
    }, []);
    return { landscape, lockMode, kioskOn };
}
