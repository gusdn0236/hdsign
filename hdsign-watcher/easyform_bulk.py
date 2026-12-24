"""이지폼 일괄 가져오기 — 웹 명세서 탭 [📥 이지폼에서 가져오기] 의 워처 쪽. **백그라운드 동작**.

두 단계(웹이 차례로 부른다):
  1) export : 켜져 있는 이지폼(주식회사·개인) 각각에서 [거래명세서 목록보기] → 기간 올해 1/1~12/31
              → [조회] → [엑셀(csv)] → 경로창 [저장] → 안내창 [No] → CSV 를 읽어 돌려주고 **파일은 지운다**.
  2) read   : 웹이 짝지어 고른 명세서들만 목록에서 N번째 줄을 열어(Enter) 품목 표를 읽고 ESC 로 닫는다.

백그라운드(2026-11-18 실측): 화면 클릭(SendInput) 대신 **그 컨트롤 창에 직접 마우스·키 메시지를 보낸다**
(PostMessage WM_LBUTTONDOWN/UP, WM_KEYDOWN/UP). 이지폼이 최소화돼 있어도(델파이 = 메인 창 숨김) 버튼·목록·
명세서 표 모두 반응한다 → 이지폼을 펼치지 않고, 홈페이지 화면만 보인 채로 끝난다. 사람 마우스·키보드는
막지 않는다(화면을 안 쓰므로). 정지·일시정지는 웹 버튼으로만(ESC 정지 없음 — 실수 방지). ⚠ 작업 중엔 이지폼을 직접 만지지 말 것.
(BM_CLICK·WM_COMMAND(BN_CLICKED)·CN_COMMAND 는 안 먹었음 — 마우스 메시지만 됨.)

안전 규칙(사용자 지시 2026-11-18 — 이지폼은 함부로 누르면 안 됨):
  - 시작 전·중간에 그 이지폼에 명세서 작성/상세 창(TfrmExchange)·질문창·경로창 등 **우리가 띄운 게 아닌 창**이
    있으면 아무것도 누르지 않고 멈춘다.
  - 누르는 '저장'은 엑셀 경로창(TfrmSavePath, 경로가 EasyformNetC\\temp\\*.csv)의 [저장] 하나뿐.
    안내창은 제목 'Information' + Yes/No 두 버튼일 때만 [No]. 그 밖의 창이 뜨면 멈춘다.
  - 명세서는 읽기만(칸 클릭 → 편집칸 글자 읽기, 표 보기 스크롤, ESC). 글자 입력·Enter(표 안)는 절대 안 보냄.
    닫을 때 질문창이 뜨거나 안 닫히면 아무것도 안 누르고 멈춘다.
"""
from __future__ import annotations

import contextlib
import csv
import io
import logging
import os
import re
import threading
import time

import easyform as ef

_LOCK = threading.Lock()
_JOB = {"id": 0, "state": "idle", "phase": "", "message": "", "progress": "",
        "lists": [], "results": [], "at": 0.0}
_CSV_DIR_HINT = "easyformnetc\\temp"


def handle_log(lines: int = 300) -> dict:
    """GET /easyform/log — 이 PC 이지폼 작업 기록 끝부분(홈페이지 '실패 원인 복사하기', 사용자 2026-11-25)."""
    _ensure_file_log()
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("TEMP") or "."
    path = os.path.join(base, "HDSignWorksheet", "easyform.log")
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            tail = f.readlines()[-lines:]
    except OSError:
        tail = []
    return {"ok": True, "path": path, "text": "".join(tail),
            "pc": os.environ.get("COMPUTERNAME", "")}


def _ensure_file_log() -> None:
    """이지폼 자동화 기록을 %LOCALAPPDATA%\\HDSignWorksheet\\easyform.log 에(1MB×2). 실패해도 무시.
    예전엔 콘솔에만 찍혀서 다른 PC 에서 '왜 실패했나'를 볼 수 없었음(사용자 2026-11-25)."""
    try:
        from logging.handlers import RotatingFileHandler
        root = logging.getLogger()
        if any(getattr(h, "_hd_ef", False) for h in root.handlers):
            return
        base = os.environ.get("LOCALAPPDATA") or os.environ.get("TEMP") or "."
        d = os.path.join(base, "HDSignWorksheet")
        os.makedirs(d, exist_ok=True)
        h = RotatingFileHandler(os.path.join(d, "easyform.log"), maxBytes=1_000_000, backupCount=1, encoding="utf-8")
        h.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
        h.setLevel(logging.INFO)
        h._hd_ef = True
        root.addHandler(h)
        if root.level > logging.INFO or root.level == logging.NOTSET:
            root.setLevel(logging.INFO)
    except Exception:
        pass

_ABORT = threading.Event()
_PAUSE = threading.Event()
_LAST_LISTS: dict = {}  # biz → 마지막 export 목록(읽기에서 줄 어긋남 보정용)

if ef.EASYFORM_AVAILABLE:
    import ctypes
    from ctypes import wintypes

    _u = ctypes.WinDLL("user32", use_last_error=True)  # easyform 의 argtypes 와 섞이지 않게 따로
    _ENUM = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    _u.EnumWindows.argtypes = [_ENUM, wintypes.LPARAM]
    _u.EnumChildWindows.argtypes = [wintypes.HWND, _ENUM, wintypes.LPARAM]
    _u.SendMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, ctypes.c_void_p]
    _u.SendMessageW.restype = ctypes.c_ssize_t
    _u.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    _u.GetMenu.argtypes = [wintypes.HWND]
    _u.GetMenu.restype = ctypes.c_void_p
    _u.GetSubMenu.argtypes = [ctypes.c_void_p, ctypes.c_int]
    _u.GetSubMenu.restype = ctypes.c_void_p
    _u.GetMenuItemCount.argtypes = [ctypes.c_void_p]
    _u.GetMenuItemID.argtypes = [ctypes.c_void_p, ctypes.c_int]
    _u.GetMenuItemID.restype = wintypes.UINT
    _u.GetMenuStringW.argtypes = [ctypes.c_void_p, wintypes.UINT, wintypes.LPWSTR, ctypes.c_int, wintypes.UINT]
    _u.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    _u.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
    _u.GetWindowLongW.restype = ctypes.c_long
    _u.IsWindowVisible.argtypes = [wintypes.HWND]
    _u.IsWindow.argtypes = [wintypes.HWND]
    _u.IsWindowEnabled.argtypes = [wintypes.HWND]
    _u.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
    _u.ClientToScreen.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.POINT)]
    _u.GetAsyncKeyState.argtypes = [ctypes.c_int]
    _u.GetAsyncKeyState.restype = ctypes.c_short


class Stop(Exception):
    """안전하게 멈춤 — 아무것도 더 누르지 않고 이유를 웹에 보여준다."""


# ── 창 도구 ───────────────────────────────────────────────────────────────────
def _cls(h) -> str:
    b = ctypes.create_unicode_buffer(256)
    _u.GetClassNameW(h, b, 256)
    return b.value or ""


def _txt(h) -> str:
    b = ctypes.create_unicode_buffer(1024)
    _u.SendMessageW(h, 0x000D, 1024, b)  # WM_GETTEXT
    return b.value or ""


def _shown(h) -> bool:
    """창 자신의 '보임' 표시(WS_VISIBLE). 부모(이지폼 메인)가 최소화로 숨어 있어도 떠 있는 컨트롤이면 True."""
    return bool(h and _u.IsWindow(h) and (_u.GetWindowLongW(h, -16) & 0x10000000))


def _rect(h):
    r = wintypes.RECT()
    _u.GetWindowRect(h, ctypes.byref(r))
    return r.left, r.top, r.right, r.bottom


def _kids(h, klass=None) -> list:
    """자식 창들 중 떠 있는 것(WS_VISIBLE) — 이지폼이 최소화돼 숨어 있어도 찾는다."""
    out: list = []

    def cb(x, _):
        if (klass is None or _cls(x) == klass) and _shown(x):
            out.append(x)
        return True

    _u.EnumChildWindows(h, _ENUM(cb), 0)
    return out


def _pid(h) -> int:
    p = wintypes.DWORD()
    _u.GetWindowThreadProcessId(h, ctypes.byref(p))
    return p.value


def _app_of(main):
    """이 이지폼 프로세스의 TApplication 창(델파이 — 최소화하면 이 창만 남고 메인 창은 숨김)."""
    pid = _pid(main)
    found: list = []

    def cb(h, _):
        if _cls(h) == "TApplication" and _pid(h) == pid:
            found.append(h)
        return True

    _u.EnumWindows(_ENUM(cb), 0)
    return found[0] if found else None


def _mains() -> list:
    """켜져 있는 이지폼들 → [{hwnd, biz:'corp'|'personal', name}]. 제목 '...: (주)에이치디사인(138-81-...)'.
    ⚠ 이지폼(델파이)은 **최소화하면 메인 창(TfrmBookMain)을 숨긴다** → 같은 프로세스의 TApplication 창이
    보이면(작업표시줄에 있음) 켜진 것으로 본다."""
    out: list = []

    def cb(h, _):
        if _cls(h) == "TfrmBookMain":
            app = _app_of(h)
            if _u.IsWindowVisible(h) or (app and _u.IsWindowVisible(app)):
                t = _txt(h)
                name = t.split(":", 1)[1].strip() if ":" in t else t
                out.append({"hwnd": h, "biz": "corp" if "(주)" in name or "주식회사" in name else "personal",
                            "name": name})
        return True

    _u.EnumWindows(_ENUM(cb), 0)
    return out


def _popups(main) -> list:
    """이 이지폼 프로세스의 떠 있는 최상위 창(메인·풍선도움말 제외) → [(hwnd, class, 제목)]."""
    pid = _pid(main)
    out: list = []

    def cb(h, _):
        if h != main and _u.IsWindowVisible(h) and _pid(h) == pid \
                and _cls(h) not in ("TApplication", "THintWindow", "SysShadow", "TfrmBookMain", "IME"):
            out.append((h, _cls(h), _txt(h)))
        return True

    _u.EnumWindows(_ENUM(cb), 0)
    # 이지폼에 모달 아닌 다른 창(거래처 정보 등)이 따로 떠 있어도 진행(사용자 2026-11-24) — 우리는 창에 직접 메시지를
    # 보내므로 옆에 떠 있는 창은 상관없다. 메인 창이 눌리는 상태(= 모달 창 없음)면 질문창(TMessageForm)만 본다.
    # 모달 창이 뜨면 델파이가 메인 창을 막으므로(IsWindowEnabled=0) 그때는 전부 그대로 돌려준다.
    if out and _u.IsWindowEnabled(main):
        out = [p for p in out if p[1] == "TMessageForm"]
    return out


