// 워처 분배함 슬롯 라벨 ↔ 직원 매핑.
// 워처(hdsign-watcher 의 SLOT_BOXES) 의 slot_label 과 정확히 일치해야 한다 — 워처는 수정하지 않고
// 모바일 필터/작업현황 탭에서만 직원 단위로 매칭하기 위한 매핑 데이터.
//
// 같은 직원이 여러 슬롯에 매핑될 수 있다(예: 신문식 → 4번 + 15번 슬롯).
// 한 슬롯에 여러 직원이 함께 배정될 수도 있다(예: 1번 김진섭+김명수 — 한 장의 지시서를 같이 봄).
// 두 케이스 모두 worksheet 의 departmentSlots 와 본인 슬롯 한 개라도 겹치면 본인 리스트에 노출,
// 한 명이 [작업완료] 누르면 같은 슬롯의 다른 직원에게서도 사라진다(claim 모델).
//
// 13 번(홍철웅팀장) 은 현재 사용하지 않는 슬롯 — 빈 배열로 두면 어느 모바일에도 안 잡힘.
export const SLOT_TO_WORKERS = {
  '캡/일체형작업실': ['김명수', '김진섭'],   // 1번 — 타카/캡채널 공유
  '시트/도안실':     ['김기수', '김현우', '정숙자'], // 2번 — 시트커팅실
  '에폭시실':        ['김순희', '이경숙'],   // 3번
  '아크릴/실리콘네온': ['신문식'],          // 4번 — 아크릴네온
  '후레임실':        ['박철진', '김철호'],   // 5번
  '도장실':          ['왕종길'],            // 6번
  '레이져용접':      ['김민우', '김길수'],   // 7번
  '최창영부장':      ['김민우'],            // 8번 — 워처 슬롯 라벨은 옛 이름 그대로 두고 매핑만 변경
  '조립부':          ['김현우'],            // 9번
  '아크릴부(레이져)': ['이재호'],           // 10번
  '배송1팀':         ['이휘원'],            // 11번
  '배송2팀':         ['이휘원'],            // 12번 — 이휘원실장
  '홍철웅팀장':      [],                   // 13번 — 비활성
  'LED조립':         ['정숙자'],            // 14번
  '고무스카시(CNC)': ['신문식', '김민우'],   // 15번
  '이휘원실장':      ['이휘원'],            // 16번
};

// 직원 → 본인이 매핑된 슬롯 라벨 목록. 슬롯 한 개라도 worksheet.departmentSlots 에 있으면 본인 거.
export const WORKER_TO_SLOTS = (() => {
  const m = {};
  for (const [slot, workers] of Object.entries(SLOT_TO_WORKERS)) {
    for (const w of workers) {
      if (!m[w]) m[w] = [];
      if (!m[w].includes(slot)) m[w].push(slot);
    }
  }
  return m;
})();

// 사무실 직원 — 어떤 부서 슬롯에도 매핑돼 있지 않지만 담당자 드롭다운엔 노출되고,
// '내 지시서만 보기'를 켜도 모든 지시서가 보인다(matchesWorker 가 이들에겐 항상 true).
export const OFFICE_WORKERS = ['박혜영', '김종임', '임서현'];

export function isOfficeWorker(worker) {
  return OFFICE_WORKERS.includes(worker);
}

// 모바일 [내 정보 설정] 드롭다운에 노출되는 직원 이름들 — 가나다순.
// 비활성 슬롯에만 매핑된 직원은 어차피 위 reduce 결과에 안 잡혀 자연 제외. 사무실 직원은 따로 합친다.
export const ALL_WORKERS = Array.from(new Set([...Object.keys(WORKER_TO_SLOTS), ...OFFICE_WORKERS]))
  .sort((a, b) => a.localeCompare(b, 'ko'));

