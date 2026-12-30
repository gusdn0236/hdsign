// 관리자 담당자(2026-12-29 사용자) — 휴대폰·태블릿에서 담당이 이 이름이면 '관리자' 체크칸이 보이고, 켤 때 비밀번호를 묻는다.
// ⚠️ 비밀번호는 화면 가림막이다(누구나 받는 파일에 들어 있음). 매출 같은 진짜 자료는 서버의 관리자 로그인이 지킨다.
export const ADMIN_WORKERS = ['김현우', '김종임', '김길수', '김민우', '임서현', '태블릿 테스트부서']; // 태블릿 테스트부서 = 시험용 태블릿(2026-12-30)
export const ADMIN_PASSCODE = '9512';

const MODE_KEY = 'hdsign_admin_mode'; // 관리자모드를 켠 담당자 이름(앱을 닫으면 꺼짐)

export function isAdminWorker(name) {
  return ADMIN_WORKERS.includes(name);
}

export function getAdminMode(name) {
  try {
    return isAdminWorker(name) && sessionStorage.getItem(MODE_KEY) === name;
  } catch {
    return false;
  }
}

/** name 을 주면 그 담당자로 켜고, 비우면 끈다. */
export function setAdminMode(name) {
  try {
    if (name) sessionStorage.setItem(MODE_KEY, name);
    else sessionStorage.removeItem(MODE_KEY);
  } catch { /* ignore */ }
}
