import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import dingDongUrl from '../assets/dingdong.mp3';
import './DevTab.css';

const DEV_NAME = '김현우';
const DEV_TAPS = 5;

/** 담당 설정에서 '김현우'를 연달아 5번 누르면 열림(2026-12-24 사용자). tap 은 이번에 열렸으면 true. */
export function useDevTab(pickerOpen) {
    const [open, setOpen] = useState(false);
    const taps = useRef(0);
    useEffect(() => { taps.current = 0; }, [pickerOpen]);
    const tap = (name) => {
        taps.current = name === DEV_NAME ? taps.current + 1 : 0;
        if (taps.current < DEV_TAPS) return false;
        taps.current = 0;
        setOpen(true);
        return true;
    };
    return { open, tap, close: () => setOpen(false) };
}

export default function DevTab({ onClose }) {
    return createPortal(
        <div className="devtab-backdrop" onClick={onClose}>
            <div className="devtab" role="dialog" aria-modal="true" aria-labelledby="devtab-title" onClick={(e) => e.stopPropagation()}>
                <h2 id="devtab-title">개발자</h2>
                {/* 화면 꺼졌을 때 알림음은 기기 설정에서만 바꿀 수 있어 파일로 받아 등록한다 */}
                <a className="devtab-item" href={dingDongUrl} download="띵동.mp3">띵동 소리 다운로드</a>
                <button type="button" className="devtab-close" onClick={onClose}>닫기</button>
            </div>
        </div>,
        document.body,
    );
}