def _ok_notice(main) -> bool:
    """이지폼 OK 하나짜리 안내창('Easyformnetc' — "물품코드나 물품명을 기록하지 않고 저장하면 …") → 사람처럼 [OK] 누르고 계속.
    품목코드가 빈 줄(제목줄 등)을 지나가거나 그 줄 비고를 적으면 명세서마다 처음 한 번 뜬다. 눌러도 저장 잘 됨(2026-11-24 실측).
    이지폼 기존 명세서 고치기(easyform_push)에서 쓰던 안전 규칙을 비고 적기·저장 반영에도 똑같이(사용자 2026-12-15).
    ⚠ 이 창만 누른다 — 버튼이 OK 하나뿐인 Easyformnetc 질문창. 그 밖의 창(Yes/No·저장확인 등)은 절대 안 누름."""
    hit = False
    for h, c, t in _popups(main):
        if c == "TMessageForm" and t == "Easyformnetc" and \
                [_txt(x).replace("&", "") for x in _kids(h, "TButton")] == ["OK"]:
            logging.info("이지폼 OK 안내창(%s) → OK", " ".join(_txt(x) for x in _kids(h)
                                                         if _cls(x) not in ("TButton",))[:80])
            _click(_named(h, "TButton", "OK"), "OK")
            _wait(lambda: not _shown(h), 2.0, 0.05)
            hit = True
    if hit:
        time.sleep(0.25)
    return hit


def _popups_left(main) -> list:
    """OK 안내창은 눌러 치우고 → 그래도 남은 창(진짜 멈춰야 하는 창)."""
    _ok_notice(main)
    return _popups(main)


def _mdi_forms(main) -> list:
    return [(h, _cls(h), _txt(h)) for h in _kids(main) if _cls(h).startswith("Tfrm")]


def _assert_clean(main, forms_ok: bool = False) -> None:
    """질문창·경로창이 떠 있으면 멈춘다. 다른 목록 창(발주서 목록 등)은 둬도 된다 — 우리는 화면 좌표가 아니라
    그 창에 직접 메시지를 보내므로 엉뚱한 클릭이 없다(2026-11-20 실측).
    forms_ok=False(비고 적고 **저장**하는 단계): 명세서 창이 열려 있으면 멈춘다 — 이지폼은 목록에서 연 명세서를
    **열려 있던 명세서 창에 덮어 띄운다**(창 1개만 씀, 2026-11-20 실측). 작업자가 고치던 같은 명세서면 그 수정분까지 저장될 수 있음.
    forms_ok=True(목록 뽑기·읽기): 열려 있어도 진행 — 사람이 다른 명세서를 여는 것과 같은 동작(사용자 결정 2026-11-20).
    새로작성 중이던 명세서면 이지폼이 저장확인창을 띄우고, 그때는 아무것도 안 누르고 멈춘다(_opened_form)."""
    pops = _popups_left(main)
    if pops:
        raise Stop(f"이지폼에 '{pops[0][2] or pops[0][1]}' 창이 떠 있어서 멈췄어요. 그 창을 닫고 다시 해주세요.")
    for _h, c, t in _mdi_forms(main):
        if c == "TfrmExchange" and not forms_ok:
            raise Stop("작성중인 명세서가 있어서 멈췄어요. 명세서를 닫고 실행해주세요.")
        if c == "TfrmSavePath":
            raise Stop(f"이지폼에 '{t or c}' 창이 열려 있어서 멈췄어요. 그 창을 닫고 다시 해주세요.")


def _forms(main) -> set:
    """지금 떠 있는 명세서 창들(사람이 연 것 포함)."""
    return set(_kids(main, "TfrmExchange"))


def _new_form(main, before: set, timeout: float = 6.0):
    """Enter 뒤 **새로 생긴** 명세서 창만(원래 열려 있던 사람 창은 절대 안 집음)."""
    return _wait(lambda: next((f for f in _kids(main, "TfrmExchange")
                               if f not in before and _form_header(f)[0] and "_" not in _form_header(f)[0]), None),
                 timeout, 0.06)


def _headers(main) -> dict:
    """지금 떠 있는 명세서 창 → (발행일, 첫 금액칸)."""
    return {f: _form_header(f) for f in _kids(main, "TfrmExchange")}


def _opened_form(main, before: dict, date: str, total: str, timeout: float = 6.0):
    """목록 Enter 뒤 그 명세서가 뜬 창. 이지폼은 명세서 창이 이미 있으면 **그 창에 덮어 띄운다**(2026-11-20 실측)
    → 새 창이거나, 원래 있던 창의 내용(발행일·금액)이 바뀐 창. 같은 명세서가 이미 떠 있었으면 그 창.
    저장확인창 등 질문창이 뜨면(새로작성 중이던 명세서) 아무것도 안 누르고 멈춘다."""
    t0 = time.time()
    while time.time() - t0 < timeout:
        if _aborted():
            raise Stop("정지했어요.")
        if _popups(main):
            raise Stop("이지폼에 작성중인 명세서가 있어서 저장확인창이 떴어요. 매크로는 아무것도 안 눌렀어요 — "
                       "이지폼에서 직접 저장(또는 취소)한 뒤 다시 해주세요.")
        for f, h in _headers(main).items():
            if not h[0] or "_" in h[0]:
                continue
            if f not in before or h != before[f]:
                return f
        time.sleep(0.06)
    for f, h in before.items():  # 같은 명세서가 원래 떠 있었음 → 내용이 안 바뀐 게 정상
        if _shown(f) and h[0] == date and _digits(_form_header(f, total)[1]) == _digits(total):
            return f
    return None


def _gone(form) -> bool:
    return not _shown(form)


def _aborted() -> bool:
    """웹 [정지] 버튼으로만 멈춘다(사용자 지시 2026-11-18 — 실수로 ESC 를 눌러 멈추는 일이 있어 ESC 정지는 없앰)."""
    return _ABORT.is_set()


def _pause_point(progress=None) -> None:
    """웹 [일시정지] — 명세서를 다 닫고 다음 건으로 넘어가는 자리에서만 멈춘다(이지폼에 창이 열린 채 서지 않게).
    [계속] 이면 이어서, [정지] 면 멈춤."""
    if not _PAUSE.is_set():
        return
    with _LOCK:
        _JOB["paused"] = True
    if progress:
        progress("일시정지됨 — [계속]을 누르면 이어서 해요")
    while _PAUSE.is_set() and not _ABORT.is_set():
        time.sleep(0.15)
    with _LOCK:
        _JOB["paused"] = False
    if _ABORT.is_set():
        raise Stop("정지했어요.")


def _watch_front(stop: threading.Event, home) -> None:
    """작업 중 사람이 이지폼을 앞으로 불러오면(사용자 제안 2026-11-18): 즉시 마우스·키보드 잠금
    → 이지폼을 다시 내리고 홈페이지 창을 앞으로 → 잠금 해제. 자동화는 숨은 창에 메시지로 하므로 계속 진행된다.
    ⚠ 이지폼을 불러온 첫 클릭 자체는 못 막는다(이미 들어간 뒤 감지)."""
    pids = set()
    guarded = False
    while not stop.is_set():
        try:
            if not pids:
                pids = {_pid(m["hwnd"]) for m in _mains()}
            fg = _u.GetForegroundWindow()
            if fg and _pid(fg) in pids:
                if not guarded:
                    ef.ef_guard_start()
                    guarded = True
                    logging.info("이지폼 일괄: 작업 중 이지폼이 앞에 나옴 → 입력 잠금 + 다시 내림")
                for m in _mains():
                    app = _app_of(m["hwnd"])
                    if app and _u.IsWindowVisible(m["hwnd"]):
                        _u.PostMessageW(app, 0x0112, 0xF020, 0)  # SC_MINIMIZE
                if home and _u.IsWindow(home):
                    ef.ef_force_foreground(home)
                time.sleep(0.4)
            elif guarded:
                time.sleep(0.3)
                for m in _mains():  # 펼치는 중에 보낸 최소화가 씹혔으면 한 번 더
                    app = _app_of(m["hwnd"])
                    if app and _u.IsWindowVisible(m["hwnd"]):
                        _u.PostMessageW(app, 0x0112, 0xF020, 0)
                ef.ef_guard_stop()
                guarded = False
        except Exception:
            logging.exception("이지폼 앞 감시 오류")
        time.sleep(0.05)
    if guarded:
        ef.ef_guard_stop()


def _wait(cond, timeout: float, step: float = 0.08):
    t0 = time.time()
    while time.time() - t0 < timeout:
        if _aborted():
            raise Stop("정지했어요.")
        v = cond()
        if v:
            return v
        time.sleep(step)
    return None


# ── 메시지로 누르기(화면 안 씀) ────────────────────────────────────────────────
def _client_xy(h, x: int, y: int) -> int:
    """창 왼위 기준 (x, y) → 그 창 클라이언트 좌표 lParam."""
    pt = wintypes.POINT(0, 0)
    _u.ClientToScreen(h, ctypes.byref(pt))
    l, t, _r, _b = _rect(h)
    cx, cy = x - (pt.x - l), y - (pt.y - t)
    return ((cy & 0xFFFF) << 16) | (cx & 0xFFFF)


def _click(h, what: str, x: "int | None" = None, y: "int | None" = None) -> None:
    """컨트롤에 마우스 왼쪽 누름/뗌 메시지. x,y 없으면 가운데(창 왼위 기준 좌표)."""
    if not _shown(h):
        raise Stop(f"'{what}'을(를) 못 찾아서 멈췄어요.")
    if x is None:
        l, t, r, b = _rect(h)
        x, y = (r - l) // 2, (b - t) // 2
    lp = _client_xy(h, x, y)
    _u.PostMessageW(h, 0x0201, 0x0001, lp)  # WM_LBUTTONDOWN (MK_LBUTTON)
    time.sleep(0.03)
    _u.PostMessageW(h, 0x0202, 0, lp)       # WM_LBUTTONUP


def _key(h, vk: int) -> None:
    """방향키·Enter·ESC·PageUp/Home 만 쓴다(글자 입력 없음)."""
    _u.PostMessageW(h, 0x0100, vk, 0x00000001)  # WM_KEYDOWN
    _u.PostMessageW(h, 0x0101, vk, 0xC0000001)  # WM_KEYUP


def _menu_id(main, parent_text: str, item_text: str):
    """메뉴에서 '거래명세서' 아래 '거래명세서 목록보기'(매출 쪽 = 첫 번째) 의 명령 ID."""
    hm = _u.GetMenu(main)
    if not hm:
        return None

    def s(menu, i):
        b = ctypes.create_unicode_buffer(256)
        _u.GetMenuStringW(menu, i, b, 256, 0x400)
        return (b.value or "").strip()

    for i in range(_u.GetMenuItemCount(hm)):
        sub = _u.GetSubMenu(hm, i)
        if not sub:
            continue
        for j in range(_u.GetMenuItemCount(sub)):
            if s(sub, j) != parent_text:
                continue
            ss = _u.GetSubMenu(sub, j)
            for k in range(_u.GetMenuItemCount(ss) if ss else 0):
                if s(ss, k) == item_text:
                    return _u.GetMenuItemID(ss, k)
    return None


def _sales_list(main):
    for h in _kids(main, "TfrmListExchange"):
        if "매출" in _txt(h):
            return h
    return None


def _named(parent, klass, text):
    for h in _kids(parent, klass):
        if _txt(h).replace("&", "").strip() == text:
            return h
    return None


def _period_grid(lst):
    """'기간으로 조회' 탭과 그 목록 표(TwwDBGrid)."""
    sheet = _named(lst, "TTabSheet", "기간으로 조회")
    if not sheet:
        return None, None
    grids = _kids(sheet, "TwwDBGrid")
    return sheet, (grids[0] if grids else None)


