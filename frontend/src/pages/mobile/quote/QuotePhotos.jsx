import { useEffect, useRef, useState } from 'react';
import { TransformComponent, TransformWrapper } from 'react-zoom-pan-pinch';
import { FailCopyButton } from '../../../components/common/FailCopy';
import CompletionConfirmModal from '../../../components/common/CompletionConfirmModal.jsx';
import { compressImage } from '../../../utils/compressImage.js';
import { FAIL_COPY_GUIDE } from '../../../utils/failReport';
import { useBackClose } from '../../../hooks/useBackClose.js';
import { tap } from './tap.js';
import './QuotePhotos.css';

const MAX = 10; // 서버 QuoteNoteController.MAX_PHOTOS 와 같게

/** 종이에 쓴 견적서를 찍어 올리기(사용자 2026-12-29). 올리면 견적요청이 완료되고, 예전 사진은 새 사진으로 바뀐다. */
export default function QuotePhotos({ company, photos, onUpload, onDelete, onClose }) {
    const [picked, setPicked] = useState([]); // { file, url }
    const [busy, setBusy] = useState(''); // '' | 'read' | 'send' | 'delete'
    const [error, setError] = useState('');
    const [big, setBig] = useState('');
    const [deleting, setDeleting] = useState('');
    const camera = useRef(null);
    const album = useRef(null);
    const room = MAX - picked.length;

    const close = useBackClose(onClose, () => {
        if (big) { setBig(''); return false; }
        return !busy;
    });
    const urls = useRef([]);
    useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);

    const pick = async (e) => {
        const files = [...e.target.files].slice(0, room);
        e.target.value = '';
        if (!files.length) return;
        setBusy('read');
        setError('');
        for (const file of files) {
            const small = await compressImage(file).catch(() => file);
            const url = URL.createObjectURL(small);
            urls.current.push(url);
            setPicked((prev) => [...prev, { file: small, url }]);
        }
        setBusy('');
    };
    const send = async () => {
        setBusy('send');
        setError('');
        try {
            await onUpload(picked.map((p) => p.file));
            setBusy('');
            close();
        } catch (err) {
            setError(err.message || '사진을 올리지 못했어요.');
            setBusy('');
        }
    };
    const remove = async () => {
        const url = deleting;
        setDeleting('');
        setBusy('delete');
        setError('');
        try {
            await onDelete(url);
        } catch (err) {
            setError(err.message || '사진을 지우지 못했어요.');
        }
        setBusy('');
    };

    return (
        <div className="qph" role="dialog" aria-modal="true" aria-label="견적서 사진 올리기">
            <header className="qph-top">
                <button type="button" className="qph-btn" disabled={!!busy} {...tap(close)}>닫기</button>
                <div className="qph-title"><b>{company}</b><span>견적서 사진</span></div>
            </header>
            <div className="qph-body">
                {photos.length + picked.length === 0 && <p className="qph-guide">종이에 쓴 견적서를 찍어서 올려 주세요.<br />올리면 견적 요청이 완료돼요.</p>}
                {picked.length > 0 && (
                    <section>
                        <h3>새 사진 {picked.length}장</h3>
                        {photos.length > 0 && <p className="qph-swap">올리면 지금 사진 {photos.length}장은 지워지고 이 사진으로 바뀌어요.</p>}
                        <div className="qph-grid">
                            {picked.map((p) => (
                                <figure key={p.url}>
                                    <img src={p.url} alt="올릴 견적서" onClick={() => setBig(p.url)} />
                                    <button type="button" disabled={!!busy} {...tap(() => setPicked(picked.filter((x) => x !== p)))}>빼기</button>
                                </figure>
                            ))}
                        </div>
                    </section>
                )}
                {photos.length > 0 && (
                    <section>
                        <h3>지금 올라가 있는 사진 {photos.length}장</h3>
                        <div className="qph-grid">
                            {photos.map((u) => (
                                <figure key={u}>
                                    <img src={u} alt="올린 견적서" onClick={() => setBig(u)} />
                                    <button type="button" disabled={!!busy} {...tap(() => setDeleting(u))}>지우기</button>
                                </figure>
                            ))}
                        </div>
                    </section>
                )}
                {error && (
                    <div className="qph-error" role="alert">
                        <p>{error}</p>
                        <FailCopyButton title="모바일 견적서 사진 실패" msg={error} />
                        <small>{FAIL_COPY_GUIDE}</small>
                    </div>
                )}
            </div>
            <footer className="qph-foot">
                <div className="qph-pick">
                    <button type="button" className="qph-btn" disabled={!!busy || room <= 0} {...tap(() => camera.current.click())}>사진 찍기</button>
                    <button type="button" className="qph-btn" disabled={!!busy || room <= 0} {...tap(() => album.current.click())}>앨범에서 고르기</button>
                </div>
                {room <= 0 && <small>사진은 {MAX}장까지 올릴 수 있어요.</small>}
                {(picked.length > 0 || busy === 'read') && (
                    <button type="button" className="qph-btn qph-send" disabled={!!busy} {...tap(send)}>
                        {busy === 'read' ? '사진 준비 중…' : busy === 'send' ? '올리는 중…' : photos.length ? `새 사진 ${picked.length}장으로 바꾸기` : `${picked.length}장 올리기`}
                    </button>
                )}
            </footer>
            <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={pick} />
            <input ref={album} type="file" accept="image/*" multiple hidden onChange={pick} />
            {big && (
                <div className="qph-big">
                    <TransformWrapper minScale={1} maxScale={6}>
                        <TransformComponent wrapperStyle={{ width: '100%', height: '100%' }} contentStyle={{ width: '100%', height: '100%' }}>
                            <img src={big} alt="견적서 크게 보기" />
                        </TransformComponent>
                    </TransformWrapper>
                    <button type="button" className="qph-btn" {...tap(() => setBig(''))}>닫기</button>
                </div>
            )}
            <CompletionConfirmModal
                open={!!deleting}
                title="이 사진을 지울까요?"
                description="지운 사진은 되돌릴 수 없어요."
                yesLabel="네, 지울게요"
                noLabel="아니요"
                icon="!"
                tone="undo"
                onYes={remove}
                onNo={() => setDeleting('')}
            />
        </div>
    );
}
