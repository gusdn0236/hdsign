// 홈 화면 앱 설치(2026-12-18 사용자) — 휴대폰·태블릿 공용.
// 안드로이드 크롬은 설치 가능하면 'beforeinstallprompt' 를 한 번 주는데, 이걸 잡아 두었다가
// 우리 버튼([앱 설치])을 누를 때 설치 창을 띄운다. 아이폰은 애플이 막아서 이 신호가 없다(안내만).
// main.jsx 가 시작할 때 installAppInstallCapture() 를 부른다(신호가 페이지 뜨자마자 오므로).

let installEvt = null;
const listeners = new Set();
const emit = () => listeners.forEach((fn) => { try { fn(); } catch { /* 무시 */ } });

let installed = false;
export function installAppInstallCapture() {
    if (installed || typeof window === 'undefined') return;
    installed = true;
    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        installEvt = e;
        emit();
    });
    window.addEventListener('appinstalled', () => {
        installEvt = null;
        emit();
    });
}

// 홈 화면 앱으로 열려 있나(설치 후 아이콘으로 연 것)
export function isInstalledApp() {
    if (typeof window === 'undefined') return false;
    try {
        if (window.navigator.standalone === true) return true; // 아이폰
        const mq = (q) => !!window.matchMedia?.(q).matches;
        return mq('(display-mode: standalone)') || mq('(display-mode: fullscreen)');
    } catch {
        return false;
    }
}

// 이 기기에 우리 앱이 이미 깔려 있나(브라우저로 열었을 때) — 갤럭시 크롬만 알 수 있음.
// manifest 의 related_applications(webapp=자기 manifest 주소)가 있어야 동작. 모르면 false.
export async function isAppAlreadyInstalled() {
    try {
        if (typeof navigator === 'undefined' || typeof navigator.getInstalledRelatedApps !== 'function') return false;
        const apps = await navigator.getInstalledRelatedApps();
        return Array.isArray(apps) && apps.length > 0;
    } catch {
        return false;
    }
}

export function canInstallApp() {
    return !!installEvt && !isInstalledApp();
}

export function onInstallAvailable(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

/** 설치 창 띄우기 — 버튼 터치 안에서 불러야 함. 반환: 'accepted' | 'dismissed' | 'unavailable' */
export async function installApp() {
    if (!installEvt) return 'unavailable';
    const e = installEvt;
    installEvt = null;
    emit();
    try {
        await e.prompt();
        const r = await e.userChoice;
        return r?.outcome === 'accepted' ? 'accepted' : 'dismissed';
    } catch {
        return 'unavailable';
    }
}

// 기기·브라우저 구분 — 설치 안내를 고르는 데만 씀
export function detectBrowser() {
    const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent || '';
    const isIOS = /iPhone|iPad|iPod/i.test(ua)
        || (/Macintosh/i.test(ua) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1);
    const isAndroid = /Android/i.test(ua);
    const isKakao = /KAKAOTALK/i.test(ua);
    const isInApp = isKakao || /NAVER\(inapp|Instagram|FBAN|FBAV|FB_IAB|Line\/|DaumApps|everytimeApp|; wv\)/i.test(ua);
    const isSamsung = /SamsungBrowser/i.test(ua);
    const isIOSChrome = isIOS && /CriOS/i.test(ua);
    return { isIOS, isAndroid, isMobile: isIOS || isAndroid, isKakao, isInApp, isSamsung, isIOSChrome };
}
