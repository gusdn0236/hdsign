import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { isDemoToken } from "../../utils/demoGuard";
import { useAuth } from "../../context/AuthContext";

/**
 * 워처 '작업 완료' 클릭 → 이미 열린 이 홈페이지 탭이 그 지시서 작업현황으로 이동(사용자 2026-12-15).
 * 브라우저는 밖에서 탭 주소를 못 바꾸게 막혀 있어서: 워처가 이 탭을 맨 앞으로 가져오고, 보이는 탭이
 * 127.0.0.1:5577/work-status/poll 로 "보여줄 지시서"를 받아 가 스스로 이동한다.
 * 작성 중이던 명세서는 화면을 떠날 때 자동 임시저장(AutoQuote). 워처 없는 PC 면 드물게만 물음. 서버 비용 0(내 PC 안).
 */
const FAST_MS = 1000;
const SLOW_MS = 20000;

export default function WatcherOpenRequest() {
  const navigate = useNavigate();
  const { token } = useAuth();
  useEffect(() => {
    if (!token || isDemoToken(token)) return undefined;
    let alive = true;
    let timer = null;
    let busy = false;
    const poll = async () => {
      if (!alive || busy) return;
      if (document.hidden) { schedule(FAST_MS); return; } // 숨은 탭은 안 받아 감 — 워처가 앞으로 가져온 탭만
      busy = true;
      let next = FAST_MS;
      try {
        const r = await fetch("http://127.0.0.1:5577/work-status/poll", { cache: "no-store" });
        const j = r.ok ? await r.json() : null;
        if (!j) next = SLOW_MS;
        else if (alive && j.orderId) navigate(`/admin/work-status?order=${encodeURIComponent(j.orderId)}`);
      } catch {
        next = SLOW_MS; // 워처 꺼짐·없는 PC
      } finally {
        busy = false;
      }
      schedule(next);
    };
    const schedule = (ms) => {
      clearTimeout(timer);
      if (alive) timer = setTimeout(poll, ms);
    };
    // 탭이 다시 보이면(워처가 앞으로 가져옴) 바로 한 번
    const onShow = () => { if (!document.hidden) { clearTimeout(timer); poll(); } };
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("focus", onShow);
    poll();
    return () => {
      alive = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("focus", onShow);
    };
  }, [token, navigate]);
  return null;
}
