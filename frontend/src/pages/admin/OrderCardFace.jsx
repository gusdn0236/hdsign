/**
 * 지시서 카드(A안, 2026-12-30) — 명세서·작업중·작업완료 탭, 이지폼 지시서 고르기 창이 같이 쓴다.
 * 위에서부터: 견적 띠(있을 때만) → 지시서 그림 → 거래처·납기 → 맨 아랫줄.
 * 명세서 탭의 맨 아랫줄(CardBar)은 상태이면서 버튼이다. 고르기 창은 상태만, 다른 탭은 children(FS·폴더·공유)이 온다.
 */
import WorksheetThumbnail from "../../components/common/WorksheetThumbnail.jsx";
import { quoteAttachedText } from "../../utils/quoteNotes.js";
import "./OrderAdmin.css";
import {
  WORKSHEET_SIZE_WARN_BYTES,
  dueParts,
  formatCardTime,
  formatFileSize,
  getSoonBadge,
  shortOrderNo,
  stmtStateOf,
} from "./orderCardUtils.js";

export const QuotePenIcon = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 13l.8-3.2L10.9 2.7l2.4 2.4-7.1 7.1z" />
    <path d="M9.4 4.2l2.4 2.4" />
  </svg>
);

const Icon = ({ children }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);
const BAR_ICON = {
  none: <path d="M4 20h4L19 9l-4-4L4 16z" />,
  draft: <><circle cx="12" cy="12" r="8.5" /><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" /></>,
  pending: <><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></>,
  editing: <circle cx="12" cy="12" r="5" fill="currentColor" stroke="none" />,
  done: <path d="M5 12.5l4.5 4.5L19 7" />,
};
const BAR_LABEL = { none: "명세서 전", draft: "임시저장", pending: "이지폼 완료", editing: "작성 중", done: "명세서 완료" };

/** 맨 아랫줄 — onAct 가 있으면 버튼(명세서 작성·이어쓰기·수정·연결하기), 없으면 상태만. */
function CardBar({ state, who, time, hasEstimate, onAct }) {
  const act = { none: "", draft: "이어쓰기", pending: "연결하기", editing: "", done: hasEstimate ? "수정" : "작성" }[state];
  const body = (
    <>
      <Icon>{BAR_ICON[state]}</Icon>
      <b>{state === "none" && onAct ? "명세서 작성" : BAR_LABEL[state]}</b>
      {who && <span className="oc-bar-who">{who}{time ? ` ${time}` : ""}</span>}
      {onAct && act && <span className="oc-bar-act">{act}</span>}
    </>
  );
  const cls = `oc-bar oc-bar--${state}`;
  if (!onAct) return <div className={cls}>{body}</div>;
  return (
    <button
      type="button"
      className={`${cls} is-act`}
      onClick={(e) => {
        e.stopPropagation();
        onAct();
      }}
    >
      {body}
    </button>
  );
}

