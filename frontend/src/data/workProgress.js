// 작업현황 진행도(부서 점) 계산 — 관리자 작업현황(WorkBuilding)과 모바일 [진행상황 보기]가 같이 쓴다.
// 부서 순서는 층 순서(5→4→3→1층), 맨 오른쪽은 배송팀.
import { SLOT_TO_WORKERS, QR_MACHINES, DEPT_TABLETS, qrMachineOf, completionMembers, completionLabel, TEST_SLOT, TEST_QR, isTestClient } from "./workers.js";

// slots = 워처 분배함 슬롯 라벨(data/workers.js SLOT_TO_WORKERS 키). 여러 개면 합친 부서(배송팀).
export const DEPARTMENTS = [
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
  { key: "test", label: TEST_SLOT, floor: null, slots: [TEST_SLOT] }, // 호출·알림 시험용 — 테스트 거래처 지시서에만
  { key: "delivery", label: "배송팀", floor: 1, slots: ["배송1팀", "배송2팀", "이휘원실장"] },
].map((d) => ({
  ...d,
  members: Array.from(new Set(d.slots.flatMap((s) => SLOT_TO_WORKERS[s] || []))),
}));

// 이 지시서의 점들 — 배부 때 고른 부서(층 순서, 맨 끝 배송팀) + 중간에 추가된 점.
// 규칙(2026-12-16 사용자 최종 — 12-14 규칙 대체):
//  · QR 기계 완료("QR 시트커팅실") → 기계 이름 = 부서명. 로드맵의 그 부서 점이 초록.
//    로드맵에 없으면 그 부서 이름 점을 하나 추가(층 순서 자리에).
//  · 휴대폰 완료(개인 이름) → 그 사람이 속한 부서 중 로드맵에 있는 것만 전부 초록(여러 개 OK, 추가는 안 함).
//    (정숙자=시트커팅실+LED조립, 로드맵에 LED조립만 있으면 LED조립만 초록)
//    속한 부서가 로드맵에 하나도 없으면 '그 사람 이름' 점을 하나 추가 — 그 사람 부서의 층 순서 자리,
//    부서도 모르면 배송팀 앞.
const DEPT_INDEX = new Map(DEPARTMENTS.map((d, i) => [d.key, i]));
const DELIVERY_INDEX = DEPT_INDEX.get("delivery");

export function stepsOf(order) {
  const saved = Array.isArray(order.departmentSlots) ? order.departmentSlots : [];
  const slots = isTestClient(order.companyName || order.clientCompanyName) ? [...saved, TEST_SLOT] : saved;
  const wcs = (Array.isArray(order.workerCompletions) ? order.workerCompletions : [])
    .filter((c) => c?.worker && c?.completedAt)
    .sort((a, b) => new Date(a.completedAt).getTime() - new Date(b.completedAt).getTime());
  // 완료한 사람이 올린 작업 사진(휴대폰 업로드 — uploadedDepartment 에 직원 이름이 들어감).
  const evidence = (Array.isArray(order.files) ? order.files : [])
    .filter((f) => f?.isEvidence && f.fileUrl)
    .sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime());
  const photosBy = (names) => evidence.filter((f) => names.includes((f.uploadedDepartment || "").trim()));
  const assigned = DEPARTMENTS.filter((d) => d.slots.some((s) => slots.includes(s)));
  const machineDept = (m) => DEPARTMENTS.find((d) => d.slots.includes(m.slot)) || null;

  // pos = 정렬 자리(DEPARTMENTS 순서). 추가 점은 x.5 로 그 부서 바로 뒤에 붙는다.
  const steps = assigned.map((d) => {
    const hits = wcs.filter((c) => {
      const m = qrMachineOf(c.worker);
      return m ? machineDept(m)?.key === d.key : d.members.includes(c.worker);
    });
    const hit = hits[0];
    return {
      key: d.key, label: d.label, floor: d.floor, isDelivery: d.key === "delivery",
      pos: DEPT_INDEX.get(d.key), seq: 0,
      doneAt: hit?.completedAt || null, by: hit ? completionLabel(hit.worker) : "", added: false,
      photos: hit ? photosBy([...hits.map((c) => c.worker), ...(hits.some((c) => qrMachineOf(c.worker)) ? d.members : [])]) : [],
    };
  });

  const extras = [];
  wcs.forEach((c, i) => {
    const key = `p-${c.worker}`;
    if (extras.some((e) => e.key === key)) return;
    const m = qrMachineOf(c.worker);
    let pos;
    let floor = null;
    if (m) {
      const d = machineDept(m);
      if (d && assigned.some((a) => a.key === d.key)) return; // 로드맵 부서 점이 초록 — 추가 안 함
      pos = d ? DEPT_INDEX.get(d.key) : DELIVERY_INDEX - 0.5;
      floor = d?.floor ?? m.floor ?? null;
    } else {
      const mine = DEPARTMENTS.filter((d) => d.members.includes(c.worker));
      const inMap = mine.filter((d) => assigned.some((a) => a.key === d.key));
      if (inMap.length) return; // 로드맵의 자기 부서 점들이 초록 — 추가 안 함
      pos = mine.length ? DEPT_INDEX.get(mine[0].key) : DELIVERY_INDEX - 0.5;
      floor = mine[0]?.floor ?? null;
    }
    const name = completionLabel(c.worker);
    extras.push({
      key, label: name, floor, isDelivery: false, pos, seq: 1 + i,
      doneAt: c.completedAt, by: name, added: true,
      photos: photosBy([c.worker, ...completionMembers(c.worker)]),
    });
  });

  // 같은 자리면 부서 점 먼저, 그 뒤에 추가 점(완료 순서대로).
  return [...steps, ...extras].sort((a, b) => a.pos - b.pos || a.seq - b.seq);
}

// 이 부서 점을 초록으로 만드는 완료 이름들 = 부서 사람들(휴대폰) + 이 부서 QR 기계 이름.
// 모바일 '완료되면 알려드릴까요?' 신청 때 서버로 보낸다(서버는 이 이름으로 완료 신고가 오면 푸시).
export function deptMatchNames(deptKey) {
  const d = DEPARTMENTS.find((x) => x.key === deptKey);
  if (!d) return [];
  const machines = [...QR_MACHINES, ...DEPT_TABLETS].filter((m) => d.slots.includes(m.slot)).map((m) => m.name);
  if (d.slots.includes(TEST_SLOT)) machines.push(TEST_QR);
  return Array.from(new Set([...d.members, ...machines]));
}

// 같은 날 나가는 것끼리 순서 — 퀵 · 화물/택배 · 납품/찾으러옴 · 지방화물 · 추후결정
export const DELIVERY = {
  QUICK: { rank: 1, label: "퀵" },
  CARGO: { rank: 2, label: "화물/택배" },
  DIRECT: { rank: 3, label: "우리가 납" },
  PICKUP: { rank: 3, label: "찾으러오심" },
  LOCAL_CARGO: { rank: 4, label: "지방화물" },
};
export const deliveryOf = (o) => DELIVERY[o.deliveryMethod] || { rank: 5, label: "추후결정" };

export const dueYmd = (o) => (o.dueDate ? String(o.dueDate).split("T")[0] : "");
