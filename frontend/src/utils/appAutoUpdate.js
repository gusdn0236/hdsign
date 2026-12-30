// 휴대폰·태블릿(/m/) 자동 업데이트 — 켜 둔 채로 두는 태블릿 앱은 새로 열 일이 없어 옛 버전에 머물렀다(사용자 2026-12-30).
// 새 버전이 올라오면 지시서 목록 화면에서 1분 동안 아무도 안 만졌을 때(또는 앱을 다시 켰을 때) 조용히 새로고침한다.
// 지시서 보기·사진 올리기·견적서 쓰기 중에는 절대 안 한다.
const CHECK_MS = 5 * 60_000;
const IDLE_MS = 60_000;
const TRIED_KEY = 'hd-auto-update-tried';
const MINE = import.meta.env.VITE_BUILD_TIME || '';

const inApp = () => location.pathname.startsWith('/m/');

function safeToReload() {
    return /^\/m\/worksheets\/?$/.test(location.pathname)
        && !document.fullscreenElement // 크롬 전체화면은 새로고침하면 풀린다
        && !document.querySelector('[role="dialog"], [role="alertdialog"], [aria-modal="true"]')
        && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
}

export function installAppAutoUpdate() {
    if (!MINE) return;
    let latest = '';
    let checkedAt = 0;
    let touchedAt = Date.now();

    const reloadIfReady = (justOpened) => {
        if (!(latest > MINE) || document.visibilityState !== 'visible') return;
        if (!justOpened && Date.now() - touchedAt < IDLE_MS) return;
        if (!safeToReload()) return;
        // 새로고침했는데도 옛 화면이 왔으면(전달 지연) 같은 버전으로 되풀이하지 않는다 — 10분 뒤 다시
        try {
            const [v, at] = (sessionStorage.getItem(TRIED_KEY) || '').split('|');
            if (v === latest && Date.now() - Number(at) < 10 * 60_000) return;
            sessionStorage.setItem(TRIED_KEY, `${latest}|${Date.now()}`);
        } catch { return; }
        location.reload();
    };

    const check = async (justOpened) => {
        if (!inApp() || document.visibilityState !== 'visible') return;
        if (Date.now() - checkedAt >= (justOpened ? 30_000 : CHECK_MS)) {
            checkedAt = Date.now();
            try {
                const r = await fetch(`/version.json?_=${Date.now()}`, { cache: 'no-store' });
                if (r.ok) latest = String((await r.json()).builtAt || '');
            } catch { /* 인터넷 끊김 — 다음에 */ }
        }
        reloadIfReady(justOpened);
    };

    ['pointerdown', 'keydown', 'scroll'].forEach((t) => {
        window.addEventListener(t, () => { touchedAt = Date.now(); }, { passive: true, capture: true });
    });
    document.addEventListener('visibilitychange', () => check(true));
    setInterval(() => check(false), 30_000);
}
