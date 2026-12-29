import { useEffect, useRef, useState } from 'react';
import type { ComponentType } from 'react';
import PdfViewerJs from '../../../components/common/PdfViewer.jsx';
import { getEstimate, getOrder } from '../autoquote/annot/api';
import type { OrderContext, SalesInvoice } from '../autoquote/annot/api';
import FitWorksheet from '../scrap/FitWorksheet';
import { ZoomBox } from '../scrap/ScrapViewer';
import '../scrap/Scrap.css';

const PdfViewer = PdfViewerJs as unknown as ComponentType<{ url: string; minDpr?: number }>;

type Row = Record<string, unknown>;
interface Doc {
  rows: Row[];
  linked: { id: number; orderNumber: string }[]; // 합친 명세서면 같이 쓴 지시서들
}

const text = (v: unknown): string => String(v ?? '').trim();
const num = (v: unknown): number | null => {
  const m = text(v).replace(/,/g, '').match(/-?\d+(\.\d+)?/);
  return m ? Number(m[0]) : null;
};
const show = (v: unknown): string => (num(v) == null ? text(v) : (num(v) as number).toLocaleString());
/** 서버 집계와 같은 규칙 — 공급가액, 없으면 단가 × 수량(빈 수량은 1). */
const amount = (r: Row): number | null => {
  const p = num(r['단가']);
  return num(r['공급가액']) ?? (p == null ? null : p * (num(r['수량']) || 1));
};
const no = (n: string): string => n.replace(/^(주문|견적)-/, '');

/** 명세서 1장 보기 — 왼쪽 지시서, 오른쪽 홈페이지 명세서. 보기 전용이고, [명세서 열어보기]가 명세서작성 화면을 새 탭으로 연다. */
export default function InvoiceView({ token, list, at, onMove, onClose }: {
  token: string | null | undefined;
  list: SalesInvoice[];
  at: number;
  onMove: (i: number) => void;
  onClose: () => void;
}) {
  const v = list[at];
  const [doc, setDoc] = useState<Doc | null>(null);
  const [failed, setFailed] = useState(false);
  const [sheet, setSheet] = useState(v.orderId); // 왼쪽에 보여줄 지시서
  const [order, setOrder] = useState<OrderContext | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [wide] = useState(() => window.matchMedia('(min-width: 861px)').matches); // 뷰어의 끌기는 마우스용이라 휴대폰은 맞춤 그림

  useEffect(() => {
    let alive = true;
    setDoc(null);
    setFailed(false);
    setSheet(v.orderId);
    getEstimate(token, v.orderId)
      .then((d) => {
        if (!alive) return;
        const grid = d?.estimate?.grid;
        const linked = d?.estimate?.linkedOrders;
        setDoc({
          rows: (Array.isArray(grid) ? (grid as Row[]) : []).filter((r) => ['품목코드', '품목', '규격', '단가', '비고'].some((k) => text(r[k]))),
          linked: Array.isArray(linked) && linked.length > 1 ? linked : [],
        });
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [token, v.orderId]);

  useEffect(() => {
    let alive = true;
    setOrder(null);
    getOrder(token, sheet)
      .then((o) => alive && setOrder(o))
      .catch(() => {}); // 못 받으면 아래에서 작은 그림으로 대신
    return () => {
      alive = false;
    };
  }, [token, sheet]);

  useEffect(() => {
    const before = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    box.current?.focus();
    return () => {
      document.body.style.overflow = before;
    };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowLeft' && at > 0) onMove(at - 1);
      if (e.key === 'ArrowRight' && at < list.length - 1) onMove(at + 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [at, list.length, onClose, onMove]);

  const hasRemark = !!doc?.rows.some((r) => text(r['비고']));
  return (
    <div className="sa-view" role="dialog" aria-modal="true" aria-label={`${v.client} 명세서`} ref={box} tabIndex={-1}>
      <header>
        <button type="button" onClick={onClose}>‹ 목록</button>
        <span className="nav">
          <button type="button" aria-label="앞 명세서" disabled={at === 0} onClick={() => onMove(at - 1)}>‹</button>
          {at + 1} / {list.length}
          <button type="button" aria-label="다음 명세서" disabled={at === list.length - 1} onClick={() => onMove(at + 1)}>›</button>
        </span>
        <a href={`/admin/orders?estimate=${v.orderId}`} target="_blank" rel="noreferrer">명세서 열어보기</a>
      </header>
      <div className="sa-view-body">
        <section className="sheet">
          {!!doc?.linked.length && (
            <div className="sa-chips">
              {doc.linked.map((l) => (
                <button type="button" key={l.id} aria-pressed={l.id === sheet} onClick={() => setSheet(l.id)}>
                  {no(l.orderNumber)}
                </button>
              ))}
            </div>
          )}
          <div className="ws">
            {order?.worksheetPdfUrl && wide ? (
              // 발주관리의 크게 보기와 같은 뷰어 — 보이는 부분만 그때그때 그려 가볍고, 확대해도 선명하다
              <PdfViewer key={order.worksheetPdfUrl} url={order.worksheetPdfUrl} minDpr={2} />
            ) : (
              <ZoomBox resetKey={String(sheet)}>
                <FitWorksheet
                  key={order ? `o${order.id}` : 'wait'} // 작은 그림 → PDF 로 바뀔 때 새로 붙여야 크기를 다시 잰다
                  pdfUrl={order?.worksheetPdfUrl}
                  thumbUrl={order?.worksheetThumbnailUrl ?? (sheet === v.orderId ? v.thumb : null)}
                  title="지시서 그림이 없어요"
                />
              </ZoomBox>
            )}
          </div>
        </section>
        <section className="bill">
          <h2>{v.client}</h2>
          <p className="sa-sub">
            {Number(v.date.slice(5, 7))}월 {Number(v.date.slice(8))}일 발행, 주문번호 {no(v.orderNumber)}
          </p>
          <p className="total">{v.revenue.toLocaleString()}원</p>
          {failed && <p>명세서를 불러오지 못했어요. 목록으로 갔다가 다시 눌러 주세요.</p>}
          {!doc && !failed && <p className="sa-sub">명세서를 불러오는 중…</p>}
          {doc && (
            <div className="sa-scroll">
              <table>
                <thead>
                  <tr>
                    <th>품목코드</th>
                    <th className="l">품목</th>
                    <th className="l">규격</th>
                    <th>수량</th>
                    <th>단가</th>
                    <th>공급가액</th>
                    {hasRemark && <th className="l">비고</th>}
                  </tr>
                </thead>
                <tbody>
                  {doc.rows.map((r, i) => (
                    <tr key={i}>
                      <td>{text(r['품목코드'])}</td>
                      <td className="l wrap">{text(r['품목'])}</td>
                      <td className="l wrap">{text(r['규격'])}</td>
                      <td>{show(r['수량'])}</td>
                      <td>{show(r['단가'])}</td>
                      <td>
                        <b>{amount(r)?.toLocaleString() ?? ''}</b>
                      </td>
                      {hasRemark && <td className="l wrap">{text(r['비고'])}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
