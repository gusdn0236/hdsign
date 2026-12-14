import { useMemo, useState } from "react";
import WorksheetThumbnail from "../../components/common/WorksheetThumbnail.jsx";
import { SLOT_TO_WORKERS, getWorkerHue } from "../../data/workers.js";

// 작업현황 — 건물 보기.
// 1~5층 건물을 크게 그리고, 층마다 부서(자리)를 한 줄씩. 한 줄 = 그 부서에 배정된 지시서를 가로로 나열:
//   왼쪽 절반 = 오늘·내일(+지난) 나갈 것 중 아직 안 된 것 — 납기 빠른 순, 같은 날이면 배송방법 순.
//   오른쪽 절반 = 완료된 것(휴대폰 [작업완료] 든 QR 찍기든 같은 기록).
// slot = 워처 분배함 슬롯 라벨(data/workers.js SLOT_TO_WORKERS 키와 같은 글자). 직원은 거기서 가져온다.
// qr: true = QR 기계(M5Stack ATOM)가 놓이는 자리. 나머지 자리는 지금처럼 모바일 [작업완료]로 완료.
// 층이 따로 없는 자리(배송1·2팀, 이휘원실장)는 1층에 둔다. 홍철웅팀장(비활성)은 안 그린다.
export const FLOORS = [
  { floor: 5, seats: [
    { slot: "아크릴부(레이져)", label: "아크릴부(레이져)", qr: true },
  ] },
  { floor: 4, seats: [
    { slot: "캡/일체형작업실", label: "캡/일체형", qr: true },
    { slot: "시트/도안실", label: "시트커팅실", qr: true },
    { slot: "에폭시실", label: "에폭시", qr: true },
    { slot: "조립부", label: "조립부" },
    { slot: "LED조립", label: "LED조립", qr: true },
  ] },
  { floor: 3, seats: [
    { slot: "아크릴/실리콘네온", label: "아크릴네온" },
    { slot: "레이져용접", label: "레이저용접" },
    { slot: "최창영부장", label: "최창영부장" },
    { slot: "고무스카시(CNC)", label: "고무스카시" },
  ] },
  { floor: 2, seats: [] },
  { floor: 1, seats: [
    { slot: "후레임실", label: "후레임실" },
    { slot: "도장실", label: "도장실", qr: true },
    { slot: "배송1팀", label: "배송1팀", qr: true },
    { slot: "배송2팀", label: "배송2팀" },
    { slot: "이휘원실장", label: "이휘원실장" },
  ] },
];


// 배송방법 우선순위 — 같은 날 나가는 것끼리 왼쪽부터 이 순서로.
// 1 퀵 · 2 화물/택배 · 3 우리가 납/찾으러오심 · 4 지방화물차 · 5 추후결정(그 외)
const DELIVERY = {
  QUICK: { rank: 1, label: "퀵", tone: "quick" },
  CARGO: { rank: 2, label: "화물/택배", tone: "cargo" },
  DIRECT: { rank: 3, label: "납품", tone: "direct" },
  PICKUP: { rank: 3, label: "찾으러옴", tone: "direct" },
  LOCAL_CARGO: { rank: 4, label: "지방화물", tone: "local" },
};
const DELIVERY_TBD = { rank: 5, label: "추후결정", tone: "tbd" };
const deliveryOf = (o) => DELIVERY[o.deliveryMethod] || DELIVERY_TBD;

// 납기까지 남은 날(오늘=0, 내일=1, 지남=음수). 납기 없으면 아주 먼 날로.
function daysUntil(dateStr) {
  if (!dateStr) return 9999;
  const [y, m, d] = String(dateStr).split("T")[0].split("-").map(Number);
  if (!y || !m || !d) return 9999;
  const t = new Date();
  t.setHours(0, 0, 0, 0);
  return Math.round((new Date(y, m - 1, d).getTime() - t.getTime()) / 86400000);
}

function dueText(diff) {
  if (diff >= 9999) return "납기 없음";
  if (diff < 0) return `${-diff}일 지남`;
  if (diff === 0) return "오늘";
  if (diff === 1) return "내일";
  return `${diff}일 뒤`;
}

const byDueThenDelivery = (a, b) =>
  a.diff - b.diff || deliveryOf(a.order).rank - deliveryOf(b.order).rank;

// 한 부서의 지시서 — 부서마다 기계 1대라, 그 부서 직원 중 누구든 완료하면 부서 몫 완료.
// 지시서 슬롯에 이 부서가 있으면 이 부서 일.
function buildSeatWork(seat, members, orders) {
  const soon = [];   // 오늘·내일(+지난) 안 된 것
  const later = [];  // 모레 이후 안 된 것
  const done = [];   // 완료 — 오늘 완료했거나, 오늘·내일 나갈 것
  for (const o of orders) {
    if (o.requestType !== "ORDER") continue;
    const slots = Array.isArray(o.departmentSlots) ? o.departmentSlots : [];
    if (!slots.includes(seat.slot)) continue;
    const diff = daysUntil(o.dueDate);
    const wcs = Array.isArray(o.workerCompletions) ? o.workerCompletions : [];
    const mine = wcs
      .filter((c) => c?.completedAt && members.includes(c.worker))
      .sort((x, y) => new Date(x.completedAt).getTime() - new Date(y.completedAt).getTime())[0];
    if (mine) {
      if (isToday(mine.completedAt) || diff <= 1) done.push({ order: o, diff, at: mine.completedAt, by: mine.worker });
      continue;
    }
    (diff <= 1 ? soon : later).push({ order: o, diff });
  }
  soon.sort(byDueThenDelivery);
  later.sort(byDueThenDelivery);
  done.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  return { soon, later, done };
}