def _ensure_period_tab(lst):
    """'기간으로 조회' 탭이 앞에 없으면(매출처별 조회 등) 그 탭으로 바꾼다 — 클릭 없이 TCM_SETCURFOCUS.
    델파이는 안 보이는 탭의 페이지 창을 안 만들어 두므로 탭을 바꿔야 표가 생긴다. 실측: 탭 3개, 0번 = 기간으로 조회."""
    sheet, grid = _period_grid(lst)
    if grid:
        return sheet, grid
    pcs = [h for h in _kids(lst, "TPageControl") if _u.GetParent(h) == lst]
    for pc in pcs:
        n = _u.SendMessageW(pc, 0x1304, 0, 0)  # TCM_GETITEMCOUNT
        for i in [0] + list(range(1, n)):
            _u.SendMessageW(pc, 0x1330, i, 0)  # TCM_SETCURFOCUS — 탭 누른 것과 같이 바뀜 알림까지 보냄
            got = _wait(lambda: _period_grid(lst)[1], 2.0)
            if got:
                time.sleep(0.4)
                return _period_grid(lst)
    return None, None


def _count_text(lst) -> str:
    for p in _kids(lst, "TPanel"):
        t = _txt(p)
        if "자료가 있습니다" in t:
            return t
    return ""


def _open_list(main):
    """매출 거래명세서 목록 창(없으면 메뉴 명령으로 연다 — 클릭 없음)."""
    lst = _sales_list(main)
    if not lst:
        mid = _menu_id(main, "거래명세서", "거래명세서 목록보기")
        if not mid:
            raise Stop("이지폼 메뉴에서 '거래명세서 목록보기'를 못 찾았어요.")
        _u.PostMessageW(main, 0x0111, mid, 0)  # WM_COMMAND — 메뉴 누른 것과 같음
        lst = _wait(lambda: _sales_list(main), 8.0)
        if not lst:
            raise Stop("거래명세서 목록 창이 안 열렸어요.")
        time.sleep(0.6)
    return lst


# ── 1) 엑셀(csv) 뽑기 ──────────────────────────────────────────────────────────
def _export_one(m: dict, year: int, progress, period: "tuple[str, str] | None" = None,
                forms_ok: bool = True) -> list:
    """period=('YYYY.MM.DD', 'YYYY.MM.DD') 면 그 기간만(홈페이지 → 이지폼 반영: 그날 하루치). 없으면 year 1/1~12/31.
    forms_ok=False: 명세서 창이 열려 있으면 멈춤(저장하는 작업용)."""
    _ensure_file_log()
    main = m["hwnd"]
    label = "주식회사" if m["biz"] == "corp" else "개인"
    progress(f"{label} 이지폼에서 명세서 목록을 뽑고 있어요")
    _assert_clean(main, forms_ok=forms_ok)
    lst = _open_list(main)
    _assert_clean(main, forms_ok=True)
    sheet, grid = _ensure_period_tab(lst)
    _assert_clean(main, forms_ok=True)  # 탭 바꾸다 다른 창이 뜨면 멈춤
    if not grid:
        raise Stop(f"{label} 이지폼 목록 창에서 '기간으로 조회' 탭을 못 찾았어요. 그 탭을 한 번 눌러두고 다시 해주세요.")
    # 기간 — 왼쪽 칸 = 시작, 오른쪽 칸 = 끝. 글자만 바꾼다(WM_SETTEXT).
    edits = sorted(_kids(sheet, "TMaskEdit"), key=lambda h: _rect(h)[0])
    if len(edits) < 2:
        raise Stop("기간 입력칸을 못 찾았어요.")
    want = tuple(period) if period else (f"{year}.01.01", f"{year}.12.31")
    radio = _named(sheet, "TRadioButton", "발행일자")
    if radio and _u.SendMessageW(radio, 0x00F0, 0, None) != 1:  # BM_GETCHECK
        _click(radio, "발행일자")
        time.sleep(0.3)
    for e, v in zip(edits[:2], want):
        if _txt(e).strip() != v:
            _u.SendMessageW(e, 0x000C, 0, ctypes.c_wchar_p(v))  # WM_SETTEXT
    if [_txt(e).strip() for e in edits[:2]] != list(want):
        raise Stop("기간을 넣지 못했어요.")
    before = _count_text(lst)
    _click(_named(sheet, "TButton", "조회"), "조회")
    # 조회 끝 = 이지폼 화면 스레드가 다시 대답할 때(조회하는 동안엔 바빠서 대답 못 함). 예전엔 건수 글자가 바뀌길
    # 기다렸는데, 같은 날을 다시 조회하면(같은 명세서를 고쳐 저장) 글자가 그대로라 6초를 꽉 기다렸다(2026-12-14).
    # 대답을 못 받으면(느린 PC 등) 예전처럼 건수 글자 6초까지.
    time.sleep(0.1)
    responsive = _settle(lst)
    changed = _wait(lambda: _count_text(lst) and _count_text(lst) != before, 0.8 if responsive else 6.0, 0.05)
    time.sleep(0.25 if changed or responsive else 0.6)
    _assert_clean(main, forms_ok=True)
    # 그 기간 명세서가 0건이면 엑셀을 안 누른다 — 누르면 이지폼이 '저장할 자료가 없습니다' 창을 띄워
    # 멈추고 다른 이지폼(주식회사/개인)을 못 봤음(2026-11-23 실제).
    if re.match(r"\s*0\s*건", _count_text(lst) or ""):
        return []

    def nodata_popup():  # '저장할 자료가 없습니다…' = 'Easyformnetc' OK 하나짜리
        for h, c, _t in _popups(main):
            if c == "TMessageForm" and [_txt(x).replace("&", "") for x in _kids(h, "TButton")] == ["OK"]:
                return h
        return None

    _click(_named(lst, "TBitBtn", "엑셀(csv)"), "엑셀(csv)")
    # 느린 PC 는 경로창이 늦게 뜬다 — 15초까지 기다림(예전 5초 → 그 사이 '안 떴어요'로 포기했음, 2026-11-25)
    dlg = _wait(lambda: next(iter(_kids(main, "TfrmSavePath")), None) or nodata_popup(), 15.0)
    if dlg and _cls(dlg) == "TMessageForm":
        _click(_named(dlg, "TButton", "OK"), "OK")
        _wait(lambda: not nodata_popup(), 2.0, 0.05)
        return []
    if not dlg:
        _assert_clean(main, forms_ok=True)
        raise Stop("엑셀(csv) 저장 창이 안 떴어요.")
    # 경로 칸이 창보다 늦게 채워질 때가 있음(느린 PC) → 경로가 들어올 때까지 5초 기다림
    def csv_path():
        e = next(iter(_kids(dlg, "TEdit")), None)
        t = _txt(e).strip() if e else ""
        return t if t.lower().endswith(".csv") else None

    path = _wait(csv_path, 5.0, 0.1) or ""
    if not path:
        edit = next(iter(_kids(dlg, "TEdit")), None)
        path = _txt(edit).strip() if edit else ""
    if not (path.lower().endswith(".csv") and _CSV_DIR_HINT in path.lower()):
        raise Stop(f"저장 경로가 예상과 달라서 멈췄어요({path or '경로 없음'}). 이지폼 경로창에서 [닫기]를 눌러주세요.")
    if os.path.exists(path):
        raise Stop("같은 이름의 엑셀 파일이 이미 있어서 멈췄어요.")
    time.sleep(0.3)  # 경로창이 다 그려진 뒤 누름(느린 PC 에서 막 뜬 창은 클릭을 흘림)
    _click(_named(dlg, "TBitBtn", "저장"), "저장")
    # 클릭이 먹혔나 — 4초 안에 파일이 없고 경로창이 그대로면 한 번 더 누름(사람이 대신 눌러도 그대로 이어감)
    if not _wait(lambda: os.path.exists(path), 4.0, 0.15) and _shown(dlg) and _kids(main, "TfrmSavePath"):
        logging.info("이지폼 엑셀 저장 클릭 재시도")
        try:
            _click(_named(dlg, "TBitBtn", "저장"), "저장")
        except Stop:
            pass  # 그새 닫힘(사람이 눌렀음) — 파일만 기다린다
    if not _wait(lambda: os.path.exists(path), 25.0, 0.15):
        raise Stop("엑셀 파일이 만들어지지 않았어요.")

    def info_popup():
        for h, c, _t in _popups(main):
            if c == "TMessageForm":
                return h
        return None

    def answer_info(pop):
        btns = sorted(_txt(b).replace("&", "") for b in _kids(pop, "TButton"))
        if _txt(pop) != "Information" or btns != ["No", "Yes"]:
            raise Stop("이지폼에 예상과 다른 창이 떠서 멈췄어요. 직접 확인해주세요.")
        _click(_named(pop, "TButton", "No"), "No")
        _wait(lambda: not _u.IsWindowVisible(pop), 3.0, 0.05)

    # '파일을 열까요?'(Information Yes/No) = 이지폼이 엑셀 파일을 다 썼다는 신호. 느린 PC 는 이 창이 8초 넘게 걸려서
    # 덜 써진 파일을 읽고(새 명세서가 빠진 목록) 지워 버린 뒤 늦게 뜬 창 때문에 멈췄음(2026-11-25) → 30초까지 기다림.
    t_save = time.time()
    pop = _wait(info_popup, 30.0, 0.05)
    if pop:
        answer_info(pop)
    logging.info("이지폼 엑셀 저장 완료창 %s (%.1f초)", "뜸" if pop else "안 뜸", time.time() - t_save)
    # 파일 크기가 1초 동안 안 바뀌고, 다른 프로그램이 안 잡고 있을 때 읽는다(최대 20초)
    last, same_since = -1, None
    t0 = time.time()
    while time.time() - t0 < 20.0:
        sz = os.path.getsize(path) if os.path.exists(path) else -1
        if sz > 0 and sz == last:
            same_since = same_since or time.time()
            # 완료창이 떴으면 이미 다 쓴 것 → 0.3초만 확인(예전 1초, 2026-12-14). 안 떴으면 1초.
            if time.time() - same_since >= (0.3 if pop else 1.0):
                try:
                    os.close(os.open(path, os.O_RDWR))  # 이지폼이 아직 쓰는 중이면 공유 위반으로 실패
                    break
                except OSError:
                    same_since = None
        else:
            same_since = None
        last = sz
        time.sleep(0.15)
    raw = b""
    try:
        for _ in range(20):
            try:
                with open(path, "rb") as f:
                    raw = f.read()
                break
            except OSError:
                time.sleep(0.25)
        else:
            raise Stop("엑셀 파일을 열지 못했어요(이지폼이 아직 쓰는 중). 잠시 뒤 다시 해주세요.")
    finally:
        _delete_csv(path)
    if not pop:  # 완료창이 늦게 뜨면 마저 닫아 둔다(남아 있으면 다음 단계가 멈춤)
        late = _wait(info_popup, 5.0, 0.1)
        if late:
            answer_info(late)
    rows = _parse_csv(raw, m)
    # 경로창은 조금 늦게 닫힐 때가 있다(다른 창 — 예: 거래처 정보 — 이 열려 있으면 더, 실측 2026-11-23) → 잠깐 기다림
    _wait(lambda: not _popups(main) and not _kids(main, "TfrmSavePath"), 4.0, 0.1)
    if _popups(main) or _kids(main, "TfrmSavePath"):
        raise Stop("엑셀 저장 뒤에 이지폼 창이 남아 있어서 멈췄어요. 직접 닫아주세요.")
    return rows


