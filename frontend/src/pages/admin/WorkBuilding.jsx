import { useMemo, useState } from "react";
import WorksheetThumbnail from "../../components/common/WorksheetThumbnail.jsx";
import { SLOT_TO_WORKERS } from "../../data/workers.js";

// 작업현황 — 날짜별 한 화면. 그 날 나갈 지시서만.
// 한 줄 = [발주관리 작업지시서 카드(FS·폴더·공유 버튼 뺀 것)] + [그 지시서에 배정된 부서들 점 한 줄].
// 부서 순서는 작업마다 달라서 그냥 층 순서(5→4→3→1층)로, 맨 오른쪽은 배송팀.
// 점은 그 부서 사람이 [작업완료](휴대폰) 또는 QR 찍기를 하면 초록으로 채워진다.

// slots = 워처 분배함 슬롯 라벨(data/workers.js SLOT_TO_WORKERS 키). 여러 개면 합친 부서(배송팀).
const DEPARTMENTS = [
  { key: "acrylic-laser", label: "아크릴부(레이져)", floor: 5, slots: ["아크릴부(레이져)"] },
  { key: "cap", label: "캡/일체형", floor: 4, slots: ["캡/일체형작업실"] },
  { key: "sheet", label: "시트커팅실", floor: 4, slots: ["시트/도안실"] },
  { key: "epoxy", label: "에폭시", floor: 4, slots: ["에폭시실"] },
  { key: "assembly", label: "조립부", floor: 4, slots: ["조립부"] },
  { key: "led", label: "LED조립", floor: 4, slots: ["LED조립"] },
  { key: "neon", label: "아크릴네온", floor: 3, slots: ["아크릴/실리콘네온"] },
  { key: "welding", label: "레이저용접", floor: 3, slots: ["레이져용접"] },
  { key: "choi", label: "김민우과장", floor: 3, slots: ["최창영부장"] },
  { key: "rubber", label: "고무스카시", floor: 3, slots: ["고무스카시(CNC)"] },
  { key: "frame", label: "후레임실", floor: 1, slots: ["후레임실"] },
  { key: "paint", label: "도장실", floor: 1, slots: ["도장실"] },
  { key: "delivery", label: "배송팀", floor: null, slots: ["배송1팀", "배송2팀", "이휘원실장"] },
].map((d) => ({
  ...d,
  members: Array.from(new Set(d.slots.flatMap((s) => SLOT_TO_WORKERS[s] || []))),
}));

const WEEK = ["일", "월", "화", "수", "목", "금", "토"];

// 같은 날 나가는 것끼리 순서 — 퀵 · 화물/택배 · 납품/찾으러옴 · 지방화물 · 추후결정
const DELIVERY = {
  QUICK: { rank: 1, label: "퀵" },
  CARGO: { rank: 2, label: "화물/택배" },
  DIRECT: { rank: 3, label: "우리가 납" },
  PICKUP: { rank: 3, label: "찾으러오심" },
  LOCAL_CARGO: { rank: 4, label: "지방화물" },
};
const deliveryOf = (o) => DELIVERY[o.deliveryMethod] || { rank: 5, label: "추후결정" };

