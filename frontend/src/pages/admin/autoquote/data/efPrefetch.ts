/**
 * 이지폼 저장 반영 — 지시서 후보 미리 받기(사용자 2026-12-14).
 * 워처가 [저장]을 알아챈 순간(질문창 [예]/[아니오] 누르기 전) poll 의 pre 로 발행일을 알려 주면
 * 여기서 후보 지시서 목록과 썸네일을 미리 받아 둔다 → 답하자마자 카드가 바로 뜬다.
 */
import { getEasyformCandidates, type EasyformCandidateOrder } from '../annot/api';
import { clientSim } from './efMatch';

const TTL = 3 * 60 * 1000;
const cache = new Map<string, { at: number; p: Promise<EasyformCandidateOrder[]> }>();

/** 같은 발행일·기간이면 한 번만 받고 3분간 다시 씀(실패하면 버려서 다음에 다시 받음). */
export function candidatesFor(token: string | null | undefined, date: string, days = 7): Promise<EasyformCandidateOrder[]> {
  const key = `${date}|${days}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.p;
  const p = getEasyformCandidates(token, date, days);
  cache.set(key, { at: Date.now(), p });
  p.catch(() => cache.delete(key));
  return p;
}

const warmed = new Set<string>();
/** 카드에 먼저 보일 지시서 썸네일을 브라우저 캐시에 미리(거래처 닮은 것 먼저, 최대 24장). */
export function warmThumbs(list: EasyformCandidateOrder[], client?: string) {
  const ranked = client
    ? [...list].sort((a, b) => clientSim(b.clientCompanyName, client) - clientSim(a.clientCompanyName, client))
    : list;
  ranked.slice(0, 24).forEach((o) => {
    const u = o.worksheetThumbnailUrl;
    if (!u || warmed.has(u)) return;
    warmed.add(u);
    const img = new Image();
    img.decoding = 'async';
    img.src = u;
  });
}