def _settle(h, timeout_ms: int = 8000) -> bool:
    """이지폼 화면 스레드가 하던 일(예: 조회)을 끝내고 메시지를 받을 때까지 기다림(WM_NULL). 대답하면 True."""
    try:
        fn = _u.SendMessageTimeoutW
        fn.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM, wintypes.UINT, wintypes.UINT,
                       ctypes.POINTER(ctypes.c_size_t)]
        fn.restype = ctypes.c_size_t
        out = ctypes.c_size_t(0)
        return bool(fn(h, 0x0000, 0, 0, 0x0002, timeout_ms, ctypes.byref(out)))  # SMTO_ABORTIFHUNG
    except Exception:
        return False


def _delete_csv(path: str) -> None:
    """사용자 지시: 자동화로 만든 엑셀 파일은 읽고 나서 지운다(같이 생기는 잠금파일 포함)."""
    d, base = os.path.split(path)
    for p in (path, os.path.join(d, "zNex~$hare" + base)):
        try:
            if os.path.exists(p):
                os.remove(p)
        except OSError:
            logging.warning("이지폼 CSV 삭제 실패: %s", p)


_CSV_DATE = re.compile(r"(\d{4})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})")


def _norm_date(v: str) -> str:
    """'2026-11-25' · '2026/11/25' · '2026.11.25' · '2026년 11월 25일' → '2026.11.25'.
    PC 마다 윈도우 날짜 형식이 달라 이지폼 엑셀 날짜 모양이 다를 수 있다(2026-11-25 다른 PC 에서 목록 0줄)."""
    mm = _CSV_DATE.search(v or "")
    return f"{mm.group(1)}.{int(mm.group(2)):02d}.{int(mm.group(3)):02d}" if mm else ""


def _decode_csv(raw: bytes) -> "tuple[str, str]":
    if raw[:2] in (b"\xff\xfe", b"\xfe\xff") or (raw[:200].count(b"\x00") > 20):
        try:
            return raw.decode("utf-16"), "utf-16"
        except UnicodeDecodeError:
            pass
    if raw[:3] == b"\xef\xbb\xbf":
        try:
            return raw.decode("utf-8-sig"), "utf-8-sig"
        except UnicodeDecodeError:
            pass
    for enc in ("cp949", "utf-8"):
        try:
            return raw.decode(enc), enc
        except UnicodeDecodeError:
            continue
    return raw.decode("cp949", errors="replace"), "cp949?"


def _parse_csv(raw: bytes, m: dict) -> list:
    """이지폼 매출거래목록 엑셀(csv). **머리줄 이름으로** 칸을 찾는다 — PC 마다 목록에 보이는 열이 달라
    (2026-11-25 다른 PC: '사업자번호' 열 없이 거래처명,발행일자,품목,합계금액,…) 열 순서·개수가 다를 수 있다.
    쉼표·탭 구분, 날짜 모양 차이도 받아 준다. 거래처명에 쉼표가 들어가 칸이 늘면 거래처명이 늘어난 칸을 먹는다."""
    text, enc = _decode_csv(raw)
    text = text.replace("\ufeff", "")
    out: list = []
    for delim in (",", "\t", ";"):
        rows = list(csv.reader(io.StringIO(text), delimiter=delim))
        hi = next((i for i, r in enumerate(rows)
                   if {"발행일자", "합계금액"} <= {c.strip() for c in r}), None)
        if hi is None:
            continue
        hdr = [c.strip() for c in rows[hi]]
        col = {name: hdr.index(name) for name in hdr if name}
        ci = col.get("거래처명")
        for r in rows[hi + 1:]:
            extra = len(r) - len(hdr)
            if extra < 0:
                r = r + [""] * (-extra)
                extra = 0

            def at(name: str) -> str:
                i = col.get(name)
                if i is None:
                    return ""
                if ci is not None and i > ci:
                    i += extra
                return r[i].strip() if i < len(r) else ""

            date = _norm_date(at("발행일자"))
            if not date:
                continue
            client = ",".join(r[ci:ci + 1 + extra]).strip() if ci is not None else ""
            out.append({
                "biz": m["biz"], "bizName": m["name"], "idx": len(out),
                "bizNo": at("사업자번호"), "client": client,
                "date": date, "firstItem": at("품목"), "total": at("합계금액"),
                "written": _norm_date(at("작성일자")),
            })
        break
    if not out:
        lines = text.splitlines()
        logging.warning("이지폼 엑셀 목록 0줄 — %d바이트 %s, %d줄, 앞부분: %s", len(raw), enc, len(lines),
                        [ln[:160] for ln in lines[:6]])
    return out


# ── 2) 고른 명세서 읽기(숨은 채로) ──────────────────────────────────────────────
def _digits(s) -> str:
    return re.sub(r"[^0-9-]", "", str(s or ""))


def _form_header(form, want_total: str = "") -> "tuple[str, str]":
    """상세 창 발행일(TMaskEdit)·합계금액(표 위 TAdvEdit) — 숨은 창도 WM_GETTEXT 로 읽힌다.
    표 위 금액칸은 여러 개(합계·공급가·세액·잔액…)라 순서가 명세서마다 다를 수 있다 → want_total 과 같은
    칸이 있으면 그 값을, 없으면 첫 칸을 돌려준다."""
    date = next((_txt(e).strip() for e in _kids(form, "TMaskEdit")), "")
    grid = next(iter(_kids(form, "TAdvStringGrid")), None)
    gtop = _rect(grid)[1] if grid else 10 ** 6
    vals = [_txt(e).strip() for e in _kids(form, "TAdvEdit") if _rect(e)[3] <= gtop]
    want = _digits(want_total)
    total = next((v for v in vals if want and _digits(v) == want), vals[0] if vals else "")
    return date, total


_PULL_COLS = ("item_code", "item", "spec", "qty", "unit_price", "remark")


# ── 칸 위치 재기 ───────────────────────────────────────────────────────────────
# EF_CELLS 는 한 번 재 둔 고정 위치인데 칸 폭은 PC·명세서마다 다르다. 칸이 왼쪽으로 좁아지면 수량 자리에서 단가 칸이,
# 규격 자리에서 수량 칸이 눌려 옆 칸 값이 들어왔다(2026-12-22: 건화·디자인에이치·디온에이 — 수량=단가로 저장됨).
# → 편집칸은 누른 칸 크기 그대로 뜨므로, 품목코드부터 오른쪽으로 하나씩 눌러 실제 칸의 가운데를 잰다(읽기만).
_FIT_COLS = ("item_code", "item", "spec", "qty", "unit_price")
_FIT_TTL = 120
_FIT: dict = {}  # 표 → (모양, 잰 때, {열: x})
_BASE_GRIDS: set = set()  # 재지 않고 기준 위치를 쓰는 표(새로작성 중)


@contextlib.contextmanager
def base_cells(form):
    """새로작성 중인 명세서는 칸을 재지 않고 기준 위치(EF_CELLS) 그대로 — 2026-12-22 재기를 넣은 뒤 새로작성
    자동입력이 안 된다는 신고(2026-12-24). 새 명세서는 넣은 뒤 다시 읽어 홈페이지와 같을 때만 저장하므로 원래 방식으로 둔다."""
    grid = next(iter(_kids(form, "TAdvStringGrid")), None)
    _BASE_GRIDS.add(grid)
    try:
        yield
    finally:
        _BASE_GRIDS.discard(grid)


def _editor_span(grid, x: int, y: int, timeout: float):
    """(x, y) 를 눌러 그 자리에 뜬 편집칸의 (왼쪽, 오른쪽) — 표 왼쪽 기준. 안 뜨면 None."""
    _click(grid, "명세서 표", x, y)
    gl, gt, _r, _b = _rect(grid)
    t0 = time.time()
    while time.time() - t0 < timeout:
        for e in _kids(grid, "TAdvInplaceEdit"):
            l, t, r, b = _rect(e)
            if l - 2 <= gl + x <= r + 2 and t - 2 <= gt + y <= b + 2:
                return l - gl, r - gl
        time.sleep(0.01)
    return None


def _fit_cols(grid, base: list) -> "dict | None":
    """{열: 가운데 x}. 첫 칸부터 편집칸이 안 뜨면 None(빈 표). 중간에 못 재면 잘못 읽느니 멈춘다."""
    x, y = base[0][ef.EF_COLS.index(_FIT_COLS[0])]
    out: dict = {}
    end = None
    for col in _FIT_COLS:
        span = None
        for wait in (0.4, 0.8):
            span = _editor_span(grid, x, y, wait)
            if span and (end is None or -3 <= span[0] - end <= 6):  # 바로 옆 칸이어야
                break
            span = None
        if not span:
            if end is None:
                return None
            logging.warning("이지폼 칸 위치 재기 실패 — %s 칸, 앞 칸 끝 %s, 누른 곳 %s, 잰 칸 %s", col, end, (x, y), out)
            raise Stop("이지폼 표의 칸 위치를 못 재서 멈췄어요. 명세서를 다시 열고 해주세요.")
        out[col] = (span[0] + span[1]) // 2
        end = span[1]
        x = end + 8
    return out


def grid_cells(grid, force: bool = False) -> list:
    """화면에 보이는 10줄 칸 좌표(표 왼위 기준) [[(x, y) × EF_COLS] × 10] — 가로 위치는 실제 칸에 맞춤."""
    ref = ef.EF_GRID_REF
    base = [[(c[0] - ref[0], c[1] - ref[1]) for c in r] for r in ef.EF_CELLS]
    if grid in _BASE_GRIDS:
        return base
    l, t, r, b = _rect(grid)
    shape = (r - l, b - t, bool(_u.GetWindowLongW(grid, -16) & 0x00200000))  # WS_VSCROLL — 줄이 늘어 스크롤바가 생기면 다시 잼
    old = _FIT.get(grid)
    if force or not old or old[0] != shape or time.time() - old[1] > _FIT_TTL:
        fit = _fit_cols(grid, base)
        _FIT.clear()
        old = _FIT[grid] = (shape, time.time(), fit)
        if fit:
            moved = {c: fit[c] - base[0][ef.EF_COLS.index(c)][0] for c in _FIT_COLS}
            if max(abs(v) for v in moved.values()) > 12:
                logging.info("이지폼 칸 위치가 기준과 달라 맞춤 — %s", moved)
    fit = old[2]
    if not fit:
        return base
    return [[(fit.get(col, row[i][0]), row[i][1]) for i, col in enumerate(ef.EF_COLS)] for row in base]


def shifted_row(rows: list) -> int:
    """옆 칸을 읽은 표시(수량 = 단가, 1,000 이상)가 있는 줄 번호(1부터). 없으면 0."""
    for i, r in enumerate(rows):
        q, p = _digits(r.get("qty")), _digits(r.get("unit_price"))
        if q and q == p and len(q.strip("-")) >= 4:
            return i + 1
    return 0


def _read_checked(grid, read) -> list:
    """read() 로 표를 읽고, 칸이 밀린 표시가 있으면 위치를 다시 재서 한 번 더. 그래도면 멈춤(틀린 값을 올리지 않게)."""
    rows = read()
    if grid not in _BASE_GRIDS and shifted_row(rows):
        logging.warning("이지폼 읽기 — %d번째 줄 수량=단가, 칸 위치를 다시 재고 한 번 더 읽음", shifted_row(rows))
        _FIT.clear()
        rows = read()
        bad = shifted_row(rows)
        if bad:
            raise Stop(f"{bad}번째 줄의 수량과 단가가 똑같이 읽혀서 멈췄어요. 이지폼에서 그 줄을 확인해주세요.")
    return rows


