import { useMemo, useState } from "react";
import WorksheetThumbnail from "../../components/common/WorksheetThumbnail.jsx";
import { SLOT_TO_WORKERS } from "../../data/workers.js";

// 작업현황 — 건물 보기.
// 1~5층 건물을 크게 그리고, 층마다 부서(자리)를 한 줄씩. 한 줄 = 그 부서에 배정된 지시서를 가로로 나열:
//   왼쪽 절반 = 오늘·내일(+지난) 나갈 것 중 아직 안 된 것 — 납기 빠른 순, 같은 날이면 배송방법 순.
//   오른쪽 절반 = 완료된 것(휴대폰 [작업완료] 든 QR 찍기든 같은 기록).
// slot = 워처 분배함 슬롯 라벨(data/workers.js SLOT_TO_WORKERS 키와 같은 글자). 직원은 거기서 가져온다.
// qr: true = QR 기계(M5Stack ATOM)가 놓이는 자리. 나머지 자리는 지금처럼 모바일 [작업완료]로 완료.
// 층이 따로 없는 자리(배송1·2팀, 이휘원실장)는 1층에 둔다. 홍철웅팀장(비활성)은 안 그린다.
const FLOORS = [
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


const NO_MEMBERS = [];

function isToday(iso) {
  if (!iso) return false;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return false;
  const t = new Date();
  return d.getFullYear() === t.getFullYear() && d.getMonth() === t.getMonth() && d.getDate() === t.getDate();
}

function hhmm(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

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

// 같은 납기끼리 묶어 그룹 머리표를 끼우기 위한 키.
const dueGroup = (diff) => (diff < 0 ? "overdue" : diff === 0 ? "today" : diff === 1 ? "tomorrow" : "later");
const DUE_GROUP_LABEL = { overdue: "납기 지남", today: "오늘", tomorrow: "내일", later: "모레 이후" };

function SheetCard({ item, done, onOpen }) {
  const { order, diff, at, by } = item;
  const dv = deliveryOf(order);
  return (
    <button
      type="button"
      className={`wb-card ${done ? "wb-card--done" : `wb-card--${dueGroup(diff)}`}`}
      onClick={() => onOpen?.(order)}
      title={`${order.clientCompanyName || "-"} · ${order.title || order.orderNumber}\n납기 ${dueText(diff)} · ${dv.label}${done ? `\n${by || ""} ${hhmm(at)} 완료` : ""}`}
    >
      <div className="wb-card-thumb">
        <WorksheetThumbnail
          pdfUrl={order.worksheetPdfUrl || null}
          thumbnailUrl={order.worksheetThumbnailUrl || null}
          fallback={<div className="wb-card-empty">{order.title || "지시서"}</div>}
        />
        <span className={`wb-dv wb-dv--${dv.tone}`}>{dv.label}</span>
        {done && (
          <span className="wb-card-check" aria-hidden="true">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3.5 8.5l3 3 6-7" />
            </svg>
          </span>
        )}
      </div>
      <div className="wb-card-company">{order.clientCompanyName || "-"}</div>
      <div className="wb-card-sub">
        {done ? (
          <><b className="wb-card-time">{hhmm(at)}</b> {by}</>
        ) : (
          order.title || order.orderNumber
        )}
      </div>
    </button>
  );
}

// 안 된 것 줄 — 납기가 바뀌는 자리마다 세로 머리표(납기 지남 / 오늘 / 내일 / 모레 이후)를 끼운다.
function PendingStrip({ items, onOpen }) {
  const out = [];
  let prev = null;
  for (const it of items) {
    const g = dueGroup(it.diff);
    if (g !== prev) {
      const n = items.filter((x) => dueGroup(x.diff) === g).length;
      out.push(
        <div key={`g-${g}`} className={`wb-group wb-group--${g}`}>
          <span>{DUE_GROUP_LABEL[g]}</span>
          <b>{n}</b>
        </div>,
      );
      prev = g;
    }
    out.push(<SheetCard key={it.order.id} item={it} done={false} onOpen={onOpen} />);
  }
  return out;
}

function SeatLane({ seat, work, onOpen }) {
  const { soon, later, done } = work;
  const [showLater, setShowLater] = useState(false);
  const pending = showLater ? [...soon, ...later] : soon;
  return (
    <div className="wb-lane">
      <div className="wb-dept">
        <span className="wb-dept-name">{seat.label}</span>
        {seat.qr && <span className="wb-qr" title="이 자리에 QR 기계가 있습니다">QR</span>}
      </div>

      <div className="wb-zone wb-zone--todo">
        <div className="wb-strip">
          {pending.length === 0 ? (
            <div className="wb-zone-empty">오늘·내일 남은 작업 없음</div>
          ) : (
            <PendingStrip items={pending} onOpen={onOpen} />
          )}
          {later.length > 0 && (
            <button type="button" className="wb-more" onClick={() => setShowLater((v) => !v)}>
              {showLater ? "접기" : <>모레 이후<b>+{later.length}</b></>}
            </button>
          )}
        </div>
      </div>

      <div className="wb-zone wb-zone--done">
        <div className="wb-strip">
          {done.length === 0 ? (
            <div className="wb-zone-empty">아직 완료 없음</div>
          ) : (
            done.map((it) => <SheetCard key={it.order.id} item={it} done onOpen={onOpen} />)
          )}
        </div>
      </div>
    </div>
  );
}

function Kpi({ label, value, tone, sub }) {
  return (
    <div className={`wb-kpi wb-kpi--${tone}`}>
      <div className="wb-kpi-label">{label}</div>
      <div className="wb-kpi-value">{value}</div>
      {sub && <div className="wb-kpi-sub">{sub}</div>}
    </div>
  );
}

const WEEK = ["일", "월", "화", "수", "목", "금", "토"];

export default function WorkBuilding({ orders, onOpenOrder }) {
  // 부서별 계산은 한 번에 — 위 요약 숫자와 각 줄이 같은 결과를 쓴다.
  const floors = useMemo(
    () =>
      FLOORS.filter((f) => f.seats.length > 0).map((f) => ({
        ...f,
        seats: f.seats.map((seat) => {
          const members = SLOT_TO_WORKERS[seat.slot] || NO_MEMBERS;
          return { seat, work: { members, ...buildSeatWork(seat, members, orders) } };
        }),
      })),
    [orders],
  );

  const sum = useMemo(() => {
    let soon = 0, urgent = 0, doneToday = 0, done = 0;
    for (const f of floors) {
      for (const { work } of f.seats) {
        soon += work.soon.length;
        urgent += work.soon.filter((it) => it.diff <= 0).length;
        done += work.done.length;
        doneToday += work.done.filter((it) => isToday(it.at)).length;
      }
    }
    const pct = soon + done === 0 ? 100 : Math.round((done / (soon + done)) * 100);
    return { soon, urgent, doneToday, pct };
  }, [floors]);

  const now = new Date();
  return (
    <section className="wb" aria-label="부서별 작업 현황">
      <header className="wb-head">
        <div>
          <h2 className="wb-title">작업 현황</h2>
          <div className="wb-date">
            {now.getMonth() + 1}월 {now.getDate()}일 ({WEEK[now.getDay()]}) · 오늘·내일 나갈 지시서 기준
          </div>
        </div>
        <div className="wb-kpis">
          <Kpi label="급함 (지남·오늘)" value={sum.urgent} tone={sum.urgent ? "red" : "mute"} />
          <Kpi label="남은 작업" value={sum.soon} tone="ink" />
          <Kpi label="오늘 완료" value={sum.doneToday} tone="ink" />
          <Kpi label="진행률" value={`${sum.pct}%`} tone="ink" />
        </div>
      </header>

      <div className="wb-legend">
        <span className="wb-legend-dept">부서</span>
        <span className="wb-legend-todo">아직 안 됨 <small>납기 빠른 순 · 퀵 › 화물/택배 › 납품·찾으러옴 › 지방화물 › 추후결정</small></span>
        <span className="wb-legend-done">완료 <small>휴대폰 · QR</small></span>
      </div>

      {floors.map((f) => (
        <div className="wb-floor" key={f.floor}>
          <div className="wb-floor-head">
            <span className="wb-floor-num">{f.floor}층</span>
            <span className="wb-floor-line" />
          </div>
          {f.seats.map(({ seat, work }) => (
            <SeatLane key={seat.slot} seat={seat} work={work} onOpen={onOpenOrder} />
          ))}
        </div>
      ))}
    </section>
  );
}
