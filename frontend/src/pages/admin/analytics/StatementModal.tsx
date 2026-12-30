import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import AutoQuote from '../autoquote/AutoQuote';

/** 발주관리 명세서 탭이 여는 그 명세서 화면을 매출분석 위에 띄운다(사용자 2026-12-29 — 보는 화면을 따로 만들지 않는다).
 *  보기 전용이라 고치거나 저장할 수 없고 '작성 중' 표시도 하지 않는다. 고치는 건 발주관리에서만. */
export default function StatementModal({ orderId, onOpenOrder, onClose, onWorksheet, sheetPdf, showQuotes }: {
  orderId: number;
  onOpenOrder: (id: number) => void;
  onClose: () => void;
  onWorksheet?: (orderNumber: string) => void;
  sheetPdf?: PDFDocumentProxy | null;
  showQuotes?: boolean;
}) {
  useEffect(() => {
    const before = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = before;
    };
  }, []);

  return createPortal(
    <div className="aq-modal-overlay" role="dialog" aria-modal="true" aria-label="명세서">
      <AutoQuote key={orderId} orderId={orderId} viewOnly onClose={onClose} onOpenOrder={onOpenOrder} onWorksheet={onWorksheet} sheetPdf={sheetPdf} showQuotes={showQuotes} />
    </div>,
    document.body,
  );
}
