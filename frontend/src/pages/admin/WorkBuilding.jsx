import { useEffect, useMemo, useRef, useState } from "react";
import WorksheetThumbnail from "../../components/common/WorksheetThumbnail.jsx";
import PhotoLightbox from "../../components/common/PhotoLightbox.jsx";
import { SLOT_TO_WORKERS, OFFICE_WORKERS, QR_MACHINES } from "../../data/workers.js";
import { DEPARTMENTS, stepsOf, deliveryOf, dueYmd, deptMatchNames } from "../../data/workProgress.js";

const BASE_URL = import.meta.env.VITE_API_URL || "http://localhost:8080";
const watchKey = (orderNumber, deptKey) => `${orderNumber}|${deptKey}`;

// 작업현황 — 날짜별 한 화면. 그 날 나갈 지시서만.
// 한 줄 = [발주관리 작업지시서 카드(FS·폴더·공유 버튼 뺀 것)] + [그 지시서에 배정된 부서들 점 한 줄].
// 부서 순서는 작업마다 달라서 그냥 층 순서(5→4→3→1층)로, 맨 오른쪽은 배송팀.
// 점은 그 부서 사람이 [작업완료](휴대폰) 또는 QR 찍기를 하면 초록으로 채워진다.

const WEEK = ["일", "월", "화", "수", "목", "금", "토"];

const ymdOf = (d) => {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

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
function DeptTrack({ steps, order, watched, onAsk }) {
  // 점 위 카메라 → 그 사람이 올린 사진을 바로 크게(지시서 상세 모달 안 거치고).
  const [viewer, setViewer] = useState(null); // { photos, index }
  if (steps.length === 0) {
    return <div className="wt-track-empty">배정된 부서가 없어요</div>;
  }
  const openPhotos = (e, st) => {
    e.stopPropagation();
    setViewer({
      index: 0,
      photos: st.photos.map((f) => ({
        src: f.fileUrl,
        alt: f.originalName || "",
        dept: f.uploadedDepartment || st.label,
        time: f.createdAt ? `${ymdOf(new Date(f.createdAt))} ${hhmm(f.createdAt)}` : "",
      })),
    });
  };
  return (
    <>
      <ol className="wt-track">
        {steps.map((st) => (
          <li
            key={st.key}
            className={`wt-step${st.doneAt ? " is-done" : ""}${st.added ? " is-added" : ""}${!st.doneAt && !st.added && onAsk ? " is-askable" : ""}${!st.doneAt && watched?.has(watchKey(order.orderNumber, st.key)) ? " is-watched" : ""}`}
            title={`${st.label}${st.added ? " (예정에 없던 작업 — 중간에 추가됨)" : ""} · ${st.doneAt ? `${st.by} ${hhmm(st.doneAt)} 완료` : watched?.has(watchKey(order.orderNumber, st.key)) ? "완료 알림 신청됨 — 누르면 취소" : "아직 — 누르면 완료 알림 신청"}`}
            onClick={!st.doneAt && !st.added && onAsk ? () => onAsk(order, st) : undefined}
          >
            {st.doneAt && st.photos.length > 0 && (
              <button
                type="button"
                className="wt-step-cam"
                onClick={(e) => openPhotos(e, st)}
                title={`${st.by} 사진 ${st.photos.length}장 보기`}
                aria-label={`${st.label} 사진 ${st.photos.length}장 보기`}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
                  <circle cx="12" cy="13" r="3.5" />
                </svg>
                {st.photos.length > 1 && <span>{st.photos.length}</span>}
              </button>
            )}
            <span className="wt-dot" aria-hidden="true">
              {!st.doneAt && watched?.has(watchKey(order.orderNumber, st.key)) && <span className="wt-bell">🔔</span>}
              {st.doneAt && (
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3.5 8.5l3 3 6-7" />
                </svg>
              )}
            </span>
            <span className="wt-step-name">
              {st.label}
              {st.added && <em className="wt-added">추가</em>}
            </span>
            <span className="wt-step-time">{st.doneAt ? hhmm(st.doneAt) : st.floor ? `${st.floor}층` : ""}</span>
          </li>
        ))}
      </ol>
      <PhotoLightbox
        photos={viewer?.photos || []}
        index={viewer ? viewer.index : null}
        onClose={() => setViewer(null)}
        onIndexChange={(i) => setViewer((v) => (v ? { ...v, index: i } : v))}
        context={order ? {
          company: order.clientCompanyName,
          title: order.title,
          dueDate: order.dueDate,
          dueTime: order.dueTime,
        } : null}
      />
    </>
  );
}

// QR 기계 배치 — 자리마다 1대(2026-12-14 사용자). 목록은 data/workers.js QR_MACHINES(펌웨어와 같은 이름).
// 찍으면 기계 이름으로 완료 하나 → 기계 자리 부서 점 하나만 초록(없으면 기계 이름 점 추가).
const QR_SEATS = QR_MACHINES;

const FLOOR_GROUPS = [5, 4, 3, 1];
const floorName = (f) => (f == null ? "층 없음" : `${f}층`);

function InfoModal({ title, onClose, children }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="wt-modal-back" onMouseDown={onClose}>
      <div className="wt-modal" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.stopPropagation()}>
        <div className="wt-modal-head">
          <h3>{title}</h3>
          <button type="button" className="wt-modal-close" onClick={onClose} aria-label="닫기">✕</button>
        </div>
        <div className="wt-modal-body">{children}</div>
      </div>
    </div>
  );
}