def _cell_text(grid, x: int, y: int, timeout: float):
    """표 칸(표 왼위 기준 x,y)을 눌러 뜨는 편집칸(TAdvInplaceEdit) 글자. 그 칸 위에 뜬 것만 인정. 없으면 None."""
    _click(grid, "명세서 표", x, y)
    gl, gt, _r, _b = _rect(grid)
    px, py = gl + x, gt + y
    t0 = time.time()
    while time.time() - t0 < timeout:
        for e in _kids(grid, "TAdvInplaceEdit"):
            l, t, r, b = _rect(e)
            if l - 2 <= px <= r + 2 and t - 2 <= py <= b + 2:
                return " ".join(_txt(e).replace("\t", " ").split())
        time.sleep(0.01)
    return None


def _read_form(form, cols: tuple = None, until=None) -> list:
    """명세서 표 읽기(_read_form_once) + 칸이 밀려 읽혔는지 검사."""
    grid = next(iter(_kids(form, "TAdvStringGrid")), None)
    if not grid:
        raise Stop("명세서 표를 못 찾았어요.")
    return _read_checked(grid, lambda: _read_form_once(grid, cols, until))


def _read_form_once(grid, cols: tuple = None, until=None) -> list:
    """숨은 상세명세서 표 읽기 → [{item_code,item,spec,qty,unit_price,remark}].
    칸 위치 = grid_cells(실제 칸에 맞춘 표 기준 좌표). 10줄 넘으면 표 보기만 한 줄씩 내림.
    cols = 읽을 칸만(첫 칸은 item_code 여야 표 끝을 앎) — 비고 확인용으로 (item_code, item, remark) 만 읽으면 빠르다.
    until(rows) 가 True 면 거기서 멈춤(예: 찾던 주문번호가 다 나오면 — 표 전체를 안 돈다, 사용자 2026-12-15)."""
    cols = tuple(cols or _PULL_COLS)
    _u.SendMessageW(grid, 0x0115, 6, None)  # SB_TOP — 첫 줄부터
    time.sleep(0.05)
    if {"spec", "qty", "unit_price"} & set(cols):
        cells = grid_cells(grid, force=True)
    else:  # 품목코드·비고만 — 넓은 칸이라 기준 위치로 충분(빠르게)
        ref = ef.EF_GRID_REF
        cells = [[(c[0] - ref[0], c[1] - ref[1]) for c in row] for row in ef.EF_CELLS]
    rows: list = []
    seen_editor = [False]

    def read_row(row_cells):
        out = {}
        for i, col in enumerate(cols):
            x, y = row_cells[ef.EF_COLS.index(col)]
            v = _cell_text(grid, x, y, 0.15 if seen_editor[0] else 0.35)
            if v is None and seen_editor[0]:
                v = _cell_text(grid, x, y, 0.12)
            if v is None:
                if i == 0:
                    return None  # 첫 칸에 편집칸이 안 뜸 = 표 끝
                v = ""
            else:
                seen_editor[0] = True
            out[col] = v
        return out

    empty = dup = 0
    prev = None

    def take(r) -> bool:
        nonlocal empty, dup, prev
        if r is None:
            return False
        if not any(v.strip() for v in r.values()):
            empty += 1
            return empty < 2
        empty = 0
        sig = tuple(r.values())
        dup = dup + 1 if sig == prev else 0
        if dup >= 4:
            return False
        prev = sig
        rows.append(r)
        return not (until and until(rows))

    going = True
    for rc in cells:
        if _aborted():
            raise Stop("정지했어요.")
        if not take(read_row(rc)):
            going = False
            break
    while going and len(rows) < 200:
        if _aborted():
            raise Stop("정지했어요.")
        before = ef._ef_vpos(grid)
        _u.SendMessageW(grid, 0x0115, 1, None)  # SB_LINEDOWN — 보기만 한 줄 아래(새 줄 안 생김)
        time.sleep(0.05)
        after = ef._ef_vpos(grid)
        if before and after and after == before and after[0] >= after[1]:
            break  # 맨 아래
        going = take(read_row(cells[-1]))
    # 같은 줄 반복으로 끝났으면 반복분 정리
    while len(rows) >= 2 and dup >= 4 and rows[-1] == rows[-2]:
        rows.pop()
        dup -= 1
    return rows


def _close_open_forms(main) -> None:
    """열려 있는 명세서 창을 ESC 로 닫고 진행(사용자 2026-12-14: 보통 저장하고 다음 작업으로 넘어가니 닫아도 됨).
    저장 안 한 새로작성이라 이지폼이 저장할지 묻는 창을 띄우면 아무것도 안 누르고 멈춘다(작업자 것 안 버림)."""
    pressed = False
    for _ in range(3):
        forms = [f for f in _kids(main, "TfrmExchange") if _shown(f)]
        if not forms or _popups(main):
            break
        pressed = True
        for form in forms:
            fgrid = next(iter(_kids(form, "TAdvStringGrid")), None)
            target = next(iter(_kids(fgrid, "TAdvInplaceEdit")), None) if fgrid else None
            _key(target or fgrid or form, 0x1B)
        t_end = time.time() + 2.0
        while time.time() < t_end and not _popups(main) and any(_shown(f) for f in forms):
            time.sleep(0.05)
        logging.info("이지폼 일괄: 열려 있던 명세서 창 %d개 닫음", len(forms))
    if pressed and _popups(main):
        raise Stop("이지폼에 저장 안 한 명세서가 있어서 저장할지 묻는 창이 떴어요. 매크로는 아무것도 안 눌렀어요 — "
                   "이지폼에서 직접 저장(또는 취소)한 뒤 다시 해주세요.")


def _close_left_forms(main, keep: set) -> None:
    """정지로 멈췄을 때 우리가 열어 둔 명세서(TfrmExchange) 창을 ESC 로 닫는다.
    keep = 시작 때 이미 열려 있던 창(사람 것) — 절대 안 건드림. 나머지는 우리가 연 것(읽기만, 수정 없음).
    (정지 표시가 켜져 있어 _wait 를 못 쓰므로 직접 기다린다.) 질문창이 뜨면 아무것도 안 누르고 그대로 둔다."""

    def ours():
        return [f for f in _kids(main, "TfrmExchange") if f not in keep]

    t_end = time.time() + 1.5  # Enter 직후 정지했으면 창이 조금 늦게 뜰 수 있음
    while time.time() < t_end and not ours():
        time.sleep(0.05)
    for _ in range(3):
        forms = ours()
        if not forms or _popups(main):
            break
        for form in forms:
            fgrid = next(iter(_kids(form, "TAdvStringGrid")), None)
            target = next(iter(_kids(fgrid, "TAdvInplaceEdit")), None) if fgrid else None
            _key(target or fgrid or form, 0x1B)
        t_end = time.time() + 1.5
        while time.time() < t_end and ours() and not _popups(main):
            time.sleep(0.05)
    left = ours()
    logging.info("이지폼 일괄: 정지 — 열려 있던 명세서 창 정리 %s", "완료" if not left else f"실패({len(left)}개 남음)")


def _read_items(items: list, progress, on_result, keep_order: bool = False) -> None:
    """keep_order=True: 웹이 보낸 순서 그대로(= 화면 카드 순서 — 키워드 넣은 지시서 먼저, 오래된 날짜순) 읽는다.
    연속된 같은 이지폼 묶음마다 목록 맨 위로 맞춘 뒤 ↓/↑ 로 오간다. False: 이지폼별로 목록 위→아래(가장 빠름)."""
    runs: list = []
    if keep_order:
        for it in items:
            if runs and runs[-1][0] == it.get("biz"):
                runs[-1][1].append(it)
            else:
                runs.append((it.get("biz"), [it]))
    else:
        by_biz: dict = {}
        for it in items:
            by_biz.setdefault(it.get("biz"), []).append(it)
        runs = [(b, sorted(v, key=lambda x: int(x.get("idx") or 0))) for b, v in by_biz.items()]
    mains = {m["biz"]: m for m in _mains()}
    done = 0
    total_n = len(items)
    for biz, its in runs:
        m = mains.get(biz)
        if not m:
            for it in its:
                on_result({"key": it.get("key"), "ok": False,
                           "message": ("주식회사" if biz == "corp" else "개인") + " 이지폼이 꺼져 있어요."})
            continue
        main = m["hwnd"]
        _assert_clean(main, forms_ok=True)
        keep = _forms(main)  # 시작 때 사람이 열어 둔 명세서 — 정지 정리 때도 안 건드림
        lst = _open_list(main)
        _sheet, grid = _ensure_period_tab(lst)
        _assert_clean(main, forms_ok=True)
        if not grid:
            raise Stop("목록 창의 '기간으로 조회' 표를 못 찾았어요.")
        # 맨 위로 — 표 보기 맨 위 + 첫 줄 클릭(거래처명 칸) + Home + PageUp 여러 번
        _u.SendMessageW(grid, 0x0115, 6, None)  # SB_TOP
        time.sleep(0.15)
        _click(grid, "목록 표", 200, 30)
        time.sleep(0.25)
        _key(grid, 0x24)  # Home
        for _ in range(80):
            _key(grid, 0x21)  # PageUp
        time.sleep(0.3)
        cur = 0
        known = _LAST_LISTS.get(biz) or []  # 마지막으로 뽑은 목록 — 어긋났을 때 실제 몇 번째 줄인지 찾는 데 씀

        def close_form(form, date):
            """ESC(편집칸이 떠 있으면 거기, 아니면 표). 질문창이 뜨거나 안 닫히면 아무것도 안 누르고 멈춤."""
            fgrid = next(iter(_kids(form, "TAdvStringGrid")), None)
            target = next(iter(_kids(fgrid, "TAdvInplaceEdit")), None) if fgrid else None
            _key(target or fgrid or form, 0x1B)
            closed = _wait(lambda: _gone(form), 1.5, 0.05)
            if not closed and not _popups(main) and fgrid and _shown(fgrid):
                _key(fgrid, 0x1B)  # 편집칸 ESC 는 편집만 끝낼 수 있음 → 표에 한 번 더
                closed = _wait(lambda: _gone(form), 2.5, 0.05)
            if not closed or _popups(main):
                raise Stop(f"{date} 명세서를 닫을 때 이지폼 창이 떠서 멈췄어요. 저장하지 말고 직접 닫아주세요.")

        try:
            for it in _locked_items(its, progress):
                _pause_point(progress)
                if _aborted():
                    raise Stop("정지했어요.")
                idx = int(it.get("idx") or 0)
                want = str(it.get("total") or "")
                progress(f"이지폼 명세서 읽는 중 {done + 1}/{total_n} · {it.get('date', '')} {it.get('client', '')}")
                res = {"key": it.get("key"), "ok": False}
                for attempt in range(4):
                    step = 0x28 if idx >= cur else 0x26
                    for _ in range(abs(idx - cur)):
                        _key(grid, step)  # ↓(↑) — 너무 빨리 보내면 하나씩 씹힘 → 살짝 간격
                        time.sleep(0.012)
                    cur = idx
                    time.sleep(0.3)
                    _assert_clean(main, forms_ok=True)
                    before = _headers(main)
                    _key(grid, 0x0D)  # Enter = 열기(목록 표에서만)
                    form = _opened_form(main, before, it.get("date", ""), want)
                    if not form:
                        raise Stop(f"{it.get('date', '')} 명세서가 안 열려서 멈췄어요.")
                    # 열린 직후엔 합계가 잠깐 '0' — 목록의 합계가 뜰 때까지(최대 2.5초) 기다린 뒤 비교·읽기.
                    _wait(lambda: _digits(_form_header(form, want)[1]) == _digits(want), 2.5, 0.05)
                    time.sleep(0.15)
                    date, tot = _form_header(form, want)
                    res.update(date=date, total=tot)
                    if date == it.get("date") and _digits(tot) == _digits(want):
                        res.update(ok=True, rows=_read_form(form), message="")
                        close_form(form, date)
                        break
                    close_form(form, date)
                    # 줄이 어긋남(↓ 씹힘 등) — 열린 명세서(발행일·합계)가 목록의 몇 번째인지 가까운 곳에서 찾아 맞춘다.
                    near = [k for k, r in enumerate(known)
                            if r.get("date") == date and _digits(r.get("total")) == _digits(tot)]
                    if not near:
                        res["message"] = f"목록이 바뀌었어요({date} {tot}원이 열림). 다시 [이지폼에서 가져오기] 해주세요."
                        break
                    cur = min(near, key=lambda k: abs(k - idx))
                    res["message"] = f"줄을 못 맞췄어요({date} {tot}원이 열림)."
                    logging.info("이지폼 일괄 읽기: %d번째 대신 %d번째가 열림 → 다시 맞춤", idx, cur)
                on_result(res)
                done += 1
        except Stop:
            if _aborted():
                _close_left_forms(main, keep)  # [정지]/창 닫기 — 읽다 만 명세서 창을 남기지 않는다(사람 창은 둠)
            raise


