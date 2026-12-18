// 책상 태블릿용 전체화면 — 위 상태바·아래 버튼바를 숨긴다(기기별 켜기/끄기, localStorage).
// 브라우저는 터치 없이 전체화면을 못 켜서(보안 규칙), 켜져 있으면 /m/ 화면에서
// 전체화면이 풀린 뒤 첫 터치 때 다시 켠다(새로고침·뒤로 제스처로 풀려도 자동 복구).

const KEY = 'hd_kiosk_fullscreen';

export function canKioskFullscreen() {
    return typeof document !== 'undefined'
        && typeof document.documentElement?.requestFullscreen === 'function';
}

export function isKioskFullscreen() {
    try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
}

function enter() {
    if (document.fullscreenElement) return;
    try {
        const p = document.documentElement.requestFullscreen({ navigationUI: 'hide' });
        if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch { /* 지원 안 함 */ }
}

// 버튼 클릭 안에서 불러야 바로 켜진다.
export function setKioskFullscreen(on) {
    try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* 무시 */ }
    if (!canKioskFullscreen()) return;
    if (on) enter();
    else if (document.fullscreenElement) {
        try {
            const p = document.exitFullscreen();
            if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch { /* 무시 */ }
    }
}

let installed = false;
export function installKioskFullscreen() {
    if (installed || !canKioskFullscreen()) return;
    installed = true;
    const onTap = () => {
        if (!isKioskFullscreen()) return;
        if (!window.location.pathname.startsWith('/m/')) return;
        enter();
    };
    document.addEventListener('touchend', onTap, { capture: true, passive: true });
    document.addEventListener('click', onTap, { capture: true });
}
