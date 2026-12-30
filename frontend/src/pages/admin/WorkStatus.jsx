import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import WorksheetThumbnail from "../../components/common/WorksheetThumbnail.jsx";
import PdfViewer from "../../components/common/PdfViewer.jsx";
import PhotoLightbox from "../../components/common/PhotoLightbox.jsx";
import { getWorkersForSlots, completionLabel, qrMachineOf } from "../../data/workers.js";
import "./OrderAdmin.css";
import "./WorkStatus.css";
import WorkBuilding from "./WorkBuilding.jsx";
import "./WorkBuilding.css";
import { WorkRowsSkeleton } from "../../components/common/Skeleton.jsx";

const BASE_URL = import.meta.env.VITE_API_URL || "http://localhost:8080";
const WEEKDAY_KO = ["일", "월", "화", "수", "목", "금", "토"];

function formatDueShort(dateStr) {
  if (!dateStr) return "-";
  const ymd = String(dateStr).split("T")[0];
  const [y, m, d] = ymd.split("-").map(Number);
  if (!y || !m || !d) return ymd;
  const dt = new Date(y, m - 1, d);
  if (Number.isNaN(dt.getTime())) return ymd;
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(m)}-${pad(d)} (${WEEKDAY_KO[dt.getDay()]})`;
}

// 완료 시각 — 오늘은 'HH:MM', 어제는 '어제 HH:MM', 그 외엔 'M/D HH:MM'.
function formatCompletedAt(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const target = new Date(d);
  target.setHours(0, 0, 0, 0);
  const diffDays = Math.round((today.getTime() - target.getTime()) / 86400000);
  if (diffDays === 0) return hm;
  if (diffDays === 1) return `어제 ${hm}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

function formatDateTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const DELIVERY_LABELS = {
  CARGO: "화물/택배 발송",
  QUICK: "퀵 발송",
  DIRECT: "우리가 납",
  PICKUP: "찾으러오심",
  LOCAL_CARGO: "지방화물차 배송",
};

