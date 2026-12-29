// 관리자 담당자(2026-12-29 사용자) — 휴대폰·태블릿에서 이 이름으로 설정할 때 비밀번호를 묻고, '관리자' 체크칸이 보인다.
// ⚠️ 비밀번호는 화면 가림막이다(누구나 받는 파일에 들어 있음). 매출 같은 진짜 자료는 서버의 관리자 로그인이 지킨다.
export const ADMIN_WORKERS = ['김현우', '김종임', '김길수', '김민우', '임서현'];
export const ADMIN_PASSCODE = '9512';

const OK_KEY = 'hdsign_admin_ok_worker'; // 비밀번호를 맞힌 이름(기기별)
const MODE_KEY = 'hdsign_admin_mode'; // 관리자모드 켜짐(앱을 닫으면 꺼짐)

export function isAdminWorker(name) {
  return ADMIN_WORKERS.includes(name);
}

export function isAdminVerified(name) {
  try {
    return isAdminWorker(name) && localStorage.getItem(OK_KEY) === name;
  } catch {
    return false;
  }
}

export function setAdminVerified(name) {
  try {
    if (name) localStorage.setItem(OK_KEY, name);
    else localStorage.removeItem(OK_KEY);
  } catch { /* ignore */ }
}

export function getAdminMode(name) {
  try {
    return isAdminVerified(name) && sessionStorage.getItem(MODE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setAdminMode(on) {
  try {
    if (on) sessionStorage.setItem(MODE_KEY, '1');
    else sessionStorage.removeItem(MODE_KEY);
  } catch { /* ignore */ }
}
