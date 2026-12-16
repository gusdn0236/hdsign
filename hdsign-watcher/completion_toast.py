"""작업 완료 팝업 — 카톡 알림처럼 모니터 오른쪽 아래에 잠깐 떴다 사라지는 카드.

ToastManager(root).show(worker, company, on_click) — 반드시 Tk 를 만든 스레드(메인)에서 호출.
여러 개가 한꺼번에 오면 아래에서 위로 쌓이고, 마우스를 올리면 사라지지 않고 기다린다.
포커스를 뺏지 않는다(작업하던 창에 타이핑 계속 가능).
"""
from __future__ import annotations

import ctypes
import tkinter as tk

FONT = "맑은 고딕"
W, H = 340, 92
MARGIN = 14
GAP = 8
HOLD_MS = 4000          # 떠 있는 시간(카톡 PC 알림 체감 3~5초에 맞춤, 사용자 2026-12-15)
FADE_IN_MS = 160
FADE_OUT_MS = 320
MAX_VISIBLE = 4

# 이름마다 같은 색(카톡 기본 프로필처럼 부드러운 색)
_AVATAR_COLORS = ["#7aa7e8", "#f2a65a", "#8bc58b", "#e88aa6", "#a58be8", "#5ec2c2", "#e8c35a", "#9aa5b1"]


def _work_area():
    """주 모니터 작업영역(작업표시줄 뺀 곳) (l, t, r, b)."""
    try:
        from ctypes import wintypes
        r = wintypes.RECT()
        if ctypes.windll.user32.SystemParametersInfoW(0x0030, 0, ctypes.byref(r), 0):  # SPI_GETWORKAREA
            return r.left, r.top, r.right, r.bottom
    except Exception:
        pass
    return None


def _no_activate(win: tk.Toplevel):
    """포커스 안 뺏기 + 작업표시줄에 안 나오기 + (윈11) 둥근 모서리."""
    try:
        win.update_idletasks()
        hwnd = int(win.wm_frame(), 16)
        u32 = ctypes.windll.user32
        u32.GetWindowLongW.restype = ctypes.c_long
        ex = u32.GetWindowLongW(hwnd, -20)
        u32.SetWindowLongW(hwnd, -20, ex | 0x08000000 | 0x00000080 | 0x00000008)  # NOACTIVATE|TOOLWINDOW|TOPMOST
        pref = ctypes.c_int(2)  # DWMWCP_ROUND
        ctypes.windll.dwmapi.DwmSetWindowAttribute(hwnd, 33, ctypes.byref(pref), ctypes.sizeof(pref))
    except Exception:
        pass