function SheetCard({ item, done, onOpen }) {
  const { order, diff, at, by } = item;
  const dv = deliveryOf(order);
  const dueKind = diff < 0 ? "overdue" : diff === 0 ? "today" : diff === 1 ? "tomorrow" : "later";
  return (
    <button
      type="button"
      className={`wb-sheet ${done ? "wb-sheet--done" : `wb-sheet--${dueKind}`}`}
      onClick={() => onOpen?.(order)}
      title={`${order.clientCompanyName || "-"} · ${order.title || order.orderNumber}\n납기 ${dueText(diff)} · ${dv.label}${done ? `\n${by || ""} ${hhmm(at)} 완료` : ""}`}
    >
      <div className="wb-sheet-thumb">
        <WorksheetThumbnail
          pdfUrl={order.worksheetPdfUrl || null}
          thumbnailUrl={order.worksheetThumbnailUrl || null}
          fallback={<div className="wb-sheet-empty">{order.title || "지시서"}</div>}
        />
        {done && (
          <span className="wb-sheet-check" aria-hidden="true">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3.5 8.5l3 3 6-7" />
            </svg>
          </span>
        )}
      </div>
      <span className="wb-sheet-name">{order.clientCompanyName || "-"}</span>
      <span className="wb-sheet-meta">
        <span className={`wb-due wb-due--${done ? "done" : dueKind}`}>{done ? `✓ ${hhmm(at)}` : dueText(diff)}</span>
        <span className={`wb-dv wb-dv--${dv.tone}`}>{dv.label}</span>
      </span>
    </button>
  );
}

function SeatRow({ seat, orders, onOpen }) {
  const members = SLOT_TO_WORKERS[seat.slot] || [];
  const { soon, later, done } = useMemo(() => buildSeatWork(seat, members, orders), [seat, members, orders]);
  const [showLater, setShowLater] = useState(false);
  const urgent = soon.some((it) => it.diff <= 0);
  const pending = showLater ? [...soon, ...later] : soon;
  return (
    <div className={`wb-row ${urgent ? "is-urgent" : soon.length === 0 ? "is-clear" : ""}`}>
      {/* 부서 이름 + 직원 */}
      <div className="wb-person">
        <div className="wb-person-name">
          {seat.label}
          {seat.qr && <span className="wb-qr-tag" title="이 자리에 QR 기계가 있습니다">QR</span>}
        </div>
        <div className="wb-members">
          {members.length === 0 ? (
            <span className="wb-member wb-member--none">담당 없음</span>
          ) : (
            members.map((m) => (
              <span key={m} className="wb-member">
                <i style={{ background: `hsl(${getWorkerHue(m)}, 60%, 46%)` }} />
                {m}
              </span>
            ))
          )}
        </div>
        <div className="wb-counts">
          <span className="wb-count wb-count--todo">남음 <b>{soon.length}</b></span>
          <span className="wb-count wb-count--done">완료 <b>{done.length}</b></span>
        </div>
      </div>

      {/* 왼쪽 절반 — 오늘·내일 나갈 것 중 아직 안 된 것 */}
      <div className="wb-half wb-half--todo">
        <div className="wb-strip">
          {pending.length === 0 && (
            <div className="wb-strip-empty">오늘·내일 남은 작업 없음</div>
          )}
          {pending.map((it) => (
            <SheetCard key={it.order.id} item={it} done={false} onOpen={onOpen} />
          ))}
          {later.length > 0 && (
            <button type="button" className="wb-strip-more" onClick={() => setShowLater((v) => !v)}>
              {showLater ? "접기" : <>모레 이후<br /><b>+{later.length}</b></>}
            </button>
          )}
        </div>
      </div>

      {/* 오른쪽 절반 — 완료 */}
      <div className="wb-half wb-half--done">
        <div className="wb-strip">
          {done.length === 0 ? (
            <div className="wb-strip-empty">아직 완료 없음</div>
          ) : (
            done.map((it) => <SheetCard key={it.order.id} item={it} done onOpen={onOpen} />)
          )}
        </div>
      </div>
    </div>
  );
}

export default function WorkBuilding({ orders, onOpenOrder }) {
  return (
    <section className="wb-building" aria-label="층별 작업 현황">
      <div className="wb-roof">
        <div className="wb-roof-sign">HD사인</div>
      </div>
      <div className="wb-legend">
        <span className="wb-legend-head">부서</span>
        <span className="wb-legend-todo">오늘·내일 나갈 것 — 아직 안 됨 <small>(납기 빠른 순 · 퀵 → 화물/택배 → 납품/찾으러옴 → 지방화물 → 추후결정)</small></span>
        <span className="wb-legend-done">완료 <small>(휴대폰 [작업완료] · QR 찍기)</small></span>
      </div>
      {FLOORS.map((f) => (
        <div className="wb-floor" key={f.floor}>
          <div className="wb-floor-tag">
            <span className="wb-floor-num">{f.floor}F</span>
            <span className="wb-floor-windows" aria-hidden="true">
              {[0, 1, 2].map((i) => (
                <i key={i} className={f.seats.length > 0 ? "is-lit" : ""} style={{ animationDelay: `${i * 0.6}s` }} />
              ))}
            </span>
          </div>
          <div className="wb-floor-body">
            {f.seats.length === 0 ? (
              <div className="wb-floor-empty">배치된 자리 없음</div>
            ) : (
              f.seats.map((seat) => (
                <SeatRow key={seat.slot} seat={seat} orders={orders} onOpen={onOpenOrder} />
              ))
            )}
          </div>
        </div>
      ))}
      <div className="wb-ground" />
    </section>
  );
}