export default function OrderCardFace({
  order,
  statementView = false, // 명세서 상태가 중요한 곳(명세서 탭·고르기 창) — 바탕색 + 맨 아랫줄 상태
  onStatement = null, // 맨 아랫줄을 누르면(명세서 작성·수정·연결)
  dayGrouped = false, // 위에 날짜 제목이 있는 화면(작업중) — 카드에는 날짜 대신 배송방법만
  bigNo = false, // 주문번호로 찾는 화면(고르기 창) — 번호를 크게
  editingHolder = null,
  efPending = false,
  quoteAsk = null, // 견적요청 중이면 { by }
  quoteWritten = null, // 사장님 견적서가 첨부됐으면 { by }
  isTrash = false,
  daysLeft = null,
  isOrderPage = true,
  className = "",
  onClick,
  marks = null, // 그림 왼쪽 아래 표시(묶음 등)
  tools = null, // 그림 오른쪽 위 — 마우스를 올리면 나옴
  topLeft = null, // 고른 표시 등 늘 보이는 것
  topRight = null,
  thumbOverlay = null,
  children = null, // 맨 아랫줄 위(명세서 탭) 또는 대신(다른 탭) 놓는 버튼
  ...rest
}) {
  const state = stmtStateOf(order, { editingHolder, efPending });
  const author = (order.estimateEditorName || "").trim();
  const who = state === "editing" ? editingHolder : state === "done" || state === "draft" ? author : "";
  const time = state === "done" && order.easyformUploadedAt ? formatCardTime(order.easyformUploadedAt) : "";
  const soon = getSoonBadge(order.dueDate);
  const due = dueParts(order.dueDate, order.deliveryMethod);
  const no = shortOrderNo(order.orderNumber);
  const size = order.worksheetPdfSize ? formatFileSize(order.worksheetPdfSize) : "";
  const isLargePdf = order.worksheetPdfSize >= WORKSHEET_SIZE_WARN_BYTES;
  const changeNote = (order.worksheetChangeNote || "").trim();
  const hasChange = !!order.worksheetRevisedAt || !!changeNote;
  const title = order.title || (order.requestType === "QUOTE" ? "견적 문의" : "");
  const noEl = <span className="oc-no" title={size ? `지시서 용량 ${size}` : undefined}>{no}</span>;

  return (
    <div
      className={`order-card oc ${statementView ? `oc--${state}` : ""} ${editingHolder ? "oc-editing" : ""} ${className}`}
      onClick={onClick}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return; // 카드 안 버튼의 Enter 는 그 버튼 몫
        if (onClick && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onClick(e);
        }
      }}
      {...rest}
    >
      <div className="oc-top">
        {statementView && quoteAsk && (
          <div className="oc-quote oc-quote--ask">
            <Icon><path d="M12 5v9M12 18.5v.5" /></Icon>
            <span>{quoteAsk.by ? `${quoteAsk.by}님이 견적을 요청했어요` : "견적을 요청했어요"}</span>
          </div>
        )}
        {statementView && quoteWritten && (
          <div className="oc-quote">
            <QuotePenIcon />
            <span>{quoteAttachedText(quoteWritten.by)}</span>
          </div>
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
          {/* 명세서 탭은 맨 아랫줄이 알려 주므로 다른 탭에서만 */}
          {editingHolder && !statementView && (
            <div className="oc-editing-band">
              <b>{editingHolder}</b>님 명세서 작성중
            </div>
          )}
          {topLeft && <div className="oc-pick">{topLeft}</div>}
          {topRight && <div className="oc-check">{topRight}</div>}
          <div className="oc-marks">
            {isTrash && daysLeft !== null && <span className="oc-mark">{daysLeft}일 남음</span>}
            {isTrash && daysLeft === null && <span className="oc-mark">작업완료</span>}
            {order.requestType === "QUOTE" && <span className="oc-mark">견적</span>}
            {hasChange && (
              <span className="oc-mark oc-mark--red" title={changeNote ? `지시서 변경 메모: ${changeNote}` : "지시서가 변경되었습니다"}>변경됨</span>
            )}
            {isLargePdf && <span className="oc-mark oc-mark--red" title="비정상적으로 큽니다(사진 압축 확인)">용량 {size}</span>}
            {!!order.evidenceLastUploadedAt && (
              <span className="oc-mark" title="작업 사진이 등록되어 있습니다">
                <Icon><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></Icon>
                사진
              </span>
            )}
            {marks}
          </div>
          {tools && <div className="oc-tools">{tools}</div>}
          {thumbOverlay}
        </div>
      </div>

      <div className="oc-info">
        {bigNo && <div className="oc-bigno">{no}</div>}
        <div className="oc-line">
          <b className="oc-co" title={order.clientCompanyName || undefined}>{order.clientCompanyName || "-"}</b>
          {dayGrouped ? <span className="oc-delivery">{due.delivery}</span> : !bigNo && noEl}
        </div>
        {title && <div className="oc-title">{title}</div>}
        {dayGrouped ? noEl : (
          <div className="oc-due">
            {soon && <b className={`oc-soon oc-soon--${soon.kind}`}>{soon.text}</b>}
            <span>{due.date}</span>
            {due.delivery && <span className="oc-due-how">{due.delivery}</span>}
          </div>
        )}
      </div>
      {children}
      {statementView && <CardBar state={state} who={who} time={time} hasEstimate={!!order.hasEstimate} onAct={onStatement} />}
    </div>
  );
}
