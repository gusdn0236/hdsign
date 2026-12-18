import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import QRCode from 'qrcode';
import { canInstallApp, detectBrowser, installApp, isAppAlreadyInstalled, isInstalledApp, onInstallAvailable } from '../../utils/appInstall.js';
import { exitKioskFullscreenTemporarily } from '../../utils/kioskFullscreen.js';
import './AppInstall.css';

/**
 * 휴대폰·태블릿 앱 설치 도우미(2026-12-18 사용자) — /m/install.
 * 카톡으로 이 링크를 받아 누르면: 카톡 안 브라우저 → 자동으로 크롬/사파리로 빠져나감 →
 *  · 갤럭시(크롬): 큰 [앱 설치] 버튼 한 번
 *  · 아이폰(사파리): 애플이 자동 설치를 막아서 '공유 → 홈 화면에 추가' 그림 안내
 * PC 로 열면 QR + 링크 복사(작업장에 붙여 두거나 카톡으로 보내기).
 */
const SHARE_ICON = (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3v12M7.5 7.5L12 3l4.5 4.5" />
        <path d="M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1" />
    </svg>
);
const PLUS_ICON = (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="4" y="4" width="16" height="16" rx="4" />
        <path d="M12 8.5v7M8.5 12h7" />
    </svg>
);