// 한 worksheet 의 departmentSlots(라벨 배열) 가 어느 직원들을 포함하는지 — 작업현황 탭에서
// "이 지시서가 누구에게 배정됐었나" 표시할 때 사용.
export function getWorkersForSlots(slots) {
  if (!Array.isArray(slots) || slots.length === 0) return [];
  const set = new Set();
  for (const s of slots) {
    const list = SLOT_TO_WORKERS[s] || [];
    for (const w of list) set.add(w);
  }
  return Array.from(set);
}

// 모바일 "내 지시서만 보기" 매칭 — 본인 슬롯과 worksheet 슬롯이 한 개라도 겹치면 true.
export function matchesWorker(worksheetSlots, worker) {
  if (!worker) return false;
  // 책상 태블릿(부서로 설정) — 그 부서 슬롯이 꽂힌 지시서
  const seat = qrMachineOf(worker);
  if (seat) return Array.isArray(worksheetSlots) && worksheetSlots.includes(seat.slot);
  if (isOfficeWorker(worker)) return true;   // 사무실 직원은 전 부서 지시서를 다 본다
  const mySlots = WORKER_TO_SLOTS[worker] || [];
  if (mySlots.length === 0) return false;
  if (!Array.isArray(worksheetSlots) || worksheetSlots.length === 0) return false;
  return worksheetSlots.some((s) => mySlots.includes(s));
}

// 직원 이름 → 안정적인 컬러(HSL hue). 같은 이름은 항상 같은 색.
// 작업현황 카드의 직원 배지 + 모바일 라벨에 사용해 한눈에 누구인지 식별.
export function getWorkerHue(worker) {
  if (!worker) return 220;
  let h = 0;
  for (let i = 0; i < worker.length; i += 1) {
    h = (h * 31 + worker.charCodeAt(i)) & 0xffff;
  }
  return h % 360;
}

// ── QR 기계 (2026-12-16 사용자) ───────────────────────────────────────────
// 기계로 찍으면 사람 이름이 아니라 기계 이름("QR 시트커팅실")으로 완료가 하나 남는다.
// 작업현황 점: 그 기계 자리 부서(slot) 점 하나만 초록, 로드맵에 없으면 기계 자리 이름 점 추가(2026-12-16 사용자).
// ⚠️ name 은 M5Stack 펌웨어(hdsign_qr_scanner.ino 의 SEATS)가 보내는 글자와 정확히 같아야 한다.
//    테스트용 기계 'QR스캐너'는 여기 없음 → 사람 아닌 이름처럼 '추가' 점으로만 보임.
export const QR_MACHINES = [
  { name: 'QR 아크릴부(레이져)', floor: 5, label: '아크릴부(레이져)', slot: '아크릴부(레이져)' },
  { name: 'QR 캡/일체형',       floor: 4, label: '캡/일체형',       slot: '캡/일체형작업실' },
  { name: 'QR 시트커팅실',      floor: 4, label: '시트커팅실',      slot: '시트/도안실' },
  { name: 'QR 에폭시',          floor: 4, label: '에폭시',          slot: '에폭시실' },
  { name: 'QR LED조립',         floor: 4, label: 'LED조립',         slot: 'LED조립' },
  { name: 'QR 김민우과장',      floor: 3, label: '김민우과장',      slot: '최창영부장' },
  { name: 'QR 신문식과장',      floor: 3, label: '신문식과장',      slot: '아크릴/실리콘네온' },
  { name: 'QR 도장실',          floor: 1, label: '도장실',          slot: '도장실' },
  { name: 'QR 배송1팀',         floor: 1, label: '배송1팀',         slot: '배송1팀' },
];