function QrPlacement() {
  return (
    <>
      <p className="wt-modal-note">
        자리마다 1대씩 둡니다. 찍으면 사람 이름이 아니라 기계 자리 이름으로 완료가 남습니다.
        로드맵에 그 부서가 있으면 그 점 하나만 초록, 없으면 기계 자리 이름 점이 하나 추가돼 초록이 됩니다.
        휴대폰 [작업완료]는 예전처럼 개인 이름으로 남습니다.
      </p>
      <table className="wt-table">
        <thead>
          <tr><th>층</th><th>자리</th><th>기계 이름</th><th>자리 사람</th><th>찍으면 초록 되는 점</th></tr>
        </thead>
        <tbody>
          {QR_SEATS.map((q) => {
            const people = SLOT_TO_WORKERS[q.slot] || [];
            return (
              <tr key={q.slot}>
                <td className="wt-td-floor">{floorName(q.floor)}</td>
                <td className="wt-td-strong">{q.label}</td>
                <td className="wt-td-muted">{q.name}</td>
                <td>{people.length ? people.join(", ") : <span className="wt-td-none">없음</span>}</td>
                <td className="wt-td-muted">
                  {DEPARTMENTS.filter((d) => d.slots.includes(q.slot)).map((d) => d.label).join(", ")}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="wt-modal-foot">총 {QR_SEATS.length}대</p>
    </>
  );
}

function StaffRoster() {
  const people = Array.from(new Set(DEPARTMENTS.flatMap((d) => d.members))).sort((a, b) => a.localeCompare(b, "ko"));
  return (
    <>
      <h4 className="wt-modal-sub">부서별</h4>
      <table className="wt-table">
        <thead>
          <tr><th>층</th><th>부서</th><th>직원</th></tr>
        </thead>
        <tbody>
          {FLOOR_GROUPS.flatMap((f) =>
            DEPARTMENTS.filter((d) => d.floor === f).map((d, i, arr) => (
              <tr key={d.key} className={i === 0 ? "wt-tr-group" : ""}>
                {i === 0 && <td className="wt-td-floor" rowSpan={arr.length}>{floorName(f)}</td>}
                <td className="wt-td-strong">
                  {d.label}
                  {QR_SEATS.some((q) => d.slots.includes(q.slot)) && <span className="wt-qr-mini">QR</span>}
                </td>
                <td>{d.members.length ? d.members.join(", ") : <span className="wt-td-none">없음</span>}</td>
              </tr>
            )),
          )}
        </tbody>
      </table>

      <h4 className="wt-modal-sub">사람별</h4>
      <table className="wt-table">
        <thead>
          <tr><th>직원</th><th>속한 부서</th></tr>
        </thead>
        <tbody>
          {people.map((w) => (
            <tr key={w}>
              <td className="wt-td-strong">{w}</td>
              <td>{DEPARTMENTS.filter((d) => d.members.includes(w)).map((d) => d.label).join(", ")}</td>
            </tr>
          ))}
          {OFFICE_WORKERS.map((w) => (
            <tr key={w}>
              <td className="wt-td-strong">{w}</td>
              <td className="wt-td-muted">사무실</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

// 오른쪽 위 드롭다운 — QR 기계 배치 현황 / 직원 명단.
function InfoMenu() {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(null);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const pick = (v) => { setView(v); setOpen(false); };
  return (
    <div className="wt-info" ref={ref}>
      <button type="button" className="wt-info-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        배치·명단 <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="wt-info-menu" role="menu">
          <button type="button" role="menuitem" className="wt-info-item" onClick={() => pick("qr")}>
            <strong>QR 기계 배치 현황</strong>
            <small>어느 자리에 기계가 있고 누구에게 연결됐는지</small>
          </button>
          <button type="button" role="menuitem" className="wt-info-item" onClick={() => pick("staff")}>
            <strong>직원 명단</strong>
            <small>부서별·사람별 소속</small>
          </button>
        </div>
      )}
      {view === "qr" && <InfoModal title="QR 기계 배치 현황" onClose={() => setView(null)}><QrPlacement /></InfoModal>}
      {view === "staff" && <InfoModal title="직원 명단" onClose={() => setView(null)}><StaffRoster /></InfoModal>}
    </div>
  );
}

export default function WorkBuilding({ orders, onOpenOrder, focusOrderId, onFocusDone, token }) {
  // 웹 '완료되면 알려드릴까요?' (2026-12-16 사용자) — 사무실 공용 신청. 아직 안 울린 것 = 점에 🔔
  const [watched, setWatched] = useState(() => new Set());
  const [ask, setAsk] = useState(null); // { order, step, kind }
  const [askBusy, setAskBusy] = useState(false);
  const [askErr, setAskErr] = useState("");
  const loadWatches = async () => {
    if (!token) return;
    try {
      const res = await fetch(`${BASE_URL}/api/admin/completion-watches`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return;
      const list = await res.json();
      setWatched(new Set((Array.isArray(list) ? list : []).map((w) => watchKey(w.orderNumber, w.deptKey))));
    } catch { /* 표시만 못 함 */ }
  };
  // 지시서 목록 새로 받을 때마다(1분) + 알림이 울렸을 때 같이
  useEffect(() => { loadWatches(); }, [orders, token]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const on = () => loadWatches();
    window.addEventListener("hd-watch-fired", on);
    return () => window.removeEventListener("hd-watch-fired", on);
  });
  const onAsk = (order, step) => {
    setAskErr("");
    setAsk({ order, step, kind: watched.has(watchKey(order.orderNumber, step.key)) ? "unwatch" : "watch" });
  };
  const confirmAsk = async () => {
    if (!ask) return;
    const { order, step, kind } = ask;
    setAskBusy(true);
    setAskErr("");
    try {
      const res = await fetch(`${BASE_URL}/api/admin/completion-watches`, {
        method: kind === "watch" ? "POST" : "DELETE",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(kind === "watch"
          ? { orderNumber: order.orderNumber, deptKey: step.key, deptLabel: step.label, matchNames: deptMatchNames(step.key) }
          : { orderNumber: order.orderNumber, deptKey: step.key }),
      });
      if (!res.ok) {
        const b = await res.json().catch(() => ({}));
        setAskErr(b.message || "처리하지 못했어요. 다시 시도해 주세요.");
        return;
      }
      setWatched((prev) => {
        const next = new Set(prev);
        const k = watchKey(order.orderNumber, step.key);
        if (kind === "watch") next.add(k); else next.delete(k);
        return next;
      });
      setAsk(null);
    } catch {
      setAskErr("서버에 연결하지 못했어요. 다시 시도해 주세요.");
    } finally {
      setAskBusy(false);
    }
  };

  const [day, setDayRaw] = useState(() => {
    const t = new Date();
    t.setHours(0, 0, 0, 0);
    return t;
  });

  // 날짜 넘길 때 화면 튐 방지 — 지시서 많은 날 내려 보다가 적은 날로 가면 페이지가 짧아져
  // 브라우저가 스크롤을 위로 확 당김. 넘기기 직전 높이를 최소 높이로 붙잡아 두고,
  // 맨 위로 올라오면(튈 게 없을 때) 풀어 준다.
  const sectionRef = useRef(null);
  const [holdH, setHoldH] = useState(0);
  const setDay = (v) => {
    const h = sectionRef.current?.offsetHeight || 0;
    setHoldH((prev) => Math.max(prev, h));
    setDayRaw(v);
  };
  useEffect(() => {
    if (!holdH) return;
    const onScroll = () => {
      if (window.scrollY < 20) setHoldH(0);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [holdH]);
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

  // 거래처 검색 — 띄어쓰기·대소문자 무시, 이 날 지시서 안에서만 거름.
  const [query, setQuery] = useState("");
  const normQ = query.replace(/\s+/g, "").toLowerCase();
  const clientHit = (o) =>
    String(o.clientCompanyName || "").replace(/\s+/g, "").toLowerCase().includes(normQ);
  const shownRows = normQ ? rows.filter((r) => clientHit(r.order)) : rows;

  // 검색어가 들어간 거래처의 지시서가 있는 날짜들 — 눌러서 그 날로 왔다갔다.
  const hitDates = useMemo(() => {
    if (!normQ) return [];
    const counts = new Map();
    orders.forEach((o) => {
      if (o.requestType !== "ORDER" || !clientHit(o)) return;
      const d = dueYmd(o);
      if (d) counts.set(d, (counts.get(d) || 0) + 1);
    });
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([d, n]) => ({ d, n }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orders, normQ]);
  const goYmd = (d) => {
    const [y, m, dd] = d.split("-").map(Number);
    setDay(new Date(y, m - 1, dd));
  };

  // 워처 완료 알림에서 들어온 지시서 — 그 납기 날짜로 이동 → 그 줄로 스크롤 → 잠깐 반짝.
  const [flashId, setFlashId] = useState(null);
  const [focusMiss, setFocusMiss] = useState(false);
  useEffect(() => {
    if (!focusOrderId || orders.length === 0) return;
    const o = orders.find((x) => x.id === focusOrderId);
    onFocusDone?.();
    if (!o || !dueYmd(o)) {
      setFocusMiss(true);
      return;
    }
    setFocusMiss(false);
    setQuery("");
    goYmd(dueYmd(o));
    setFlashId(o.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusOrderId, orders]);
  useEffect(() => {
    if (!flashId) return;
    const t1 = setTimeout(() => {
      document.querySelector(`[data-order-id="${flashId}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 60);
    const t2 = setTimeout(() => setFlashId(null), 3200);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [flashId]);

  return (
    <section className="wt" ref={sectionRef} style={holdH ? { minHeight: holdH } : undefined} aria-label="날짜별 작업 현황">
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
        <div className="wt-search">
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="9" cy="9" r="5.5" /><path d="M13.2 13.2L17 17" /></svg>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape") setQuery(""); }}
            placeholder="거래처 검색"
            aria-label="거래처 검색"
          />
          {query && (
            <button type="button" className="wt-search-clear" onClick={() => setQuery("")} aria-label="검색 지우기">×</button>
          )}
        </div>
        <div className="wt-head-right">
          <div className="wt-summary">
            나갈 지시서 <b>{rows.length}</b>건 · 모든 부서 끝남 <b className="wt-summary-done">{doneCount}</b>건
          </div>
          <InfoMenu />
        </div>
      </header>

      {normQ && (
        <div className="wt-hitdates">
          {hitDates.length === 0 ? (
            <span className="wt-hitdates-none">'{query.trim()}' 들어간 거래처 지시서가 없어요</span>
          ) : (
            <>
              <span className="wt-hitdates-label">'{query.trim()}' 있는 날짜</span>
              {hitDates.map(({ d, n }) => {
                const [y, m, dd] = d.split("-").map(Number);
                const dt = new Date(y, m - 1, dd);
                const diff = dayDiff(d);
                return (
                  <button
                    type="button"
                    key={d}
                    className={`wt-hitdate${d === ymd ? " is-active" : ""}${diff === 0 ? " is-today" : ""}`}
                    onClick={() => goYmd(d)}
                    title={`${y}-${m}-${dd} · ${n}건`}
                  >
                    {y !== new Date().getFullYear() ? `${String(y).slice(2)}.` : ""}
                    {m}/{dd} ({WEEK[dt.getDay()]})
                    {n > 1 && <b>{n}</b>}
                  </button>
                );
              })}
            </>
          )}
        </div>
      )}

      {focusMiss && (
        <div className="wt-focus-miss">
          그 지시서는 작업현황에 없어요(이미 작업완료로 옮겼거나 납기가 없어요).
          <button type="button" onClick={() => setFocusMiss(false)} aria-label="닫기">×</button>
        </div>
      )}

      {rows.length === 0 ? (
        <div className="wt-empty">이 날 나갈 지시서가 없어요</div>
      ) : shownRows.length === 0 ? (
        <div className="wt-empty">이 날 '{query.trim()}' 거래처 지시서가 없어요</div>
      ) : (
        <div className="wt-rows">
          {shownRows.map(({ order, steps, allDone }) => (
            <div className={`wt-row${allDone ? " is-all-done" : ""}${flashId === order.id ? " is-flash" : ""}`} key={order.id} data-order-id={order.id}>
              <OrderCard order={order} onOpen={onOpenOrder} />
              <DeptTrack steps={steps} order={order} watched={watched} onAsk={token ? onAsk : null} />
            </div>
          ))}
        </div>
      )}
      {ask && (
        <InfoModal title={ask.kind === "watch" ? "완료 알림" : "완료 알림 취소"} onClose={() => !askBusy && setAsk(null)}>
          <div className="wt-ask">
            <div className="wt-ask-icon" aria-hidden="true">{ask.kind === "watch" ? "🔔" : "🔕"}</div>
            <p className="wt-ask-q">
              {ask.kind === "watch" ? `'${ask.step.label}' 완료되면 알려드릴까요?` : `'${ask.step.label}' 알림을 취소할까요?`}
            </p>
            <p className="wt-ask-sub">
              {ask.order.clientCompanyName || ask.order.orderNumber}{ask.order.title ? ` · ${ask.order.title}` : ""}
            </p>
            <p className="wt-ask-note">
              {ask.kind === "watch"
                ? "그 부서 QR 기계로 찍거나 그 부서 사람이 휴대폰으로 완료하면, 홈페이지와 사무실 워처에 팝업이 떠요."
                : "취소하면 완료돼도 팝업이 뜨지 않아요."}
            </p>
            {askErr && <p className="wt-ask-err">{askErr}</p>}
            <div className="wt-ask-btns">
              <button type="button" className="wt-ask-no" onClick={() => setAsk(null)} disabled={askBusy}>아니요</button>
              <button type="button" className={`wt-ask-yes${ask.kind === "unwatch" ? " is-undo" : ""}`} onClick={confirmAsk} disabled={askBusy}>
                {askBusy ? "처리 중…" : ask.kind === "watch" ? "네, 알려주세요" : "네, 취소할게요"}
              </button>
            </div>
          </div>
        </InfoModal>
      )}
    </section>
  );
}
