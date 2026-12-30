import { useState } from 'react';
import { useBackClose } from '../../../hooks/useBackClose.js';
import StatementModal from '../../admin/analytics/StatementModal.tsx';

/** 관리자모드 [명세서 보기] — PC·매출분석과 같은 명세서 화면(사용자 2026-12-30, 따로 만들지 않는다). */
export default function StatementView({ orderId, pdfDoc, onClose }) {
    const [id, setId] = useState(orderId); // 합친 명세서면 다른 지시서로 옮겨 볼 수 있다
    const close = useBackClose(onClose);
    return <StatementModal orderId={id} onOpenOrder={setId} onClose={close} sheetPdf={id === orderId ? pdfDoc : null} showQuotes />;
}
