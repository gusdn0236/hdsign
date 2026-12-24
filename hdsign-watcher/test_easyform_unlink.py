"""연동을 푼 지시서 번호를 비고에서 지우기 — 이지폼 없이 계획만 시험.  python test_easyform_unlink.py"""
import easyform_autosync as a

A, B, C = "261224-01", "261224-02", "261224-03"


def rows(*remarks):
    return [dict(item_code="", item=f"품목{i}", spec="", qty="1", unit_price="1000", remark=r) for i, r in enumerate(remarks)]


bad = 0


def check(name, got, want):
    global bad
    bad += got != want
    print("OK  " if got == want else "FAIL", name, "" if got == want else f"{got} != {want}")


def after(rs, res):
    out = [r["remark"] for r in rs]
    for i, _item, old, new in res[1]:
        assert out[i].strip() == old
        out[i] = new
    return out


def one(rs, nos, move=False):
    return a._plan(rs, nos, move, None)


rs = rows(A, "", "")
check("바꾸기: 같은 칸에 새 번호", after(rs, a._with_drop(rs, [A], lambda x: one(x, [B]))), [B, "", ""])
rs = rows(f"{A}, {B}", "메모", "")
check("합친 것에서 하나 빼기", after(rs, a._with_drop(rs, [A], lambda x: one(x, [B], True))), [B, "메모", ""])
rs = rows(f"급함 {A}", "", A)
check("해제만: 메모는 남김", after(rs, a._with_drop(rs, [A], lambda x: ({"ok": True}, [], None))), ["급함", "", ""])
rs = rows(A, "", B, "")
check("줄 나누기와 같이", after(rs, a._with_drop(rs, [A], lambda x: a._plan_places(x, [(0, B), (2, C)]))), [B, "", C, ""])
rs = rows(A, "", "")
check("연결만(차례로)", after(rs, a._with_drop(rs, [A], lambda x: a._plan_seq(x, [B, C]))), [B, C, ""])
rs = rows("", "")
res = a._with_drop(rs, [A], lambda x: ({"ok": True}, [], None))
check("이미 지워져 있으면 안 건드림", (res[0]["ok"], res[1]), (True, []))
rs = rows("메모 ,  둘", A)
check("상관없는 비고는 그대로", after(rs, a._with_drop(rs, [A], lambda x: ({"ok": True}, [], None))), ["메모 ,  둘", ""])
raise SystemExit(bad)