export default function AppInstall() {
    const navigate = useNavigate();
    const env = useMemo(() => detectBrowser(), []);
    const installed = useMemo(() => isInstalledApp(), []);
    const [canInstall, setCanInstall] = useState(() => canInstallApp());
    const [waited, setWaited] = useState(false); // 설치 신호를 몇 초 기다렸는데 안 옴 → 수동 안내
    const [result, setResult] = useState(''); // accepted | dismissed
    const [qr, setQr] = useState('');
    const [copied, setCopied] = useState(false);
    const [already, setAlready] = useState(false); // 브라우저로 열었는데 앱이 이미 깔려 있음(갤럭시 크롬만 확인 가능)
    const installUrl = `${window.location.origin}/m/install`;

    useEffect(() => onInstallAvailable(() => setCanInstall(canInstallApp())), []);
    // 전체화면이면 풀기 — 메뉴(⋮·공유)를 눌러야 설치할 수 있어서
    useEffect(() => { exitKioskFullscreenTemporarily(); }, []);
    useEffect(() => {
        if (installed || !env.isAndroid) return;
        let alive = true;
        isAppAlreadyInstalled().then((v) => { if (alive) setAlready(v); });
        return () => { alive = false; };
    }, [env.isAndroid, installed]);
    useEffect(() => {
        const t = setTimeout(() => setWaited(true), 3500);
        return () => clearTimeout(t);
    }, []);

    // 카톡·인앱 브라우저 → 진짜 브라우저로 자동 탈출
    useEffect(() => {
        if (installed || !env.isInApp) return;
        const here = window.location.href;
        if (env.isKakao) {
            window.location.href = `kakaotalk://web/openExternal?url=${encodeURIComponent(here)}`;
        } else if (env.isAndroid) {
            const u = new URL(here);
            window.location.href = `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=https;package=com.android.chrome;end`;
        }
    }, [env, installed]);

    // PC → QR
    useEffect(() => {
        if (env.isMobile) return;
        QRCode.toDataURL(installUrl, { width: 260, margin: 1 }).then(setQr).catch(() => {});
    }, [env.isMobile, installUrl]);

    const doInstall = async () => {
        const r = await installApp();
        if (r !== 'unavailable') setResult(r);
        setCanInstall(canInstallApp());
    };
    const copyLink = async () => {
        try {
            await navigator.clipboard.writeText(installUrl);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch { /* 길게 눌러 복사 */ }
    };

    let body;
    if (installed) {
        body = (
            <>
                <div className="ai-big">✅</div>
                <h2>이미 앱으로 열려 있어요</h2>
                <button type="button" className="ai-main" onClick={() => navigate('/m/worksheets')}>작업 지시서 열기</button>
            </>
        );
    } else if (!env.isMobile) {
        body = (
            <>
                <h2>휴대폰으로 이 QR을 찍어 주세요</h2>
                <p className="ai-sub">찍으면 설치 화면이 열려요. 작업장에 붙여 두거나, 링크를 카톡으로 보내도 돼요.</p>
                {qr && <img className="ai-qr" src={qr} alt="앱 설치 QR" />}
                <div className="ai-link">
                    <code>{installUrl}</code>
                    <button type="button" onClick={copyLink}>{copied ? '복사됨' : '링크 복사'}</button>
                </div>
                <button type="button" className="ai-ghost" onClick={() => window.print()}>QR 인쇄하기</button>
            </>
        );
    } else if (env.isInApp) {
        body = (
            <>
                <div className="ai-big">↗️</div>
                <h2>{env.isIOS ? '사파리로' : '크롬으로'} 여는 중…</h2>
                <p className="ai-sub">자동으로 안 넘어가면:</p>
                <ol className="ai-steps">
                    {env.isIOS
                        ? <li>오른쪽 아래(또는 위) <b>⋯</b> 누르기 → <b>'Safari로 열기'</b> 또는 <b>'다른 브라우저로 열기'</b></li>
                        : <li>오른쪽 위 <b>⋮</b> 누르기 → <b>'다른 브라우저로 열기'</b> → <b>Chrome</b></li>}
                </ol>
            </>
        );
    } else if (already && result !== 'accepted') {
        body = (
            <>
                <div className="ai-big">✅</div>
                <h2>이미 설치돼 있어요</h2>
                <p className="ai-sub">홈 화면의 <b>HD사인</b> 아이콘으로 열어 주세요. 지금은 브라우저로 열려 있어요.</p>
                <p className="ai-old">예전에 만든 바로가기 아이콘이 따로 있으면 (같은 아이콘이 2개면) <b>길게 눌러 삭제</b>해 주세요. 새 아이콘만 쓰면 돼요.</p>
            </>
        );
    } else if (env.isIOS) {
        body = (
            <>
                <h2>홈 화면에 추가해 주세요</h2>
                <p className="ai-sub">아이폰은 이렇게 3번만 누르면 앱처럼 깔려요. 알림도 앱으로 깔아야 와요.</p>
                <ol className="ai-steps ai-steps-ios">
                    <li>
                        <span className="ai-ic">{SHARE_ICON}</span>
                        화면 아래(또는 주소창 옆) <b>공유</b> 버튼 누르기
                        <small>안 보이면 <b>⋯</b> 를 먼저 누르면 '공유'가 있어요</small>
                    </li>
                    <li>
                        <span className="ai-ic">{PLUS_ICON}</span>
                        아래로 내려서 <b>'홈 화면에 추가'</b> 누르기
                    </li>
                    <li>
                        <span className="ai-ic ai-ic-text">추가</span>
                        오른쪽 위 <b>'추가'</b> 누르기
                        <small>'웹 앱으로 열기'가 보이면 켜 둔 채로</small>
                    </li>
                </ol>
                <p className="ai-done">홈 화면에 생긴 <b>HD사인</b> 아이콘으로 열면 끝!</p>
                <p className="ai-old">예전에 추가한 <b>HD사인</b> 아이콘이 있었으면 <b>길게 눌러 삭제</b>해 주세요. 새 아이콘으로 처음 열면 이름 고르기·알림 허용을 한 번 다시 해요.</p>
                {env.isIOSChrome && <p className="ai-sub">크롬에서도 돼요. 안 되면 사파리로 이 링크를 열어 주세요.</p>}
                <div className="ai-arrow" aria-hidden="true">⬇</div>
            </>
        );
    } else if (result === 'accepted') {
        body = (
            <>
                <div className="ai-big">🎉</div>
                <h2>설치됐어요!</h2>
                <p className="ai-sub">홈 화면에 생긴 <b>HD사인</b> 아이콘으로 열어 주세요.</p>
                <p className="ai-old">예전에 만든 <b>HD사인</b> 아이콘(바로가기)이 홈 화면에 있으면 <b>길게 눌러 삭제</b>해 주세요. 새 아이콘만 쓰면 돼요.</p>
            </>
        );
    } else if (canInstall) {
        body = (
            <>
                <h2>버튼 한 번이면 끝나요</h2>
                <button type="button" className="ai-main ai-install" onClick={doInstall}>📲 앱 설치</button>
                <p className="ai-sub">'설치'를 한 번 더 누르면 홈 화면에 아이콘이 생겨요.</p>
                {result === 'dismissed' && <p className="ai-warn">취소됐어요. 다시 눌러 주세요.</p>}
            </>
        );
    } else if (!waited) {
        body = (
            <>
                <div className="ai-spin" aria-hidden="true" />
                <h2>설치 준비 중…</h2>
            </>
        );
    } else {
        body = (
            <>
                <h2>메뉴에서 설치해 주세요</h2>
                <ol className="ai-steps">
                    {env.isSamsung ? (
                        <>
                            <li>아래 <b>≡</b> (메뉴) 누르기</li>
                            <li><b>'현재 페이지 추가'</b> → <b>'홈 화면'</b> 누르기</li>
                        </>
                    ) : (
                        <>
                            <li>오른쪽 위 <b>⋮</b> 누르기</li>
                            <li><b>'앱 설치'</b> 또는 <b>'홈 화면에 추가'</b> 누르기</li>
                        </>
                    )}
                    <li>홈 화면에 생긴 <b>HD사인</b> 아이콘으로 열기</li>
                </ol>
                <p className="ai-sub">이미 깔려 있으면 메뉴에 '앱 열기'로 나와요.</p>
            </>
        );
    }

    return (
        <div className="ai-page">
            <div className="ai-card">
                <img className="ai-logo" src="/favicon-192x192.png" alt="" width="64" height="64" />
                <h1>HD사인 작업 지시서 앱</h1>
                {body}
                {!installed && env.isMobile && (
                    <button type="button" className="ai-ghost" onClick={() => navigate('/m/worksheets')}>설치 안 하고 그냥 보기</button>
                )}
            </div>
        </div>
    );
}
