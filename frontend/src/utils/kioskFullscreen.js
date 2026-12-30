// 태블릿 전체화면 — 위 상태바·아래 버튼바를 숨긴다. 목록의 [전체화면] 체크칸으로만 켜고 끈다.
// 켜는 순간 크롬이 "전체화면을 종료하려면 …" 안내를 한 번 띄운다. 브라우저 보안 규칙이라 웹에서 못 없앤다.
// 예전엔 풀릴 때마다 첫 터치에 자동으로 다시 켜서 이 안내가 계속 떴다 → 자동 재진입 폐기(사용자 2026-12-30).
// 안내가 아예 없는 방법은 홈 화면에 설치한 태블릿 앱(처음부터 전체화면)뿐.

import { useEffect, useState } from 'react';
import { getStoredWorker } from '../data/workerStorage.js';
import { isDeptTablet } from '../data/workers.js';
import { installApp } from './appInstall.js';

// 예전에 쓰던 기억(자동 재진입·방향 고정) — 남아 있으면 지운다
const OLD_KEYS = ['hd_kiosk_fullscreen', 'hd_kiosk_orient'];

// 태블릿 앱(홈 화면에 설치, manifest-tablet display=fullscreen)으로 열렸나 — 이미 전체화면이라
// 브라우저 전체화면(Fullscreen API)을 안 쓴다. 카메라·앨범 다녀와도 안 풀리고 '아래로 밀면 종료' 안내도 없음.
export function isAppFullscreen() {
    // 체크칸으로 켠 전체화면도 display-mode 가 fullscreen 으로 잡히므로 그건 뺀다(안 빼면 끄는 칸이 사라짐)
    try { return typeof window !== 'undefined' && !document.fullscreenElement && !!window.matchMedia?.('(display-mode: fullscreen)').matches; } catch { return false; }
}

export function canKioskFullscreen() {
    return typeof document !== 'undefined'
        && typeof document.documentElement?.requestFullscreen === 'function'
        && !isAppFullscreen();
}

// 태블릿 앱 설치(2026-12-18 사용자 — 브라우저 전체화면은 카메라·앨범 열 때마다 풀리고 크롬 안내가 계속 뜸).
// 설치 신호 잡기는 utils/appInstall.js(휴대폰과 공용). 태블릿이면 manifest 만 태블릿 앱(전체화면)으로 바꿔 끼운다.
export { canInstallApp as canInstallTabletApp, onInstallAvailable } from './appInstall.js';
export async function installTabletApp() {
    return (await installApp()) === 'accepted';
}
function setupTabletManifest() {
    if (typeof window === 'undefined') return;
    if (!(isTabletScreen() || isDeptTablet(getStoredWorker()))) return;
    const link = document.querySelector('link[rel="manifest"]');
    if (link) link.setAttribute('href', '/manifest-tablet.webmanifest');
}

/** 체크칸으로 켠 전체화면이 지금 켜져 있나 */
export function isKioskFullscreen() {
    return typeof document !== 'undefined' && !!document.fullscreenElement;
}

/** 켜기는 터치 안에서 불러야 한다(브라우저 규칙). */
export function setKioskFullscreen(on) {
    try {
        const p = on
            ? !document.fullscreenElement && document.documentElement.requestFullscreen({ navigationUI: 'hide' })
            : document.fullscreenElement && document.exitFullscreen();
        if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch { /* 지원 안 함 */ }
}

export function installKioskFullscreen() {
    setupTabletManifest();
    try { OLD_KEYS.forEach((k) => localStorage.removeItem(k)); } catch { /* 무시 */ }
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
 * 화면 방향·전체화면 훅 — { landscape: 지금 실제로 가로인가, kioskOn: 전체화면이 켜져 있나 }.
 * 바뀔 때 한 번만 다시 그려 회전 중 여러 번 렌더하지 않는다.
 */
export function useScreenOrientation() {
    const [landscape, setLandscape] = useState(() => (
        typeof window !== 'undefined' && window.matchMedia
            ? window.matchMedia(LANDSCAPE_MQ).matches : false
    ));
    const [kioskOn, setKioskOn] = useState(isKioskFullscreen);
    useEffect(() => {
        const onFs = () => setKioskOn(isKioskFullscreen());
        document.addEventListener('fullscreenchange', onFs);
        return () => document.removeEventListener('fullscreenchange', onFs);
    }, []);
    useEffect(() => {
        if (!window.matchMedia) return undefined;
        const mq = window.matchMedia(LANDSCAPE_MQ);
        const onChange = () => setLandscape(mq.matches);
        onChange();
        if (mq.addEventListener) mq.addEventListener('change', onChange);
        else mq.addListener(onChange);
        return () => {
            if (mq.removeEventListener) mq.removeEventListener('change', onChange);
            else mq.removeListener(onChange);
        };
    }, []);
    return { landscape, kioskOn };
}