# ── 3) 비고에 주문번호 적고 저장 ──────────────────────────────────────────────
# ⚠ 워처가 이지폼에 '저장'하는 유일한 곳(사용자 승인 2026-11-19 — 다른 이지폼 자동화는 여전히 저장 금지).
# 실측(테스트 명세서 11/19 (주)에이치디사인):
#   비고 칸 클릭 → 편집칸(TAdvInplaceEdit) WM_SETTEXT → 같은 줄 품목 칸 클릭 = 칸 확정
#   [저장](TBitBtn) → TMessageForm 'Information' [Yes]/[No]("동일한 고유번호… 갱신하려면 Yes") → Yes = 저장, 추가 창 없음
#   저장 전 ESC = 묻지 않고 변경 버림(그래서 검사에 걸리면 ESC 로 안전하게 빠진다)
# 바뀌어도 되는 것 = 고른 줄 비고 + 빈 줄의 수량·단가 ''↔'0'(이지폼이 편집 뒤 빈 줄에 0 을 채워 보임). 그 밖에 바뀌면 저장 안 함.
def _has_content(r: dict) -> bool:
    return any((r.get(k) or "").strip() for k in ("item_code", "item", "spec")) or \
        (r.get("unit_price") or "").strip() not in ("", "0")


def _same_num(k: str, old: str, new: str) -> bool:
    """수량·단가 빈칸 ↔ '0' 은 같은 값 — 이지폼은 칸을 편집하면 빈 숫자칸을 0 으로 보여줌(원래도 빈 수량은 0 표시).
    실측 2026-11-19: 38행(제목줄, 단가 빈칸) 비고만 적었는데 단가가 '0' 으로 읽혀 저장을 멈췄던 일."""
    return k in ("qty", "unit_price") and {(old or "").strip(), (new or "").strip()} <= {"", "0"}


def _rows_same_except(before: list, after: list, row: int, want: str) -> str:
    """바뀐 칸 검사 — 문제 없으면 '', 있으면 무엇이 바뀌었는지."""
    if len(after) < len(before):
        return f"줄 수가 줄었어요({len(before)}→{len(after)})"
    for i, a in enumerate(after):
        bf = before[i] if i < len(before) else {k: "" for k in a}
        for k, v in a.items():
            old = bf.get(k, "")
            if i == row and k == "remark":
                if v != want:
                    return f"{i + 1}행 비고가 '{v}'(으)로 들어갔어요"
                continue
            if v == old:
                continue
            if _same_num(k, old, v):
                continue
            return f"{i + 1}행 {k} 가 '{old}'→'{v}' 로 바뀌었어요"
    return ""


def _row_cells(grid, row: int) -> dict:
    """row(0부터) 줄의 칸 좌표(표 기준) {열이름: (x, y)}. 보이는 칸을 넘으면 표 보기를 내려 마지막 칸에 맞춘다."""
    cells = grid_cells(grid)
    cap = len(cells)
    vp = ef._ef_vpos(grid)
    if row >= cap or not vp or vp[0] != 0:  # 이미 맨 위면 다시 올리지 않음
        _u.SendMessageW(grid, 0x0115, 6, None)  # SB_TOP
        time.sleep(0.08)
    if row < cap:
        rc = cells[row]
    else:
        for _ in range(row - cap + 1):
            _u.SendMessageW(grid, 0x0115, 1, None)  # SB_LINEDOWN — 보기만
            time.sleep(0.05)
        rc = cells[-1]
    return {col: rc[i] for i, col in enumerate(ef.EF_COLS)}


def _read_row(grid, cells: dict) -> "dict | None":
    """한 줄 6칸(품목코드·품목·규격·수량·단가·비고)만 읽기."""
    out = {}
    for col in _PULL_COLS:
        x, y = cells[col]
        v = _cell_text(grid, x, y, 0.4)
        if v is None:
            return None
        out[col] = v
    return out


def _scan_remarks(grid, n: int) -> list:
    """비고 칸만 위에서부터 n 줄 읽기(다른 칸은 안 건드림). 못 읽은 줄은 ''."""
    ref = ef.EF_GRID_REF
    cells = [[(c[0] - ref[0], c[1] - ref[1]) for c in r] for r in ef.EF_CELLS]
    cap = len(cells)
    ci = ef.EF_COLS.index("remark")
    _u.SendMessageW(grid, 0x0115, 6, None)  # SB_TOP
    time.sleep(0.08)
    out = []
    for r in range(max(0, n)):
        if r >= cap:
            _u.SendMessageW(grid, 0x0115, 1, None)  # SB_LINEDOWN — 보기만
            time.sleep(0.05)
        x, y = cells[min(r, cap - 1)][ci]
        v = _cell_text(grid, x, y, 0.3)
        out.append(v or "")
    _u.SendMessageW(grid, 0x0115, 6, None)
    time.sleep(0.05)
    return out


def _remark_cell(grid, row: int):
    """row(0부터) 줄의 비고·품목 칸 좌표(표 기준). 보이는 칸을 넘으면 표 보기를 내려 마지막 칸에 맞춘다."""
    ref = ef.EF_GRID_REF
    cells = [[(c[0] - ref[0], c[1] - ref[1]) for c in r] for r in ef.EF_CELLS]
    cap = len(cells)
    _u.SendMessageW(grid, 0x0115, 6, None)  # SB_TOP
    time.sleep(0.08)
    if row < cap:
        rc = cells[row]
    else:
        for _ in range(row - cap + 1):
            _u.SendMessageW(grid, 0x0115, 1, None)  # SB_LINEDOWN — 보기만
            time.sleep(0.05)
        rc = cells[-1]
    return rc[ef.EF_COLS.index("remark")], rc[ef.EF_COLS.index("item")]


def _stamp_form(main, form, it: dict) -> dict:
    """열린 명세서 1장 — 비고에 주문번호 적고 저장. 결과 {ok, message, row}."""
    nos = [n for n in (it.get("nos") or []) if n]
    text = ", ".join(nos)
    if isinstance(it.get("row"), int) and "item" in it and "remark" in it:
        return _stamp_row_fast(main, form, it, nos, text)
    rows = _read_form(form)
    if any(all(n in (r.get("remark") or "") for n in nos) for r in rows):
        return {"ok": True, "message": "이미 비고에 적혀 있어요", "skipped": True}
    row = it.get("row")
    if isinstance(row, int) and 0 <= row < len(rows):
        base = (rows[row].get("remark") or "").strip()
    else:
        cand = [i for i, r in enumerate(rows) if _has_content(r) and not (r.get("remark") or "").strip()]
        if not cand:
            return {"ok": False, "message": "빈 비고 칸이 없어서 안 적었어요"}
        row, base = cand[0], ""
    want = f"{base} {text}".strip() if base else text
    grid = next(iter(_kids(form, "TAdvStringGrid")), None)
    (rx, ry), (ix, iy) = _remark_cell(grid, row)
    # 그 칸이 맞는 줄인지 — 품목·비고가 읽은 것과 같아야 쓴다
    got_item = _cell_text(grid, ix, iy, 0.5)
    got_rmk = _cell_text(grid, rx, ry, 0.5)
    if got_item is None or got_rmk is None or got_item != (rows[row].get("item") or "") or got_rmk != base:
        return {"ok": False, "message": f"{row + 1}행 칸을 못 맞춰서 안 적었어요"}
    gl, gt, _r, _b = _rect(grid)

    def _at(e):
        l, t, r, b = _rect(e)
        return l - 2 <= gl + rx <= r + 2 and t - 2 <= gt + ry <= b + 2

    edit = next((e for e in _kids(grid, "TAdvInplaceEdit") if _at(e)), None)
    if not edit:
        return {"ok": False, "message": "비고 편집칸이 안 떠서 안 적었어요"}
    _u.SendMessageW(edit, 0x000C, 0, ctypes.c_wchar_p(want))  # WM_SETTEXT
    time.sleep(0.15)
    _click(grid, "품목", ix, iy)  # 같은 줄 다른 칸 = 비고 확정
    time.sleep(0.35)
    if _popups_left(main):
        raise Stop("비고를 적다가 이지폼 창이 떠서 멈췄어요. 저장하지 말고 직접 닫아주세요.")
    after = _read_form(form)
    bad = _rows_same_except(rows, after, row, want)
    if bad:
        # 저장 전 ESC = 변경 버림(실측) → 아무것도 안 바뀐 채 닫힌다
        return {"ok": False, "message": f"비고 말고 다른 칸이 바뀌어서 저장 안 했어요 — {bad}"}
    save = _named(form, "TBitBtn", "저장")
    if not save or not _u.IsWindowEnabled(save):
        return {"ok": False, "message": "이지폼 [저장] 버튼을 못 찾아서 저장 안 했어요"}
    _u.PostMessageW(save, 0x00F5, 0, 0)  # BM_CLICK — Post(뜨는 확인창에 안 막히게)
    ask = _wait(lambda: _popups_left(main), 4.0, 0.05)
    if not ask or len(ask) != 1 or ask[0][1] != "TMessageForm":
        raise Stop("저장을 눌렀는데 예상한 확인창이 안 떠서 멈췄어요. 이지폼을 직접 확인해주세요.")
    h = ask[0][0]
    btns = sorted(_txt(x).replace("&", "") for x in _kids(h, "TButton"))
    yes = _named(h, "TButton", "Yes")
    if btns != ["No", "Yes"] or not yes:
        raise Stop(f"저장 확인창이 예상과 달라서({', '.join(btns)}) 아무것도 안 눌렀어요. 이지폼을 직접 확인해주세요.")
    _u.PostMessageW(yes, 0x00F5, 0, 0)  # '동일한 고유번호… 갱신?' → Yes
    _wait(lambda: not _u.IsWindow(h) or not _shown(h), 3.0, 0.05)
    time.sleep(0.8)
    if _popups_left(main):
        raise Stop("저장 뒤에 이지폼 창이 또 떠서 멈췄어요. 이지폼을 직접 확인해주세요.")
    return {"ok": True, "message": "", "row": row, "remark": want}