const ymdOf = (d) => {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const dueYmd = (o) => (o.dueDate ? String(o.dueDate).split("T")[0] : "");

function hhmm(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function dayDiff(ymd) {
  const [y, m, d] = ymd.split("-").map(Number);
  const t = new Date();
  t.setHours(0, 0, 0, 0);
  return Math.round((new Date(y, m - 1, d).getTime() - t.getTime()) / 86400000);
}

// 발주관리와 같은 납기 배지 — 지남/오늘/내일만.
function dueBadge(ymd) {
  if (!ymd) return null;
  const diff = dayDiff(ymd);
  if (diff < 0) return { kind: "overdue", text: `${-diff}일 지남` };
  if (diff === 0) return { kind: "today", text: "오늘" };
  if (diff === 1) return { kind: "tomorrow", text: "내일" };
  return null;
}

function dueLabel(o) {
  const ymd = dueYmd(o);
  if (!ymd) return "-";
  const [y, m, d] = ymd.split("-").map(Number);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(m)}-${pad(d)} (${WEEK[new Date(y, m - 1, d).getDay()]}) ${deliveryOf(o).label}`;
}

// 이 지시서의 부서 점들(층 순서) + 각 부서 완료 여부.
// 배부 때 고른 부서 + 배부 땐 안 골랐는데 중간에 그 부서 사람이 완료(휴대폰/QR)한 부서(added).
//  예: 도장실 안 골랐는데 급하게 도장 추가돼서 왕종길이 찍음 → 도장실 점이 층 순서 자리에 끼어 초록.
// 완료한 사람이 이미 배정된 부서 소속이면 그 부서로 친다(정숙자가 LED 기계로 찍어도 시트커팅실만 초록).
function stepsOf(order) {
  const slots = Array.isArray(order.departmentSlots) ? order.departmentSlots : [];
  const wcs = (Array.isArray(order.workerCompletions) ? order.workerCompletions : [])
    .filter((c) => c?.worker && c?.completedAt);
  const assigned = new Set(DEPARTMENTS.filter((d) => d.slots.some((s) => slots.includes(s))).map((d) => d.key));
  const added = new Set();
  for (const c of wcs) {
    const mine = DEPARTMENTS.filter((d) => d.members.includes(c.worker));
    if (mine.some((d) => assigned.has(d.key))) continue;
    for (const d of mine) added.add(d.key);
  }
  return DEPARTMENTS.filter((d) => assigned.has(d.key) || added.has(d.key)).map((d) => {
    const hit = wcs
      .filter((c) => d.members.includes(c.worker))
      .sort((a, b) => new Date(a.completedAt).getTime() - new Date(b.completedAt).getTime())[0];
    return { dept: d, doneAt: hit?.completedAt || null, by: hit?.worker || "", added: !assigned.has(d.key) };
  });
}

// 발주관리 작업지시서 카드와 같은 모양(같은 클래스) — FS·폴더·공유 버튼만 뺐다.
// wt-card 로 이 탭에서만 위아래 여백을 줄인다(발주관리 카드는 그대로).
function OrderCard({ order, onOpen }) {
  const badge = dueBadge(dueYmd(order));
  const hasPhotos = !!order.evidenceLastUploadedAt;
  const hasChange = !!order.worksheetRevisedAt || !!(order.worksheetChangeNote || "").trim();
  return (
    <div
      className="order-card order-card--v2 order-card--order oc2-st-none wt-card"
      onClick={() => onOpen?.(order)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen?.(order);
        }
      }}
    >
      <div className="order-card-thumb-wrap">
        <WorksheetThumbnail
          pdfUrl={order.worksheetPdfUrl || null}
          thumbnailUrl={order.worksheetThumbnailUrl || null}
          fallback={
            <div className="order-card-thumb-empty">
              <span className="order-card-thumb-empty-title">{order.title || "지시서 없음"}</span>
            </div>
          }
        />
        {(hasPhotos || hasChange) && (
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
            {hasChange && (
              <span className="oc2-chip">
                <span className="oc2-dot oc2-dot--change" />
                변경됨
              </span>
            )}
          </div>
        )}
      </div>
      <div className="oc2-body">
        <div className="oc2-meta">
          <span className="oc2-co">{order.clientCompanyName || "-"}</span>
          <span className="oc2-due">
            {badge && <b className={`oc2-due-${badge.kind}`}>{badge.text}</b>}
            {dueLabel(order)}
          </span>
        </div>
        {order.title && <h3 className="oc2-title">{order.title}</h3>}
        <div className="oc2-sub">
          <span className="oc2-num">{order.orderNumber}</span>
        </div>
      </div>
    </div>
  );
}

// 부서 점 한 줄 — 점 사이를 선으로 잇고, 완료된 부서 앞 선은 초록.
function DeptTrack({ steps }) {
  if (steps.length === 0) {
    return <div className="wt-track-empty">배정된 부서가 없어요</div>;
  }
  return (
    <ol className="wt-track">
      {steps.map(({ dept, doneAt, by, added }) => (
        <li
          key={dept.key}
          className={`wt-step${doneAt ? " is-done" : ""}${added ? " is-added" : ""}`}
          title={`${dept.label}${added ? " (배부 때 없던 부서 — 중간에 추가됨)" : ""} · ${doneAt ? `${by} ${hhmm(doneAt)} 완료` : "아직"}`}
        >
          <span className="wt-dot" aria-hidden="true">
            {doneAt && (
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3.5 8.5l3 3 6-7" />
              </svg>
            )}
          </span>
          <span className="wt-step-name">
            {dept.label}
            {added && <em className="wt-added">추가</em>}
          </span>
          <span className="wt-step-time">{doneAt ? hhmm(doneAt) : dept.floor ? `${dept.floor}층` : ""}</span>
        </li>
      ))}
    </ol>
  );
}

export default function WorkBuilding({ orders, onOpenOrder }) {
  const [day, setDay] = useState(() => {
    const t = new Date();
    t.setHours(0, 0, 0, 0);
    return t;
  });
  const ymd = ymdOf(day);
  const isTodayView = dayDiff(ymd) === 0;
  const shift = (n) =>
    setDay((d) => {
      const x = new Date(d);
      x.setDate(x.getDate() + n);
      return x;
    });
  const goToday = () => {
    const t = new Date();
    t.setHours(0, 0, 0, 0);
    setDay(t);
  };

  const rows = useMemo(() => {
    const list = orders.filter((o) => o.requestType === "ORDER" && dueYmd(o) === ymd);
    list.sort(
      (a, b) =>
        deliveryOf(a).rank - deliveryOf(b).rank ||
        String(a.clientCompanyName || "").localeCompare(String(b.clientCompanyName || ""), "ko"),
    );
    return list.map((o) => {
      const steps = stepsOf(o);
      return { order: o, steps, allDone: steps.length > 0 && steps.every((s) => s.doneAt) };
    });
  }, [orders, ymd]);

  const doneCount = rows.filter((r) => r.allDone).length;

  return (
    <section className="wt" aria-label="날짜별 작업 현황">
      <header className="wt-head">
        <div className="wt-daynav">
          <button type="button" className="wt-navbtn" onClick={() => shift(-1)} aria-label="전날">
            <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12.5 4.5L7 10l5.5 5.5" /></svg>
          </button>
          <h2 className="wt-day">
            {day.getMonth() + 1}월 {day.getDate()}일 <span>{WEEK[day.getDay()]}요일</span>
          </h2>
          <button type="button" className="wt-navbtn" onClick={() => shift(1)} aria-label="다음날">
            <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M7.5 4.5L13 10l-5.5 5.5" /></svg>
          </button>
          {isTodayView ? (
            <span className="wt-today-badge">오늘</span>
          ) : (
            <button type="button" className="wt-gotoday" onClick={goToday}>오늘로</button>
          )}
        </div>
        <div className="wt-summary">
          나갈 지시서 <b>{rows.length}</b>건 · 모든 부서 끝남 <b className="wt-summary-done">{doneCount}</b>건
        </div>
      </header>

      {rows.length === 0 ? (
        <div className="wt-empty">이 날 나갈 지시서가 없어요</div>
      ) : (
        <div className="wt-rows">
          {rows.map(({ order, steps, allDone }) => (
            <div className={`wt-row${allDone ? " is-all-done" : ""}`} key={order.id}>
              <OrderCard order={order} onOpen={onOpenOrder} />
              <DeptTrack steps={steps} />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
