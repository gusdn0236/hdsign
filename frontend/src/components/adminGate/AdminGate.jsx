import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ADMIN_PASSCODE } from '../../data/adminWorkers.js';
import './AdminGate.css';

/** 관리자모드를 켤 때 묻는 비밀번호 창. */
export default function AdminPasscode({ onOk, onClose }) {
    const [value, setValue] = useState('');
    const [wrong, setWrong] = useState(false);
    const input = useRef(null);
    // autoFocus 대신 — 입력칸을 따라 뒤의 목록이 맨 아래로 내려가지 않게
    useLayoutEffect(() => input.current?.focus({ preventScroll: true }), []);
    const check = (v) => {
        if (v === ADMIN_PASSCODE) {
            onOk();
            return;
        }
        setWrong(true);
        setValue('');
    };
    return createPortal(
        <div className="agate-backdrop" onClick={onClose}>
            <form
                className="agate"
                role="dialog"
                aria-modal="true"
                aria-labelledby="agate-title"
                onClick={(e) => e.stopPropagation()}
                onSubmit={(e) => { e.preventDefault(); check(value); }}
            >
                <h2 id="agate-title">비밀번호</h2>
                <p>관리자모드를 켜려면 비밀번호를 눌러 주세요.</p>
                <input
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    ref={input}
                    maxLength={ADMIN_PASSCODE.length}
                    value={value}
                    className={wrong ? 'wrong' : ''}
                    aria-label="비밀번호"
                    aria-invalid={wrong}
                    onChange={(e) => {
                        const v = e.target.value.replace(/\D/g, '');
                        setWrong(false);
                        setValue(v);
                        if (v.length === ADMIN_PASSCODE.length) check(v); // 네 자리 다 누르면 바로
                    }}
                />
                <p className="agate-err" role="alert">{wrong ? '비밀번호가 달라요. 다시 눌러 주세요.' : ''}</p>
                <div className="agate-btns">
                    <button type="button" onClick={onClose}>취소</button>
                    <button type="submit" className="ok" disabled={!value}>확인</button>
                </div>
            </form>
        </div>,
        document.body,
    );
}
