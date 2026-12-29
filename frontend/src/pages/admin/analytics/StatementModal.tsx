import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { getOrder } from '../autoquote/annot/api';
import { holdStatementLock, lockHolder } from '../statementLock';
import AutoQuote from '../autoquote/AutoQuote';

/** 발주관리 명세서 탭이 여는 그 명세서 화면을 매출분석 위에 띄운다(사용자 2026-12-29 — 보는 화면을 따로 만들지 않는다).
 *  진짜 작성 화면이라 '작성 중' 표시도 똑같이 하고, 닫거나 뒤로 가면 고치던 내용은 AutoQuote 가 임시저장한다. */
export default function StatementModal({ token, orderId, onOpenOrder, onClose, onChanged }: {
  token: string | null | undefined;
  orderId: number;
  onOpenOrder: (id: number) => void;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [ready, setReady] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    getOrder(token, orderId)
      .then(lockHolder, () => null) // 못 받아도 명세서 화면이 스스로 알린다
      .then((who) => {
        if (!alive) return;
        if (who && !window.confirm(`${who}님이 이 작업의 명세서를 작성 중입니다.\n중복 작성될 수 있어요. 그래도 여시겠어요?`)) onClose();
        else setReady(orderId);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId]);
  useEffect(() => (ready === orderId ? holdStatementLock(token, orderId) : undefined), [ready, orderId, token]);
  useEffect(() => {
    const before = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = before;
    };
  }, []);

  return createPortal(
    <div className="aq-modal-overlay" role="dialog" aria-modal="true" aria-label="명세서">
      {ready === orderId ? (
        <AutoQuote
          key={orderId}
          orderId={orderId}
          onClose={onClose}
          onOpenOrder={onOpenOrder}
          onSaved={onChanged}
          onCleared={onChanged}
          onEasyformUploaded={onChanged}
        />
      ) : (
        <div className="aq-modal-loading">명세서를 여는 중…</div>
      )}
    </div>,
    document.body,
  );
}
