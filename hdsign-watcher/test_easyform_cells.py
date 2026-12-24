"""칸 폭이 달라도 제 칸을 읽는지 — 가짜 이지폼 표로 시험(이지폼 필요 없음).  python test_easyform_cells.py"""
import easyform as ef
import easyform_bulk as b

COLS = ef.EF_COLS
b.time.sleep = lambda s: None
ROWS = [("", "(홍익약국)", "", "", ""), ("스텐", "HONGIK", "H:210", "14", "140,000"), ("IT", "미니3S", "0.48W", "205", ""),
        ("유니온", "300W", "", "1", "37,000"), ("스텐3T", "포리싱", "3873*343", "1", "480,000")] + [
        ("갈바", f"품목{i}", f"H:{i}", str(i), f"{i},500") for i in range(6, 22)]


class Grid:
    """edges = 칸 경계(표 왼쪽 기준) 10개. 편집칸은 누른 칸 크기 그대로 뜬다."""
    def __init__(self, edges, rows, broken=False):
        self.e, self.rows, self.top, self.cell, self.broken = edges, rows, 0, None, broken

    def click(self, _g, _w, x, y):
        c = next((i for i in range(9) if self.e[i] <= x < self.e[i + 1]), None)
        r = round((y - 33) / 20.8)
        self.cell = (r, c) if c is not None and self.top + r <= len(self.rows) else None

    def rect(self, h):
        if h == 1:
            return 8, 267, 703, 506
        r, c = self.cell
        t = 267 + 33 + r * 20.8 - 10
        return 8 + self.e[c], t, 8 + self.e[c + 1] - 1, t + 20

    def text(self, _h):
        r, c = self.cell
        i = self.top + r
        if i >= len(self.rows):
            return ""
        code, item, spec, qty, price = self.rows[i]
        v = {"item_code": code, "item": item, "spec": spec, "qty": qty, "unit_price": price}.get(COLS[c], "")
        return price if self.broken and COLS[c] == "qty" else v

    def send(self, _h, msg, how, _l):
        last = max(0, len(self.rows) + 1 - 10)
        self.top = 0 if how == 6 else min(last, self.top + 1)

    def install(self):
        b._FIT.clear()
        b._click, b._rect, b._txt = self.click, self.rect, self.text
        b._kids = lambda p, k=None, *a: [1] if k == "TAdvStringGrid" else [2] if self.cell else []
        b._aborted = lambda: False
        ef._ef_vpos = lambda g: (self.top, max(0, len(self.rows) + 1 - 10))
        b._u = type("U", (), {"SendMessageW": staticmethod(self.send), "GetWindowLongW": staticmethod(lambda h, i: 0)})


def got(rows):
    return [tuple(r[c] for c in ("item_code", "item", "spec", "qty", "unit_price")) for r in rows]


NORMAL = [0, 38, 113, 270, 342, 391, 450, 520, 595, 678]
CASES = {
    "보통 폭": NORMAL,
    "건화처럼 규격 끝 315(324 이상만 수량 칸)": [0, 38, 113, 255, 316, 360, 440, 520, 595, 678],
    "디온에이처럼 수량 끝 369": [0, 38, 113, 262, 325, 369, 440, 520, 595, 678],
    "오른쪽으로 넓음": [0, 38, 113, 320, 392, 441, 500, 560, 610, 678],
    "아주 좁은 수량": [0, 30, 100, 230, 280, 305, 380, 470, 560, 678],
}
bad = 0


def check(name, ok, extra=""):
    global bad
    bad += not ok
    print("OK  " if ok else "FAIL", name, extra)


for rows in (ROWS[:5], ROWS):
    for name, edges in CASES.items():
        Grid(edges, rows).install()
        check(f"{len(rows)}줄 {name}", got(b._read_form(0)) == rows)
        g = Grid(edges, rows)
        g.install()
        fixed = [[(c[0] - 8, c[1] - 267) for c in r] for r in ef.EF_CELLS]
        real, b.grid_cells = b.grid_cells, lambda *_a, **_k: fixed
        old = got(b._read_form_once(1))
        b.grid_cells = real
        print("       (옛 방식이면)", "맞음" if old == rows else f"{sum(a != c for a, c in zip(old, rows))}줄 틀림")
Grid(NORMAL, ROWS, broken=True).install()
try:
    b._read_form(0)
    check("밀려 읽히면 멈춤", False)
except b.Stop as e:
    check("밀려 읽히면 멈춤", True, str(e))
Grid(NORMAL, []).install()
check("빈 표", b._read_form(0) == [])
import easyform_push as p
g = Grid(CASES["아주 좁은 수량"], ROWS)
g.install()
p.ctypes = type("C", (), {"windll": type("D", (), {"user32": b._u})})  # 스크롤도 가짜 표로
check("쓰기 쪽 읽기", got(p._read_all(0))[:len(ROWS)] == ROWS)
# 새로작성 — 칸을 재지 않고 기준 위치로: 수량·단가 칸에 편집칸이 안 떠도 멈추지 않고, 수량=단가인 줄도 그대로 읽는다
same = [("갈바", "품목", "H:1", "5000", "5000")]
Grid(NORMAL, same).install()
with b.base_cells(0):
    check("새로작성: 수량=단가 줄 안 멈춤", got(p._read_all(0))[:1] == same)
g = Grid(NORMAL, [])
g.install()
real_click = g.click
b._click = lambda _g, w, x, y: real_click(_g, w, x, y) if x < 270 else setattr(g, "cell", None)
g.rows = [("", "", "", "", "")]
try:
    p._read_all(0)
    check("재기는 멈춤(비교용)", False)
except b.Stop:
    check("재기는 멈춤(비교용)", True)
with b.base_cells(0):
    check("새로작성: 칸이 안 떠도 빈 표로 읽음", not any(any(r) for r in got(p._read_all(0))))
check("끝나면 다시 재기", not b._BASE_GRIDS)
raise SystemExit(bad)
