/**
 * 버튼 누름 — 손을 떼는 순간 바로 처리한다. 확대·스크롤 직후나 아이폰 홈 화면 앱에서 click 이 안 오는 때가 있어서.
 * 누른 채 버튼 밖으로 밀어내면 취소.
 */
export function tap(action) {
    return {
        onClick: () => action(),
        onTouchEnd: (e) => {
            const btn = e.currentTarget;
            const t = e.changedTouches[0];
            if (btn.disabled || !t || !btn.contains(document.elementFromPoint(t.clientX, t.clientY))) return;
            e.preventDefault(); // 뒤따르는 click 으로 두 번 눌리지 않게
            action();
        },
    };
}
