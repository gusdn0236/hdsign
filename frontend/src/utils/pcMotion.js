// PC 관리자 화면 전용 효과 — 휴대폰·태블릿·현장뷰어, 윈도우 애니메이션 끈 PC 에서는 아무것도 안 한다.
// 조건은 Skeleton.css 의 PC 효과 @media 와 같아야 한다.
const PC = '(min-width: 1024px) and (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)';
const MAX_CARDS = 16;

const usable = (el) => !!el?.animate && !!el.closest('.admin-shell') && !!window.matchMedia?.(PC).matches;

const onScreen = (el) => {
    const r = el.getBoundingClientRect();
    return r.height > 0 && r.bottom > 0 && r.top < window.innerHeight;
};

/** 늦게 온 그림만 부드럽게 — 금방 뜬 그림(저장돼 있던 것)은 그대로 둬서 번쩍이지 않게 */
export function fadeInImage(img, since) {
    if (performance.now() - since < 150 || !usable(img) || !onScreen(img)) return;
    img.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 400, easing: 'ease-out' });
}

/** 회색 틀이 걷힌 자리의 카드 — 지금 화면에 보이는 것만 살짝 떠오른다 */
export function revealCards(root, selector) {
    if (!root?.isConnected || root.querySelector('.sk') || !usable(root)) return;
    [...root.querySelectorAll(selector)].filter(onScreen).slice(0, MAX_CARDS).forEach((el, i) => {
        el.animate(
            [{ opacity: 0, transform: 'translateY(12px)' }, { opacity: 1, transform: 'none' }],
            { duration: 450, delay: Math.min(i, 7) * 35, easing: 'ease-out', fill: 'backwards' },
        );
    });
}
