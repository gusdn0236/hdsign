import { useState } from 'react';
import { createPortal } from 'react-dom';
import { ADMIN_PASSCODE, isAdminVerified, isAdminWorker, setAdminMode, setAdminVerified } from '../../data/adminWorkers.js';
import './AdminGate.css';

/** 관리자 담당자면 비밀번호를 먼저 묻는다. ask(이름, 통과하면 할 일) + 화면에 {modal} 을 그려 둘 것. */
export function useAdminGate() {
    const [asking, setAsking] = useState(null); // { name, run }
    const ask = (name, run) => {
        if (!isAdminWorker(name)) {
            // 다른 담당자로 바꾸면 관리자 자격도 내려놓는다 — 다시 고르면 비밀번호부터
            setAdminVerified('');
            setAdminMode(false);
            run();
        } else if (isAdminVerified(name)) {
            run();
        } else {
            setAsking({ name, run });
        }
    };
    const modal = asking && (
        <Passcode
            name={asking.name}
            onClose={() => setAsking(null)}
            onOk={() => {
                setAdminVerified(asking.name);
                setAsking(null);
                asking.run();
            }}
        />
    );
    return { ask, modal };
}

function Passcode({ name, onOk, onClose }) {
    const [value, setValue] = useState('');
    const [wrong, setWrong] = useState(false);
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
                <p>{name} 담당자는 비밀번호를 눌러야 해요.</p>
                <input
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    autoFocus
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