// 작업현황 전용 상세 모달 — 발주관리로 이동하지 않고 이 탭에서 바로 띄운다(완조립 사진/지시서 확인용).
// 읽기 전용: 지시서 PDF + 완료 사진 캐러셀 + 주문 정보 + 배부 인원. 상태 변경은 발주관리에서.
function WorkStatusDetailModal({ card, hasPrev, hasNext, onPrev, onNext, onClose }) {
  const order = card?.order || null;
  const [carouselIndex, setCarouselIndex] = useState(0);
  const [lightboxIndex, setLightboxIndex] = useState(null);

  const evidenceFiles = useMemo(() => {
    const list = Array.isArray(order?.files) ? order.files : [];
    return list
      .filter((f) => f.isEvidence)
      .sort((a, b) => {
        const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        return tb - ta;
      });
  }, [order]);

  const workFiles = useMemo(() => {
    const list = Array.isArray(order?.files) ? order.files : [];
    return list.filter((f) => !f.isEvidence);
  }, [order]);

  const carouselSlides = useMemo(() => {
    const slides = [];
    if (order?.worksheetPdfUrl) slides.push({ type: "pdf", url: order.worksheetPdfUrl });
    evidenceFiles.forEach((file, idx) => slides.push({ type: "photo", file, photoIndex: idx }));
    return slides;
  }, [order, evidenceFiles]);

  const evidencePhotos = useMemo(
    () =>
      evidenceFiles.map((file) => ({
        src: file.fileUrl,
        alt: file.originalName,
        dept: file.uploadedDepartment || "부서 미상",
        time: formatDateTime(file.createdAt),
      })),
    [evidenceFiles],
  );

  // 카드가 바뀌면 캐러셀/라이트박스 초기화.
  useEffect(() => {
    setCarouselIndex(0);
    setLightboxIndex(null);
  }, [order?.id]);

  // 모달 열린 동안 body 스크롤 잠금 + ESC/←/→ 키 처리.
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e) => {
      if (lightboxIndex != null) return; // 라이트박스가 키를 우선 처리.
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft" && hasPrev) onPrev();
      else if (e.key === "ArrowRight" && hasNext) onNext();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", onKey);
    };
  }, [lightboxIndex, hasPrev, hasNext, onPrev, onNext, onClose]);

  if (!order) return null;

  const slide = carouselSlides[carouselIndex] || carouselSlides[0];
  // 완료 기록 → 이름별 완료 시각. QR 기계 완료는 기계 칩 하나로만 보인다(사람에게 번지지 않음).
  const completedMap = new Map((card.completed || []).map((wc) => [wc.worker, wc.completedAt]));

  return (
    <>
      <div
        className="order-preview-modal"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="order-preview-content">
          <button type="button" className="order-modal-close" onClick={onClose}>
            ×
          </button>

          <div className="order-preview-left">
            <div className="order-file-stage">
              {carouselSlides.length === 0 ? (
                <div className="order-preview-file-fallback">
                  <p className="fallback-title">표시할 자료 없음</p>
                  <p className="fallback-desc">지시서 PDF나 작업 사진이 아직 없습니다.</p>
                </div>
              ) : slide.type === "pdf" ? (
                <div key={slide.url} className="order-preview-pdf">
                  <PdfViewer url={slide.url} />
                </div>
              ) : (
                <button
                  type="button"
                  className="order-carousel-photo"
                  onClick={() => setLightboxIndex(slide.photoIndex)}
                  title="크게 보기"
                >
                  <img src={slide.file.fileUrl} alt={slide.file.originalName} />
                  <div className="order-carousel-photo-meta">
                    <span>{slide.file.uploadedDepartment || "부서 미상"}</span>
                    <span>{formatDateTime(slide.file.createdAt)}</span>
                  </div>
                </button>
              )}

              {carouselSlides.length > 1 && (
                <>
                  <button
                    type="button"
                    className="order-carousel-nav prev"
                    onClick={() =>
                      setCarouselIndex((i) => (i - 1 + carouselSlides.length) % carouselSlides.length)
                    }
                    aria-label="이전"
                  >
                    ‹
                  </button>
                  <button
                    type="button"
                    className="order-carousel-nav next"
                    onClick={() => setCarouselIndex((i) => (i + 1) % carouselSlides.length)}
                    aria-label="다음"
                  >
                    ›
                  </button>
                  <div className="order-carousel-dots">
                    {carouselSlides.map((s, idx) => (
                      <button
                        type="button"
                        key={`${s.type}-${idx}`}
                        className={`order-carousel-dot ${idx === carouselIndex ? "active" : ""}`}
                        onClick={() => setCarouselIndex(idx)}
                        aria-label={s.type === "pdf" ? "지시서" : `사진 ${idx}`}
                      />
                    ))}
                  </div>
                  <div className="order-carousel-counter">
                    {carouselIndex + 1} / {carouselSlides.length}
                    {carouselSlides[carouselIndex]?.type === "pdf" ? " · 지시서" : " · 작업 사진"}
                  </div>
                </>
              )}
            </div>

            {workFiles.length > 0 && (
              <div className="order-file-strip">
                {workFiles.map((file, index) => (
                  <a
                    key={file.id || `${file.originalName}-${index}`}
                    className="order-file-chip"
                    href={file.fileUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {file.originalName}
                  </a>
                ))}
              </div>
            )}
          </div>

          <aside className="order-preview-info">
            <p className="modal-order-no">{order.orderNumber}</p>
            <h3 className="modal-order-title">{order.title || order.orderNumber}</h3>

            {(hasPrev || hasNext) && (
              <div className="modal-order-nav-row">
                <button
                  type="button"
                  className="modal-order-nav-btn"
                  onClick={onPrev}
                  disabled={!hasPrev}
                  title="이전 작업 (←)"
                >
                  <span className="modal-order-nav-arrow">‹</span>
                  <span>이전 작업</span>
                </button>
                <button
                  type="button"
                  className="modal-order-nav-btn"
                  onClick={onNext}
                  disabled={!hasNext}
                  title="다음 작업 (→)"
                >
                  <span>다음 작업</span>
                  <span className="modal-order-nav-arrow">›</span>
                </button>
              </div>
            )}

            <div className="modal-detail-grid">
              <div className="detail-section">
                <span className="detail-label">거래처</span>
                <span className="detail-value">{order.clientCompanyName || "-"}</span>
              </div>
              <div className="detail-section">
                <span className="detail-label">추가 물품</span>
                <span className="detail-value">{order.additionalItems || "-"}</span>
              </div>
              <div className="detail-section">
                <span className="detail-label">납기</span>
                <span className="detail-value">
                  {formatDueShort(order.dueDate)}
                  {order.dueTime ? ` (${order.dueTime})` : ""}
                </span>
              </div>
              <div className="detail-section">
                <span className="detail-label">배송 방법</span>
                <span className="detail-value">{DELIVERY_LABELS[order.deliveryMethod] || "-"}</span>
              </div>
              <div className="detail-section full">
                <span className="detail-label">배송 주소</span>
                <span className="detail-value">{order.deliveryAddress || "-"}</span>
              </div>
              <div className="detail-section full">
                <span className="detail-label">요청사항</span>
                <span className="detail-value">{order.note || "-"}</span>
              </div>
              {(order.worksheetChangeNote || "").trim() && (
                <div className="detail-section full">
                  <span className="detail-label">지시서 변경 메모</span>
                  <span className="detail-value">{order.worksheetChangeNote.trim()}</span>
                </div>
              )}
            </div>

            {card.roster?.length > 0 && (
              <div className="modal-detail-grid">
                <div className="detail-section full">
                  <span className="detail-label">
                    배부 인원 · 완료 {card.roster.filter((n) => completedMap.has(n)).length}/{card.roster.length}
                  </span>
                  <div className="ws-roster-list" style={{ marginTop: 6 }}>
                    {card.roster.map((name) => {
                      const at = completedMap.get(name);
                      const done = !!at;
                      return (
                        <span
                          key={name}
                          className={`ws-roster-chip ws-roster-chip--${done ? "done" : "pending"}`}
                          title={done ? `${completionLabel(name)} · ${formatCompletedAt(at)}` : `${completionLabel(name)} · 대기`}
                        >
                          {done ? (
                            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <path d="M3.5 8.5l3 3 6-7" />
                            </svg>
                          ) : (
                            <span className="ws-roster-pin" aria-hidden="true" />
                          )}
                          {qrMachineOf(name) ? (qrMachineOf(name).tablet ? name : `QR ${completionLabel(name)}`) : name}
                        </span>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </aside>
        </div>
      </div>

      <PhotoLightbox
        photos={evidencePhotos}
        index={lightboxIndex}
        onClose={() => setLightboxIndex(null)}
        onIndexChange={setLightboxIndex}
        context={{
          company: order.clientCompanyName,
          title: order.title,
          dueDate: order.dueDate,
          dueTime: order.dueTime,
        }}
      />
    </>
  );
}

export default function WorkStatus() {
  const { token } = useAuth();
  // 층별 부서 표에 쓰는 원본 주문 목록 + 표에서 누른 지시서 상세.
  const [activeOrders, setActiveOrders] = useState([]);
  // 최근 30일 '작업완료'로 넘어간 지시서(2026-12-24) — 지난 날짜도 보이게.
  // 양이 많아서 1분 폴링엔 안 넣고, 처음 열 때 + 작업중 목록에서 빠진 건이 생겼을 때만 받는다(서버 비용).
  const [doneOrders, setDoneOrders] = useState([]);
  const [doneLoaded, setDoneLoaded] = useState(false);
  const donePending = useRef(null);
  const activeIds = useRef(null);
  const orders = useMemo(() => {
    const ids = new Set(activeOrders.map((o) => o.id));
    return [...activeOrders, ...doneOrders.filter((o) => !ids.has(o.id))];
  }, [activeOrders, doneOrders]);
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  // 워처 '작업 완료' 팝업·목록을 누르면 ?order=<id> 로 들어옴 → 그 지시서 날짜로 가서 반짝.
  const [searchParams, setSearchParams] = useSearchParams();
  const focusOrderId = Number(searchParams.get("order")) || null;
  // 워처에서 다른 완료 건을 누르면(이 탭이 그대로 이동) 열려 있던 상세는 닫고, 방금 완료된 게 점에 보이게 다시 불러옴.
  // 두 목록을 다 새로 받은 뒤에야 '없어요'라고 알린다(checkedFocus).
  const [checkedFocus, setCheckedFocus] = useState(null);
  useEffect(() => {
    if (!focusOrderId || !token) return;
    setDetail(null);
    Promise.all([loadOrders(), loadDone()]).then(() => setCheckedFocus(focusOrderId));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusOrderId]);

  const clearFocus = () => {
    setCheckedFocus(null);
    const next = new URLSearchParams(searchParams);
    next.delete("order");
    setSearchParams(next, { replace: true });
  };

  const loadDone = () => {
    if (donePending.current) return donePending.current;
    donePending.current = (async () => {
      try {
        const res = await fetch(`${BASE_URL}/api/admin/orders/trash?page=0`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) return;
        const data = await res.json();
        setDoneOrders(Array.isArray(data?.items) ? data.items : []);
      } catch {
        // 지난 건을 못 받아도 오늘 이후 화면은 그대로 쓴다.
      } finally {
        donePending.current = null;
        setDoneLoaded(true);
      }
    })();
    return donePending.current;
  };

  const loadOrders = async () => {
    setError("");
    try {
      const res = await fetch(`${BASE_URL}/api/admin/orders`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error("작업 목록을 불러오지 못했습니다.");
      const data = await res.json();
      const list = Array.isArray(data) ? data : [];
      setActiveOrders(list);
      // 방금 작업완료로 넘어간 건이 있으면(매일 10시 자동 완료 등) 지난 건도 다시 받아 화면에서 안 사라지게.
      const ids = new Set(list.map((o) => o.id));
      const gone = activeIds.current && [...activeIds.current].some((id) => !ids.has(id));
      activeIds.current = ids;
      if (gone) loadDone();
    } catch (err) {
      setError(err.message || "오류가 발생했습니다.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!token) return;
    loadOrders();
    loadDone();
    // 1분마다 폴링 — 모바일 [작업완료]·QR 찍기가 자동 반영.
    const t = setInterval(loadOrders, 60000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // 맨 위로 버튼 — 400px 넘게 스크롤되면 페이드인.
  const [showScrollTop, setShowScrollTop] = useState(false);
  useEffect(() => {
    const onScroll = () => setShowScrollTop(window.scrollY > 400);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const openDetail = (o) => {
    const wcs = Array.isArray(o.workerCompletions) ? o.workerCompletions : [];
    const completed = wcs
      .filter((c) => c?.worker && c?.completedAt)
      .sort((a, b) => new Date(a.completedAt).getTime() - new Date(b.completedAt).getTime());
    const slotWorkers = getWorkersForSlots(o.departmentSlots);
    // 배부 인원에 없는 완료자 + QR 기계(기계는 기계 칩 하나로 따로 보임).
    const extras = completed.filter((c) => !slotWorkers.includes(c.worker)).map((c) => c.worker);
    setDetail({ order: o, completed, roster: [...slotWorkers, ...extras] });
  };

  return (
    <div className="work-status-page">
      {loading ? (
        <WorkRowsSkeleton head />
      ) : error && orders.length === 0 ? (
        <div className="ws-empty error">{error}</div>
      ) : (
        <WorkBuilding orders={orders} onOpenOrder={openDetail} focusOrderId={focusOrderId} focusChecked={checkedFocus === focusOrderId} doneLoaded={doneLoaded} onFocusDone={clearFocus} token={token} />
      )}

      <button
        type="button"
        className={`ws-scroll-top ${showScrollTop ? "is-visible" : ""}`}
        onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
        title="맨 위로"
        aria-label="맨 위로"
        aria-hidden={!showScrollTop}
        tabIndex={showScrollTop ? 0 : -1}
      >
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M10 15V5M5 10l5-5 5 5" />
        </svg>
      </button>

      {detail && (
        <WorkStatusDetailModal
          card={detail}
          hasPrev={false}
          hasNext={false}
          onPrev={() => {}}
          onNext={() => {}}
          onClose={() => setDetail(null)}
        />
      )}
    </div>
  );
}
