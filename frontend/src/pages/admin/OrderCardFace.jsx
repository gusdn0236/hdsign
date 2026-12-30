/**
 * 주문 카드 겉모양(v2) — 명세서 탭(/admin/orders) 카드와 이지폼 지시서 고르기 카드가 **같은 컴포넌트**를 쓴다
 * (사용자 2026-12-15: 고르기 창 카드 모양·상태 표시가 명세서 탭과 달라 헷갈림).
 * 썸네일·칩·명세서 상태 알약·거래처/납기·제목·번호까지. 버튼 줄은 children 으로 받는다(고르기 창은 버튼 없음).
 */
import WorksheetThumbnail from "../../components/common/WorksheetThumbnail.jsx";
import { quoteAttachedText } from "../../utils/quoteNotes.js";
import "./OrderAdmin.css";
import {
  WORKSHEET_SIZE_WARN_BYTES,
  formatCardTime,
  formatDueDate,
  formatFileSize,
  getDueBadge,
  stmtStateOf,
} from "./orderCardUtils.js";


export const QuotePenIcon = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 13l.8-3.2L10.9 2.7l2.4 2.4-7.1 7.1z" />
    <path d="M9.4 4.2l2.4 2.4" />
  </svg>
);

export default function OrderCardFace({
  order,
  statementView = false, // 명세서 탭 모양(바탕색·완료 체크·상태 알약 늘 표시)
  editingHolder = null,
  efPending = false,
  quoteAsk = null, // 견적요청 중이면 { by } — 빨간 느낌표(사용자 2026-12-29: 느낌표는 견적요청일 때만)
  isTrash = false,
  daysLeft = null,
  isOrderPage = true,
  className = "",
  onClick,
  quoteWritten = null, // 사장님 견적서가 첨부됐으면 { by }
  topLeft = null, // 왼쪽 위 칩 옆에 더 붙일 것(묶음 칩 등)
  topRight = null, // 오른쪽 위(선택 체크 등)
  thumbOverlay = null, // 썸네일 위에 더 얹을 것
  children = null, // 몸통 맨 아래(버튼 줄)
  ...rest
}) {
  const stmtState = stmtStateOf(order, { editingHolder, efPending });
  const showStmtStatus = statementView || stmtState !== "none";
  const quoteAskText = quoteAsk ? (quoteAsk.by ? `${quoteAsk.by}님이 견적을 요청했어요` : "견적을 요청했어요") : "";
  const estimateAuthor = (order.estimateEditorName || "").trim();
  const doneAt = order.easyformUploadedAt ? formatCardTime(order.easyformUploadedAt) : "";
  const dueBadge = getDueBadge(order.dueDate);
  const isLargePdf = order.worksheetPdfSize >= WORKSHEET_SIZE_WARN_BYTES;
  const hasPhotos = !!order.evidenceLastUploadedAt;
  const worksheetChangeNote = (order.worksheetChangeNote || "").trim();
  const hasWorksheetChange = !!order.worksheetRevisedAt || !!worksheetChangeNote;
  const worksheetChangeTitle = worksheetChangeNote ? `지시서 변경 메모: ${worksheetChangeNote}` : "지시서가 변경되었습니다";
  const typeKey = order.requestType === "QUOTE" ? "quote" : "order";
  const stCls = statementView ? (stmtState === "pending" ? "draft oc2-st-pending" : stmtState) : "none";

  return (
    <div
      className={`order-card order-card--v2 order-card--${typeKey} oc2-st-${stCls} ${editingHolder ? "oc2-editing" : ""} ${isTrash ? "order-card--trash" : ""} ${className}`}
      onClick={onClick}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (onClick && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onClick(e);
        }
      }}
      {...rest}
    >
      {/* 견적 이름표 — 지시서를 가리지 않게 카드 위 테두리에 걸친다(사용자 2026-12-30) */}
      {statementView && quoteWritten && (
        <span className={`oc2-quote-attached oc2-quote-attached--card${quoteAsk && stmtState === "done" ? " oc2-quote-attached--tight" : ""}`}>
          <QuotePenIcon />
          <span>{quoteAttachedText(quoteWritten.by)}</span>
        </span>
      )}
      {/* 카드 바탕색·완료 체크는 명세서 탭 모양에서만 */}
      {statementView && quoteAsk && (
        <span
          className={`oc2-done-check oc2-review-mark${stmtState === "done" ? " oc2-review-mark--beside" : ""}`}
          title={quoteAskText}
          aria-label={quoteAskText}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 5v9" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" />
            <circle cx="12" cy="19" r="1.9" fill="currentColor" />
          </svg>
        </span>
      )}
      {statementView && stmtState === "done" && (
        <span className="oc2-done-check" title="명세서 완료" aria-label="명세서 완료">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 12.5l4 4 8-9" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      )}
      <div className="order-card-thumb-wrap">
        <WorksheetThumbnail
          pdfUrl={order.worksheetPdfUrl || null}
          thumbnailUrl={order.worksheetThumbnailUrl || null}
          fallback={
            <div className="order-card-thumb-empty">
              <span className="order-card-thumb-empty-title">
                {order.title || (isOrderPage ? "지시서 없음" : "견적 문의")}
              </span>
            </div>
          }
        />
        {/* 다른 PC 가 지금 명세서 작성 중 — 카드 흐리게 + 가운데 띠(사용자 2026-11-25, 세 탭 공통) */}
        {editingHolder && (
          <div className="oc2-editing-band" title={`${editingHolder}님이 명세서를 작성 중입니다`}>
            <span className="oc2-live" />
            <span>
              <b>{editingHolder}</b>님 명세서 작성중
            </span>
          </div>
        )}
        <div className="oc2-chips oc2-chips--top">
          <span className="oc2-chip-group">
            {isTrash ? (
              <span className="oc2-chip">
                <span className="oc2-dot oc2-dot--trash" />
                {daysLeft === null ? "작업완료" : `${daysLeft}일 남음`}
              </span>
            ) : null /* 작업중 태그는 뺌 — 어차피 진행 중인 것만 뜬다(사용자 2026-12-14) */}
            {typeKey === "quote" && <span className="oc2-chip oc2-chip--quote">견적</span>}
            {topLeft}
          </span>
          {topRight}
        </div>
        {(hasPhotos || hasWorksheetChange) && (
          <div className="oc2-chips oc2-chips--bottom">
            {hasPhotos && (
              <span className="oc2-chip" title="작업 사진이 등록되어 있습니다">
                <svg className="oc2-cam" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
                  <circle cx="12" cy="13" r="3.5" />
                </svg>
                사진
              </span>
            )}
            {hasWorksheetChange && (
              <span className="oc2-chip" title={worksheetChangeTitle}>
                <span className="oc2-dot oc2-dot--change" />
                변경됨
              </span>
            )}
          </div>
        )}
        {thumbOverlay}
      </div>

      <div className="oc2-body">
        {showStmtStatus && (
          <div className="oc2-status">
            {stmtState === "done" ? (
              <span className="oc2-pill oc2-pill--done" title="이지폼에 명세서 저장 완료">
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <circle cx="8" cy="8" r="8" fill="currentColor" />
                  <path d="M4.6 8.2l2.2 2.2 4.6-4.8" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                명세서 완료
              </span>
            ) : stmtState === "draft" ? (
              <span className="oc2-pill oc2-pill--draft" title="명세서 임시저장됨 (아직 이지폼 미입력)">
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="2" />
                  <path d="M8 1.5a6.5 6.5 0 0 1 0 13z" fill="currentColor" />
                </svg>
                임시저장
              </span>
            ) : stmtState === "pending" ? (
              <span className="oc2-pill oc2-pill--draft" title="이지폼에 작성은 완료됐고, 홈페이지에 연결만 하면 돼요">
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="2" />
                  <path d="M8 4.5V8l2.3 1.6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
                연결 대기중
              </span>
            ) : stmtState === "editing" ? (
              <span className="oc2-pill oc2-pill--editing" title={`${editingHolder}님이 명세서를 작성 중입니다`}>
                <span className="oc2-live" />
                작성 중
              </span>
            ) : (
              <span className="oc2-pill oc2-pill--none">
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeDasharray="3 2.2" />
                </svg>
                명세서 전
              </span>
            )}
            {stmtState === "editing" ? (
              <span className="oc2-who"><b>{editingHolder}</b></span>
            ) : (stmtState === "done" || stmtState === "draft") && (estimateAuthor || doneAt) ? (
              <span className="oc2-who">
                {estimateAuthor && <span className="oc2-av" aria-hidden="true">{estimateAuthor.slice(0, 1)}</span>}
                {estimateAuthor && <b>{estimateAuthor}</b>}
                {doneAt}
              </span>
            ) : null}
          </div>
        )}
        {statementView && quoteAsk && <div className="oc2-quote-ask">{quoteAskText}</div>}
        <div className="oc2-meta">
          <span className="oc2-co">{order.clientCompanyName || "-"}</span>
          <span className="oc2-due">
            {dueBadge && <b className={`oc2-due-${dueBadge.kind}`}>{dueBadge.text}</b>}
            {formatDueDate(order.dueDate, order.deliveryMethod)}
          </span>
        </div>
        {/* 제목 없으면 대체 글자 없이 칸 자체를 뺀다(빈 공간 최소화). */}
        {(order.title || order.requestType === "QUOTE") && <h3 className="oc2-title">{order.title || "견적 문의"}</h3>}
        <div className="oc2-sub">
          <span className="oc2-num">
            {order.orderNumber}
            {order.worksheetPdfSize ? (
              <>
                {" · "}
                <span
                  className={isLargePdf ? "oc2-size-large" : ""}
                  title={`지시서 PDF 용량: ${formatFileSize(order.worksheetPdfSize)}${isLargePdf ? " — 비정상적으로 큽니다(사진 압축 확인)" : ""}`}
                >
                  {formatFileSize(order.worksheetPdfSize)}
                </span>
              </>
            ) : null}
          </span>
          {/* 아래 회색 날짜(접수일·완료일)는 안 띄움 — 완료일은 다음날 오전 자동 완료 날짜라 의미 없고, 날짜는 위
              마감(납기) 하나면 된다(사용자 2026-12-15) */}
        </div>
        {children}
      </div>
    </div>
  );
}
