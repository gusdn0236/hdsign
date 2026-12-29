import { useCallback, useEffect, useRef } from 'react';

/**
 * 화면을 덮는 창 — 폰의 뒤로가기(가장자리 밀기 포함)가 앞 화면으로 나가지 않고 이 창만 닫게 한다.
 * canLeave 가 false 를 돌려주면 창이 그대로 남는다(저장 안 한 그림이 있을 때 묻기용).
 * 돌려주는 함수 = 묻지 않고 닫기.
 */
export function useBackClose(onClose, canLeave = () => true) {
    const now = useRef({ onClose, canLeave });
    useEffect(() => { now.current = { onClose, canLeave }; });
    const leaving = useRef(false);
    useEffect(() => {
        const layer = () => window.history.pushState({ ...window.history.state, hdLayer: true }, '');
        if (!window.history.state?.hdLayer) layer();
        const onPop = () => {
            if (leaving.current || now.current.canLeave()) now.current.onClose();
            else layer();
        };
        window.addEventListener('popstate', onPop);
        return () => window.removeEventListener('popstate', onPop);
    }, []);
    return useCallback(() => {
        if (leaving.current) return;
        leaving.current = true;
        window.history.back();
    }, []);
}