def _save_with_yes(main, form) -> dict:
    """[저장] → '동일한 고유번호… 갱신?' Yes. 예상 밖이면 아무것도 안 누르고 Stop."""
    save = _named(form, "TBitBtn", "저장")
    if not save or not _u.IsWindowEnabled(save):
        return {"ok": False, "message": "이지폼 [저장] 버튼을 못 찾아서 저장 안 했어요"}
    _u.PostMessageW(save, 0x00F5, 0, 0)  # BM_CLICK — Post(뜨는 확인창에 안 막히게)
    ask = _wait(lambda: _popups_left(main), 4.0, 0.05)
    if not ask or len(ask) != 1 or ask[0][1] != "TMessageForm":
        raise Stop("저장을 눌렀는데 예상한 확인창이 안 떠서 멈췄어요. 이지폼을 직접 확인해주세요.")
    h = ask[0][0]
    btns = sorted(_txt(x).replace("&", "") for x in _kids(h, "TButton"))
    yes = _named(h, "TButton", "Yes")
    if btns != ["No", "Yes"] or not yes:
        raise Stop(f"저장 확인창이 예상과 달라서({', '.join(btns)}) 아무것도 안 눌렀어요. 이지폼을 직접 확인해주세요.")
    _u.PostMessageW(yes, 0x00F5, 0, 0)
    _wait(lambda: not _u.IsWindow(h) or not _shown(h), 3.0, 0.05)
    time.sleep(0.6)
    if _popups_left(main):
        raise Stop("저장 뒤에 이지폼 창이 또 떠서 멈췄어요. 이지폼을 직접 확인해주세요.")
    return {"ok": True, "message": ""}


def _strip_nos(remark: str, nos: list) -> str:
    """비고 글자에서 주문번호만 빼기(나머지 글자·다른 번호는 그대로)."""
    parts = re.split(r"([\s,]+)", remark or "")
    out = "".join(p for p in parts if p not in nos)
    out = re.sub(r"[\s,]*,[\s,]*,", ",", out)
    return out.strip(" ,	")


def _set_remark(main, grid, row: int, item: str, base: str, want: str) -> "str | None":
    """row 줄 비고를 base → want 로. 전: 그 줄 품목·비고가 웹이 읽은 것과 같아야 / 후: 비고만 바뀌었어야.
    문제 있으면 이유 글자, 없으면 None. (저장은 안 함 — 부르는 쪽이 다 끝나고 한 번)"""
    cells = _row_cells(grid, row)
    before = _read_row(grid, cells)
    if before is None or before.get("item", "") != (item or "") or before.get("remark", "") != base:
        return f"{row + 1}행이 홈페이지에서 본 것과 달라서 안 적었어요"
    rx, ry = cells["remark"]
    ix, iy = cells["item"]
    _click(grid, "비고", rx, ry)
    gl, gt, _r, _b = _rect(grid)

    def _at(e):
        l, t, r, b = _rect(e)
        return l - 2 <= gl + rx <= r + 2 and t - 2 <= gt + ry <= b + 2

    edit = _wait(lambda: next((e for e in _kids(grid, "TAdvInplaceEdit") if _at(e)), None), 1.0, 0.03)
    if not edit:
        return "비고 편집칸이 안 떠서 안 적었어요"
    _u.SendMessageW(edit, 0x000C, 0, ctypes.c_wchar_p(want))  # WM_SETTEXT
    time.sleep(0.12)
    _click(grid, "품목", ix, iy)  # 같은 줄 다른 칸 = 비고 확정
    time.sleep(0.3)
    if _popups_left(main):
        raise Stop("비고를 적다가 이지폼 창이 떠서 멈췄어요. 저장하지 말고 직접 닫아주세요.")
    after = _read_row(grid, _row_cells(grid, row))
    if after is None:
        return "적은 뒤 그 줄을 다시 못 읽어서 저장 안 했어요"
    for k, v in after.items():
        if k == "remark":
            if v != want:
                return f"{row + 1}행 비고가 '{v}'(으)로 들어가서 저장 안 했어요"
        elif v != before.get(k, "") and not _same_num(k, before.get(k, ""), v):
            return f"{row + 1}행 {k} 가 바뀌어서 저장 안 했어요"
    return None


def _stamp_row_fast(main, form, it: dict, nos: list, text: str) -> dict:
    """빠른 길 — 웹이 준 줄(row)·품목(item)·기존 비고(remark)로 그 줄만 확인하고 적는다.
    clear = [{row,item,remark}] — 사람이 범위를 다시 정했을 때 **다른 줄에 있던 같은 번호는 지운다**(옮겨 적기,
    2026-11-20 사용자 지시: 그래야 홈페이지 범위가 맞음). 적기·지우기 다 끝나고 저장 1번. 하나라도 어긋나면 저장 안 함
    (닫을 때 ESC = 변경 버림)."""
    row = it["row"]
    base = (it.get("remark") or "").strip()
    clears = [c for c in (it.get("clear") or []) if isinstance(c, dict) and isinstance(c.get("row"), int) and c["row"] != row]
    has = all(n in base for n in nos)
    if has and not clears:
        return {"ok": True, "message": "이미 비고에 적혀 있어요", "skipped": True}
    want = f"{base} {text}".strip() if base else text
    grid = next(iter(_kids(form, "TAdvStringGrid")), None)
    if not grid:
        return {"ok": False, "message": "명세서 표를 못 찾아서 안 적었어요"}
    # 비고 칸만 훑어서 이미 이 주문번호가 어디든 적혀 있으면 안 적는다.
    # force = 사람이 범위를 다시 정함 → 다른 줄에 번호가 있어도 고른 시작 줄에 적는다.
    n = int(it.get("rowCount") or 0)
    if n > 0 and not it.get("force"):
        rems = _scan_remarks(grid, n)
        if any(all(no in r for no in nos) for r in rems):
            return {"ok": True, "message": "이미 비고에 적혀 있어요", "skipped": True}
    if not has:
        err = _set_remark(main, grid, row, it.get("item") or "", base, want)
        if err:
            return {"ok": False, "message": err}
    moved = []
    for c in clears:
        old = (c.get("remark") or "").strip()
        new = _strip_nos(old, nos)
        if new == old:
            continue
        err = _set_remark(main, grid, c["row"], c.get("item") or "", old, new)
        if err:
            return {"ok": False, "message": f"옛 번호 지우기 — {err}"}
        moved.append(c["row"] + 1)
    res = _save_with_yes(main, form)
    if res.get("ok"):
        res.update(row=row, remark=want if not has else base)
        if moved:
            res["message"] = f"{', '.join(map(str, moved))}행에 있던 번호를 {row + 1}행으로 옮겼어요"
    return res


def _link_form(main, form, it: dict) -> dict:
    """반영 대기(지시서만 연결해 둔 명세서) 한꺼번에 반영 — 열린 명세서 1장을 읽고, 비고에 주문번호를 적고 저장.
    결과 rows = 비고 반영된 줄들(홈페이지는 이걸로 저장). 사용자 2026-12-14.
      · 지시서 1개: '위에서부터 비고가 빈 첫 줄'에 번호(저장 자동반영과 같은 규칙, 이미 있으면 안 건드림)
      · 지시서 여러 개: places=[{row,no}] (사람이 줄을 나눈 것) — expect(그때 읽은 표)와 지금 표가 같을 때만 적음"""
    import easyform_autosync as A
    rows = _read_form(form)
    nos = [str(n) for n in (it.get("nos") or []) if n]
    places = []
    for p in (it.get("places") or []):
        try:
            places.append((int(p.get("row")), str(p.get("no"))))
        except (TypeError, ValueError, AttributeError):
            pass
    if places:
        exp = it.get("expect")
        if isinstance(exp, list):
            def sig(r):
                return tuple((r.get(k) or "").strip() for k in ("item_code", "item", "spec", "qty", "unit_price"))
            if [sig(r) for r in exp] != [sig(r) for r in rows]:
                return {"ok": False, "rows": rows,
                        "message": "줄을 나눈 뒤에 이지폼 명세서가 바뀌어서 비고엔 안 적었어요"}
        res, edits, _row = A._plan_places(rows, places)
    elif len(nos) == 1:
        res, edits, _row = A._plan(rows, nos, True, None)
    elif nos:
        res, edits, _row = A._plan(rows, nos, False, None)
    else:
        return {"ok": False, "rows": rows, "message": "적을 주문번호가 없어요"}
    if edits:
        r2 = A._apply(main, form, edits)
        if r2.get("ok"):
            A._commit_rows(rows, edits)
        res = r2
    res = dict(res)
    res["rows"] = rows
    return res


def _locked_items(items, progress):
    """명세서 한 건씩 — 그 건을 열고·읽고(적고)·닫는 동안만 화면 가림 + 마우스·키보드 잠금(사용자 2026-11-24).
    건과 건 사이(일시정지·정지 확인)는 풀려 있다(풀기는 0.5초 늦춰 연달아 할 때 깜빡이지 않게 — easyform_push._lock_*)."""
    import easyform_push as P
    with _LOCK:
        stamp = _JOB.get("phase") == "stamp"  # find 는 읽기만 → '읽는 중' 문구
    P._lock_text(P.T_STAMP if stamp else P.T_READ, ef.EF_SUB_NOESC)  # 일괄은 ESC 정지 없음(실수 방지)
    for x in items:
        _pause_point(progress)
        if _aborted():
            raise Stop("정지했어요.")
        P._lock_on()
        try:
            yield x
        finally:
            P._lock_off()


def _open_listed(main, idx: int, date: str, want_total: str):
    """목록('기간으로 조회')에서 idx 번째 명세서를 열어 그 창을 돌려준다. 발행일·합계가 맞는지는 부르는 쪽이 본다."""
    _close_open_forms(main)
    _assert_clean(main)
    lst = _open_list(main)
    _sheet, grid = _ensure_period_tab(lst)
    _assert_clean(main)
    if not grid:
        raise Stop("목록 창의 '기간으로 조회' 표를 못 찾았어요.")
    _u.SendMessageW(grid, 0x0115, 6, None)
    time.sleep(0.15)
    _click(grid, "목록 표", 200, 30)
    time.sleep(0.25)
    _key(grid, 0x24)
    for _ in range(80):
        _key(grid, 0x21)
    time.sleep(0.3)
    for _ in range(int(idx or 0)):
        _key(grid, 0x28)
        time.sleep(0.012)
    time.sleep(0.3)
    _assert_clean(main)
    before = _forms(main)
    _key(grid, 0x0D)
    form = _new_form(main, before)
    if not form:
        raise Stop(f"{date} 명세서가 안 열려서 멈췄어요.")
    _wait(lambda: _digits(_form_header(form, want_total)[1]) == _digits(want_total), 2.5, 0.05)
    return form


