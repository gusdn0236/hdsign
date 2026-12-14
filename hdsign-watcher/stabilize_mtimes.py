"""빌드 산출물 파일 날짜 고정 — 내용이 지난 빌드와 같은 파일은 지난 날짜를 그대로 찍는다(2026-12-14).

PyInstaller 는 빌드할 때마다 파일 3,959개(531MB)의 날짜를 전부 새로 찍는다. 실제로 내용이 바뀌는 건 보통
exe·base_library.zip 등 3개(약 14MB)뿐인데, 날짜로 '바뀐 파일'을 고르는 곳(네트워크 배포 robocopy, 바로가기
실행 때 robocopy, 워처 [업데이트하기])이 전부 531MB 를 통째로 옮겨 업데이트가 1분 반씩 걸렸다.
→ 내용(sha1)이 같으면 지난 날짜로 되돌려 두면, 그 세 곳이 손대지 않아도 바뀐 파일만 옮긴다.

    python stabilize_mtimes.py <dist 폴더> [--seed <지난 빌드 폴더(예: Z: 마스터)>]

기록 = 이 폴더의 .build_mtimes.json {상대경로: [크기, sha1, 날짜]}. 기록이 없으면 --seed 폴더로 처음 한 번 만든다.
"""
from __future__ import annotations

import hashlib
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(HERE, ".build_mtimes.json")
SKIP = {"hdsign_version.txt"}


def sha1(path: str) -> str:
    h = hashlib.sha1()
    with open(path, "rb") as f:
        for buf in iter(lambda: f.read(1 << 20), b""):
            h.update(buf)
    return h.hexdigest()


def walk(root: str):
    for dp, _dn, fn in os.walk(root):
        for f in fn:
            p = os.path.join(dp, f)
            rel = os.path.relpath(p, root)
            if rel not in SKIP:
                yield rel, p


def seed_from(folder: str) -> dict:
    out = {}
    for rel, p in walk(folder):
        try:
            st = os.stat(p)
            out[rel] = [st.st_size, sha1(p), st.st_mtime]
        except OSError:
            pass
    return out


def main() -> int:
    args = sys.argv[1:]
    if not args:
        print(__doc__)
        return 2
    dist = args[0]
    seed = args[args.index("--seed") + 1] if "--seed" in args else None
    t0 = time.time()
    try:
        with open(CACHE, encoding="utf-8") as f:
            cache = json.load(f)
    except (OSError, ValueError):
        cache = {}
    if not cache and seed and os.path.isdir(seed):
        print(f"  기록 없음 → 지난 빌드에서 처음 만듦: {seed}")
        cache = seed_from(seed)
    kept = changed = 0
    new_cache = {}
    for rel, p in walk(dist):
        st = os.stat(p)
        h = sha1(p)
        old = cache.get(rel)
        if old and old[0] == st.st_size and old[1] == h:
            os.utime(p, (old[2], old[2]))
            new_cache[rel] = old
            kept += 1
        else:
            new_cache[rel] = [st.st_size, h, st.st_mtime]
            changed += 1
    with open(CACHE, "w", encoding="utf-8") as f:
        json.dump(new_cache, f)
    print(f"  날짜 고정: 그대로 {kept}개 · 바뀜 {changed}개 ({time.time() - t0:.1f}초)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
