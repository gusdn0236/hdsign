/**
 * 화면을 맨 위에서 시작한다. 비밀번호·로그인 뒤에는 자판이 내려가면서 폰이 화면을 다시 움직이므로
 * 자판이 다 내려갈 때까지(0.8초) 맨 위를 지킨다. 그 사이 손을 대면 바로 놓아 준다. 돌려주는 함수 = 그만두기.
 */
export function startAtTop() {
    const up = () => window.scrollTo({ top: 0, behavior: 'instant' });
    const vv = window.visualViewport;
    const stop = () => {
        clearTimeout(timer);
        window.removeEventListener('scroll', up);
        vv?.removeEventListener('resize', up);
        window.removeEventListener('touchstart', stop);
        window.removeEventListener('wheel', stop);
    };
    const timer = setTimeout(stop, 800);
    window.addEventListener('scroll', up, { passive: true });
    vv?.addEventListener('resize', up);
    window.addEventListener('touchstart', stop, { passive: true });
    window.addEventListener('wheel', stop, { passive: true });
    up();
    return stop;
}