def _esc_close(main, form) -> None:
    """저장했으면 그냥 닫힘, 저장 안 했으면 ESC = 변경 버림(실측). 확인창이 떠 있으면 아무것도 안 누름(OK 안내창만 치움).
    ESC 는 **우리가 연 창(form)에만** — 사람이 열어 둔 명세서엔 절대 안 보냄."""
    if not _gone(form) and not _popups_left(main):
        fgrid = next(iter(_kids(form, "TAdvStringGrid")), None)
        target = next(iter(_kids(fgrid, "TAdvInplaceEdit")), None) if fgrid else None
        _key(target or fgrid or form, 0x1B)
        if not _wait(lambda: _gone(form), 2.0, 0.05) and fgrid and not _popups(main):
            _key(fgrid, 0x1B)
            _wait(lambda: _gone(form), 2.5, 0.05)


def _stamp_items(items: list, progress, on_result) -> None:
    """items: [{key, biz, idx, date, total, nos:[주문번호], row?}] — 목록에서 그 명세서를 열어 비고에 적고 저장."""
    mains = {m["biz"]: m for m in _mains()}
    for n, it in enumerate(_locked_items(items, progress)):
        _pause_point(progress)
        if _aborted():
            raise Stop("정지했어요.")
        m = mains.get(it.get("biz"))
        res = {"key": it.get("key"), "ok": False}
        if not m:
            res["message"] = "이지폼이 꺼져 있어요."
            on_result(res)
            continue
        main = m["hwnd"]
        progress(f"이지폼 비고에 주문번호 적는 중 {n + 1}/{len(items)} · {it.get('date', '')} {it.get('client', '')}")
        want_total = str(it.get("total") or "")
        form = _open_listed(main, it.get("idx"), it.get("date", ""), want_total)
        date, tot = _form_header(form, want_total)
        try:
            if date != it.get("date") or _digits(tot) != _digits(want_total):
                res["message"] = f"목록이 바뀌어서 다른 명세서({date} {tot}원)가 열렸어요 — 안 적었어요"
            elif it.get("mode") == "link":
                res.update(_link_form(main, form, it))
            else:
                res.update(_stamp_form(main, form, it))
        finally:
            _esc_close(main, form)
        logging.info("이지폼 비고 적기 %s: %s", it.get("key"), res)
        on_result(res)


# 비고 확인용으로 읽는 칸 — 품목코드(표 끝 판단)·품목·규격(내용 있는 줄 판단)·비고. 단가·수량은 안 읽음.
_FIND_COLS = ("item_code", "item", "spec", "remark")


def _nos_found(rows: list, nos: list) -> bool:
    got = set()
    for r in rows:
        got.update(ef._EF_ORDER_NO_RE.findall(r.get("remark") or ""))
    return all(n in got for n in nos)


def _find_items(items: list, progress, on_result) -> None:
    """반영 대기 — 같은 날 같은 거래처 명세서가 여럿(또는 합계가 바뀜)일 때 어느 것인지 **비고 주문번호로** 확인.
    items: [{key, biz, nos, cands:[{idx, date, total}]}]. 후보를 하나씩 열어 비고 칸만 위에서부터 보다가
    주문번호가 다 나오면 그 즉시 그 명세서로 확정(표 전체를 안 돎). 읽기만 — 이지폼엔 아무것도 안 씀(ESC 로 닫음).
    결과 {key, ok, idx}  (사용자 2026-12-15: [아니오] 때 비고에 번호를 미리 적어 두고 나중엔 그걸로 찾기)"""
    mains = {m["biz"]: m for m in _mains()}
    for n, it in enumerate(_locked_items(items, progress)):
        res = {"key": it.get("key"), "ok": False}
        m = mains.get(it.get("biz"))
        nos = [str(x) for x in (it.get("nos") or []) if x]
        cands = [c for c in (it.get("cands") or []) if isinstance(c, dict)][:20]
        if not m or not nos or not cands:
            res["message"] = "이지폼이 꺼져 있어요." if not m else "찾을 명세서가 없어요"
            on_result(res)
            continue
        main = m["hwnd"]
        for k, c in enumerate(cands):
            _pause_point(progress)
            if _aborted():
                raise Stop("정지했어요.")
            progress(f"비고 주문번호로 명세서 찾는 중 {n + 1}/{len(items)} · 후보 {k + 1}/{len(cands)}")
            want_total = str(c.get("total") or "")
            form = _open_listed(main, c.get("idx"), c.get("date", ""), want_total)
            try:
                date, tot = _form_header(form, want_total)
                if date != c.get("date") or _digits(tot) != _digits(want_total):
                    continue
                rows = _read_form(form, cols=_FIND_COLS, until=lambda rs: _nos_found(rs, nos))
                if _nos_found(rows, nos):
                    res.update(ok=True, idx=c.get("idx"), message="")
                    break
            finally:
                _esc_close(main, form)
        if not res["ok"]:
            res["message"] = f"후보 {len(cands)}건 중 비고에 {', '.join(nos)} 가 적힌 명세서가 없어요"
        logging.info("이지폼 비고로 찾기 %s: %s", it.get("key"), res)
        on_result(res)


# ── 작업 상태 + HTTP 핸들러 ────────────────────────────────────────────────────
def _run(phase: str, jid: int, body: dict) -> None:
    def progress(msg: str):
        with _LOCK:
            if _JOB["id"] == jid:
                _JOB["progress"] = msg

    def on_result(r: dict):
        with _LOCK:
            if _JOB["id"] == jid:
                _JOB["results"].append(r)

    ok, msg = True, ""
    _ABORT.clear()
    try:
        ef._EF_ABORT.clear()
    except Exception:
        pass
    with _LOCK:
        home = _JOB.get("home")
    watch_stop = threading.Event()
    # 이지폼에서 열기·적용(확인)·직접 고르고 작성 = 이지폼을 앞으로 띄우거나 사람이 이지폼을 만지는 게 목적 → '앞에 나오면 내리기' 감시 안 함
    if phase not in ("open_show", "push_confirm", "open_quick", "manual_fill"):
        threading.Thread(target=_watch_front, args=(watch_stop, home), daemon=True).start()
    _PAUSE.clear()
    try:
        if phase == "export":
            year = int(body.get("year") or time.localtime().tm_year)
            ms = _mains()
            if not ms:
                raise Stop("켜져 있는 이지폼이 없어요.")
            lists = []
            # from/to('YYYY.MM.DD') = 그 기간만(반영 대기 한꺼번에 반영 — 연말·연초가 섞여도, 목록이 짧아 빠름)
            period = (str(body["from"]), str(body["to"])) if body.get("from") and body.get("to") else None
            for m in ms:
                _pause_point(progress)
                rows = _export_one(m, year, progress, period=period)
                lists.append({"biz": m["biz"], "name": m["name"], "rows": rows})
                _LAST_LISTS[m["biz"]] = rows
                with _LOCK:
                    if _JOB["id"] == jid:
                        _JOB["lists"] = list(lists)
            msg = " · ".join(f"{x['name']} {len(x['rows'])}건" for x in lists)
        elif phase == "stamp":
            items = [x for x in (body.get("items") or []) if isinstance(x, dict)][:100]
            _stamp_items(items, progress, on_result)
            msg = "비고 적기를 마쳤어요."
        elif phase == "find":
            items = [x for x in (body.get("items") or []) if isinstance(x, dict)][:100]
            _find_items(items, progress, on_result)
            msg = "비고로 찾기를 마쳤어요."
        elif phase in ("push_read", "push_apply", "new_fill", "open_show", "push_confirm", "open_quick", "manual_fill"):
            # 홈페이지 수정 → 이지폼 기존 명세서 반영(easyform_push). 저장은 push_apply 의 검증 통과 때만.
            import easyform_push
            msg = easyform_push.run(phase, body, progress, on_result)
        else:
            items = [x for x in (body.get("items") or []) if isinstance(x, dict)][:300]
            _read_items(items, progress, on_result, keep_order=bool(body.get("keepOrder")))
            msg = "읽기를 마쳤어요."
    except Stop as e:
        ok, msg = False, str(e)
        logging.warning("이지폼 작업 %s 멈춤: %s", phase, msg)
    except Exception as e:  # noqa: BLE001
        logging.exception("이지폼 일괄 %s 실패", phase)
        ok, msg = False, f"오류: {e}"
    finally:
        watch_stop.set()
        try:
            import easyform_push
            easyform_push._lock_release_all()  # 남은 칸 잠금·가림이 있으면 횟수 상관없이 전부 풂
        except Exception:  # noqa: BLE001
            logging.exception("이지폼 잠금 풀기 실패")
        with _LOCK:
            if _JOB["id"] == jid:
                _JOB.update(state="done" if ok else "error", message=msg)
        logging.info("이지폼 일괄 %s %s — %s", phase, "완료" if ok else "멈춤", msg)


def handle_start(body: "dict | None") -> "tuple[int, dict]":
    """POST /easyform/bulk {phase:'export'|'read', year?, items?}"""
    if not ef.EASYFORM_AVAILABLE:
        return 200, {"started": False, "message": "이 PC 에서는 이지폼 자동화를 쓸 수 없어요."}
    body = body if isinstance(body, dict) else {}
    phase = body.get("phase") if body.get("phase") in ("read", "stamp", "find", "push_read", "push_apply", "new_fill", "open_show",
                                                       "push_confirm", "open_quick", "manual_fill") else "export"
    with _LOCK:
        if _JOB["state"] == "running":
            return 200, {"started": False, "message": "이미 이지폼 작업이 진행 중이에요."}
        _JOB["id"] += 1
        jid = _JOB["id"]
        try:
            home = _u.GetForegroundWindow()  # 웹 버튼 누른 순간 앞 창 = 홈페이지 브라우저
        except Exception:
            home = None
        _JOB.update(state="running", phase=phase, message="", progress="", lists=[], results=[], at=time.time(),
                    home=home, paused=False)
    threading.Thread(target=_run, args=(phase, jid, body), daemon=True).start()
    return 200, {"started": True, "id": jid}


def handle_status(jid: int) -> dict:
    """GET /easyform/bulk?id=N — 진행/결과. results 는 읽은 순서대로 계속 늘어난다."""
    with _LOCK:
        if jid != _JOB["id"]:
            return {"state": "gone"}
        return {"state": _JOB["state"], "phase": _JOB["phase"], "message": _JOB["message"],
                "progress": _JOB["progress"], "lists": list(_JOB["lists"]),
                "results": list(_JOB["results"]), "paused": bool(_JOB.get("paused"))}


def handle_pause(jid: int, on: bool) -> dict:
    """POST /easyform/bulk/pause?id=N&on=1|0 — 일시정지/계속."""
    with _LOCK:
        live = jid == _JOB["id"] and _JOB["state"] == "running"
    if live:
        (_PAUSE.set if on else _PAUSE.clear)()
    return {"ok": True, "paused": on and live}


def handle_cancel(jid: int) -> dict:
    """POST /easyform/bulk/cancel — [정지]. 지금 하던 명세서까지만 닫고 멈춘다."""
    with _LOCK:
        live = jid == _JOB["id"] and _JOB["state"] == "running"
    if live:
        _ABORT.set()
        _PAUSE.clear()
    return {"ok": True}