// ── 책상 태블릿 = 부서 자리 (2026-12-18 사용자) ─────────────────────────────
// 휴대폰은 개인 이름, 책상 태블릿은 부서로 설정. 태블릿에서 [작업완료] 누르면 QR 기계와 같은 규칙으로
// '태블릿 시트커팅실' 이름 하나가 남고 그 부서 사람 전원에게 완료로 보인다.
// 이름은 서버 완료 기록에 그대로 남으니 한번 정하면 바꾸지 말 것.
// 맨 뒤 '테스트부서'(2026-12-24 사용자) = 호출·완료 알림 시험용 가짜 부서. 사람 없음, 점은 테스트 거래처 지시서에만 뜬다.
export const TEST_SLOT = '테스트부서';
export const TEST_QR = 'QR스캐너'; // 펌웨어 SEATS 의 테스트용 기계

export function isTestClient(companyName) {
  return /^테스트[A-Z]?회사\d*$/.test(String(companyName || '').replace(/\s+/g, ''));
}

export const DEPT_TABLETS = Object.entries(SLOT_TO_WORKERS)
  .filter(([, ws]) => ws.length > 0)
  .map(([slot]) => {
    const qr = QR_MACHINES.find((m) => m.slot === slot);
    const label = qr ? qr.label : slot;
    return { name: `태블릿 ${label}`, floor: qr?.floor ?? null, label, slot, tablet: true };
  })
  .concat({ name: `태블릿 ${TEST_SLOT}`, floor: null, label: TEST_SLOT, slot: TEST_SLOT, tablet: true });

// QR 기계 또는 책상 태블릿(부서 자리) — 둘 다 '그 부서 하나'로 완료 처리.
export function qrMachineOf(name) {
  return QR_MACHINES.find((m) => m.name === name) || DEPT_TABLETS.find((m) => m.name === name) || null;
}

// 이 책상 태블릿과 한 세트인 QR 기계 이름(2026-12-24 사용자) — 연결 설정 없이 부서(slot)가 같으면 짝.
// 테스트부서 태블릿은 테스트용 기계와 짝. 기계 없는 부서면 null.
export function qrMachineForTablet(name) {
  const t = DEPT_TABLETS.find((m) => m.name === name);
  if (!t) return null;
  if (t.slot === TEST_SLOT) return TEST_QR;
  return QR_MACHINES.find((m) => m.slot === t.slot)?.name || null;
}

export function isDeptTablet(name) {
  return !!DEPT_TABLETS.find((m) => m.name === name);
}

// 완료 기록 이름 → 휴대폰에서 '완료'로 보여줄 사람들. 사람이면 [본인], 기계면 그 자리 사람 모두.
export function completionMembers(name) {
  const m = qrMachineOf(name);
  return m ? (SLOT_TO_WORKERS[m.slot] || []) : [name];
}

// 완료 기록 이름 → 화면 표시용. 기계면 자리 이름(시트커팅실), 사람이면 그대로.
export function completionLabel(name) {
  const m = qrMachineOf(name);
  return m ? m.label : name;
}

// 이 직원 몫이 기계로 끝났는지(본인이 직접 누른 건 제외) — 휴대폰에선 완료로 보이되 취소는 못 함.
export function completedViaQr(workerCompletions, worker) {
  if (!worker || !Array.isArray(workerCompletions)) return false;
  // 내가 부서 태블릿이면 — 그 부서 사람(휴대폰)·같은 부서 QR 기계/태블릿이 끝낸 것
  const me = qrMachineOf(worker);
  if (me) {
    const members = SLOT_TO_WORKERS[me.slot] || [];
    return workerCompletions.some((c) => c?.worker && c.worker !== worker
      && (qrMachineOf(c.worker)?.slot === me.slot || members.includes(c.worker)));
  }
  return workerCompletions.some((c) => qrMachineOf(c?.worker) && completionMembers(c.worker).includes(worker));
}

// 본인이 누른 것 또는 기계로 끝난 것.
export function isDoneFor(workerCompletions, worker) {
  if (!worker || !Array.isArray(workerCompletions)) return false;
  return workerCompletions.some((c) => c?.worker === worker) || completedViaQr(workerCompletions, worker);
}