class ToastManager:
    def __init__(self, root: tk.Misc):
        self.root = root
        self.active: list[tk.Toplevel] = []
        self._logo_img = None
        self._logo_tried = False

    def _logo(self):
        """HD 아이콘(hdsign_worksheet.ico 의 192px)을 16px 로 — 카톡 알림의 앱 아이콘 자리."""
        if self._logo_tried:
            return self._logo_img
        self._logo_tried = True
        try:
            import sys
            from pathlib import Path
            from PIL import Image, ImageTk
            base = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
            im = Image.open(base / "hdsign_worksheet.ico")
            try:
                im.size = max(im.info.get("sizes") or [im.size])
            except Exception:
                pass
            im = im.convert("RGBA").resize((16, 16), Image.LANCZOS)
            self._logo_img = ImageTk.PhotoImage(im, master=self.root)
        except Exception:
            self._logo_img = None
        return self._logo_img

    # ── 공개 ──
    def show(self, worker: str, company: str, on_click=None, message: str | None = None, kind: str = "done",
             action_text: str | None = None, on_action=None, sticky: bool = False, on_preview=None,
             on_dismiss=None):
        """kind: done(작업 완료)·undo(완료 취소)·print(인쇄 요청)·watch(웹에서 신청한 부서 완료)·info(그냥 알림).
        action_text/on_action: 오른쪽 아래 버튼(예: [인쇄하기]). sticky: 누가 닫을 때까지 안 사라짐.
        돌려주는 창은 close(win) 로 밖에서 닫을 수 있다(다른 PC 가 인쇄하면 닫기용)."""
        if len(self.active) >= MAX_VISIBLE:
            # 꽉 차면 안 붙잡는(=sticky 아닌) 것부터 밀어냄
            victim = next((w for w in self.active if not getattr(w, "_sticky", False)), self.active[0])
            self._close(victim, fast=True)
        win = self._build(worker, company, on_click, message, kind, action_text, on_action, on_preview, on_dismiss)
        win._sticky = sticky
        self.active.append(win)
        self._layout()
        _no_activate(win)
        win.deiconify()
        try:
            # SWP_NOMOVE|NOSIZE|NOACTIVATE|SHOWWINDOW, HWND_TOPMOST
            ctypes.windll.user32.SetWindowPos(int(win.wm_frame(), 16), -1, 0, 0, 0, 0, 0x0002 | 0x0001 | 0x0010 | 0x0040)
        except Exception:
            pass
        self._fade(win, 0.0, 1.0, FADE_IN_MS, (lambda: None) if sticky else (lambda: self._schedule_hide(win)))
        return win

    def close(self, win):
        try:
            if win is not None and win in self.active:
                self._close(win)
        except Exception:
            pass

    def set_action(self, win, text: str, enabled: bool = True):
        """버튼 글자 바꾸기(예: '인쇄 중…')."""
        try:
            b = getattr(win, "_action_btn", None)
            if b is not None:
                b.config(text=text, state="normal" if enabled else "disabled",
                         cursor="hand2" if enabled else "arrow")
                win._action_enabled = enabled
        except Exception:
            pass

    # ── 화면 ──
    def _build(self, worker: str, company: str, on_click, message, kind: str = "done",
               action_text: str | None = None, on_action=None, on_preview=None, on_dismiss=None):
        bg, line = "#ffffff", "#e3e3e6"
        win = tk.Toplevel(self.root)
        win.withdraw()
        win.overrideredirect(True)
        win.attributes("-topmost", True)
        win.attributes("-alpha", 0.0)
        win.configure(bg=line)
        win._hd_toast = True  # 워처 '열린 대화창' 판정에서 빼기용

        card = tk.Frame(win, bg=bg)
        card.place(x=1, y=1, width=W - 2, height=H - 2)

        # 맨 위 작은 줄: 앱 이름 · 지금
        top = tk.Frame(card, bg=bg)
        top.place(x=14, y=9, width=W - 30, height=16)
        logo = self._logo()
        if logo is not None:
            tk.Label(top, image=logo, bg=bg, bd=0).pack(side="left")
        else:
            tk.Label(top, text="●", bg=bg, fg="#16a34a", font=(FONT, 7)).pack(side="left")
        undo = kind == "undo"
        head, head_fg, head_bold = {
            "undo": (" HD사인 완료 취소", "#ea580c", True),
            "print": (" HD사인 인쇄 요청", "#2563eb", True),
            "watch": (" 🔔 요청하신 완료 알림", "#b45309", True),
            "info": (" HD사인", "#8b8b93", False),
        }.get(kind, (" HD사인 작업 완료", "#8b8b93", False))
        tk.Label(top, text=head, bg=bg, fg=head_fg, font=(FONT, 8, "bold" if head_bold else "normal")).pack(side="left")
        close = tk.Label(top, text="✕", bg=bg, fg="#b4b4bb", font=(FONT, 8), cursor="hand2")
        close.pack(side="right")
        tk.Label(top, text="지금", bg=bg, fg="#b4b4bb", font=(FONT, 8)).pack(side="right", padx=(0, 8))
        win._dismiss_lbl = None

        # 프로필 동그라미(이름 첫 글자)
        name = (worker or "?").strip() or "?"
        color = _AVATAR_COLORS[sum(map(ord, name)) % len(_AVATAR_COLORS)]
        av = tk.Canvas(card, width=44, height=44, bg=bg, highlightthickness=0, bd=0)
        av.place(x=14, y=33)
        if kind == "print":
            color = "#2563eb"
        elif kind == "watch":
            color = "#f59e0b"
        icon = {"print": "🖨", "watch": "🔔"}.get(kind)
        av.create_oval(1, 1, 43, 43, fill=color, outline=color)
        av.create_text(22, 22, text=icon or name[0], fill="white",
                       font=(FONT, 13 if icon else 14, "bold"))

        text_w = W - 90 - (86 if (action_text or on_preview) else 0)
        tk.Label(card, text=name, bg=bg, fg="#18181b", font=(FONT, 10, "bold"), anchor="w").place(
            x=68, y=32, width=text_w, height=22)
        msg = message or f"'{company or '거래처 미상'}' 완료했습니다"
        tk.Label(card, text=msg, bg=bg, fg="#52525b", font=(FONT, 9), anchor="w").place(
            x=68, y=55, width=text_w, height=20)

        win._action_btn = None
        win._action_enabled = True
        if action_text:
            btn = tk.Label(card, text=action_text, bg="#2563eb", fg="white", font=(FONT, 9, "bold"),
                           cursor="hand2", padx=10, pady=6)
            # 미리보기도 있으면 [인쇄하기] 위·[미리보기] 아래로 나눠 씀
            if on_preview:
                btn.place(x=W - 2 - 14 - 80, y=31, width=80, height=28)
            else:
                btn.place(x=W - 2 - 14 - 80, y=40, width=80, height=32)

            def act(_e=None):
                if not win._action_enabled:
                    return "break"
                if on_action:
                    try:
                        on_action(win)
                    except Exception:
                        pass
                return "break"
            btn.bind("<Button-1>", act)
            btn.bind("<Enter>", lambda _e: win._action_enabled and btn.config(bg="#1d4ed8"))
            btn.bind("<Leave>", lambda _e: win._action_enabled and btn.config(bg="#2563eb"))
            win._action_btn = btn
        win._preview_btn = None
        if on_preview:
            pv = tk.Label(card, text="미리보기", bg="#eff6ff", fg="#2563eb", font=(FONT, 8 if action_text else 9, "bold"),
                          cursor="hand2")
            if action_text:
                pv.place(x=W - 2 - 14 - 80, y=62, width=80, height=22)
            else:
                pv.place(x=W - 2 - 14 - 80, y=40, width=80, height=32)

            def prev(_e=None):
                win._hover = True  # 미리보기 보는 동안 안 사라지게 잠깐 붙잡음
                try:
                    on_preview()
                except Exception:
                    pass
                win._hover = False
                if not win._sticky:
                    self._schedule_hide(win, HOLD_MS)
                return "break"
            pv.bind("<Button-1>", prev)
            pv.bind("<Enter>", lambda _e: pv.config(bg="#dbeafe"))
            pv.bind("<Leave>", lambda _e: pv.config(bg="#eff6ff"))
            win._preview_btn = pv

        def click(_e=None):
            if not win._sticky or kind == "watch":  # 인쇄 요청 팝업은 본문 눌러 미리보기 봐도 그대로(버튼 눌러야 닫힘)
                self._close(win, fast=True)
            if on_click:
                try:
                    on_click()
                except Exception:
                    pass

        def bind_all(w):
            if w is close or w is win._action_btn or w is win._preview_btn or w is win._dismiss_lbl:
                return
            w.bind("<Button-1>", click)
            w.configure(cursor="hand2")
            for c in w.winfo_children():
                bind_all(c)

        bind_all(card)
        if on_dismiss:
            # 우클릭 → [요청 삭제하기](사용자 2026-12-15) — 모든 PC 에서 사라지고 요청자에겐 '거절'
            menu = tk.Menu(win, tearoff=0, font=(FONT, 9))
            menu.add_command(label="요청 삭제하기", command=lambda: on_dismiss())

            def _ctx(e):
                try:
                    menu.tk_popup(e.x_root, e.y_root)
                finally:
                    menu.grab_release()
                return "break"

            def bind_ctx(w):
                w.bind("<Button-3>", _ctx)
                for c in w.winfo_children():
                    bind_ctx(c)
            bind_ctx(card)
        close.bind("<Button-1>", lambda _e: self._close(win, fast=True))
        # 마우스 올리면 안 사라지고 기다림
        win.bind("<Enter>", lambda _e: setattr(win, "_hover", True))
        win.bind("<Leave>", lambda _e: (setattr(win, "_hover", False),
                                        None if win._sticky else self._schedule_hide(win, 1200)))
        win._sticky = False
        win._hover = False
        win._closing = False
        win._after = None
        return win

    def _layout(self):
        wa = _work_area()
        if wa:
            right, bottom = wa[2], wa[3]
        else:
            right, bottom = self.root.winfo_screenwidth(), self.root.winfo_screenheight() - 48
        x = right - W - MARGIN
        y = bottom - MARGIN - H
        for win in reversed(self.active):  # 최신이 맨 아래
            try:
                win.geometry(f"{W}x{H}+{x}+{y}")
            except Exception:
                pass
            y -= H + GAP

    # ── 사라지기 ──
    def _schedule_hide(self, win, ms: int = HOLD_MS):
        if win._closing:
            return
        if win._after:
            try:
                win.after_cancel(win._after)
            except Exception:
                pass

        def tick():
            if win._hover:
                win._after = win.after(400, tick)
            else:
                self._close(win)
        try:
            win._after = win.after(ms, tick)
        except Exception:
            pass

    def _close(self, win, fast: bool = False):
        if win._closing:
            return
        win._closing = True

        def done():
            if win in self.active:
                self.active.remove(win)
            try:
                win.destroy()
            except Exception:
                pass
            self._layout()
        if fast:
            done()
        else:
            self._fade(win, 1.0, 0.0, FADE_OUT_MS, done)

    def _fade(self, win, a, b, ms, then=None):
        steps = max(1, ms // 16)

        def step(i=1):
            try:
                if not win.winfo_exists():
                    return
                win.attributes("-alpha", a + (b - a) * i / steps)
            except Exception:
                return
            if i < steps:
                win.after(16, lambda: step(i + 1))
            elif then:
                then()
        step()


if __name__ == "__main__":
    # 예시 띄우기: python completion_toast.py
    import webbrowser
    root = tk.Tk()
    root.withdraw()
    tm = ToastManager(root)
    url = "https://hdsigncraft.com/admin/work-status"
    root.after(200, lambda: tm.show("김현우", "디온에이", lambda: webbrowser.open(url)))
    root.after(1400, lambda: tm.show("정숙자", "올리브영 강남점", lambda: webbrowser.open(url)))
    root.after(9000, root.destroy)
    root.mainloop()
