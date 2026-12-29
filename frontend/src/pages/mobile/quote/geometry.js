// 손글씨 견적서의 좌표 계산 — 획은 항상 '지시서 위 좌표'(긴 변 = 1400)로만 저장한다.
// 화면에 그리기·손가락 위치 읽기·사진으로 저장하기가 모두 같은 view 하나를 쓰므로 확대해도 위치가 어긋나지 않는다.
//   view = { k: 단위당 화면 px, tx, ty: 보이는 지시서 왼쪽 위 화면 px, rot: 0 | 90 | 180 | 270(시계방향) }

export const LONG_SIDE = 1400;
export const MAX_ZOOM = 10;

export function pageSize(width, height) {
    const s = LONG_SIDE / Math.max(width, height);
    return { w: width * s, h: height * s };
}

/** 회전까지 적용해 화면에 보이는 크기(px). */
export function shownSize(size, view) {
    return view.rot % 180 ? { w: size.h * view.k, h: size.w * view.k } : { w: size.w * view.k, h: size.h * view.k };
}

export function fitView(stage, size, rot, pad = 8) {
    const w = rot % 180 ? size.h : size.w;
    const h = rot % 180 ? size.w : size.h;
    const k = Math.max(0.01, Math.min((stage.w - pad * 2) / w, (stage.h - pad * 2) / h));
    return { k, rot, tx: (stage.w - w * k) / 2, ty: (stage.h - h * k) / 2 };
}

export function toPage(view, size, sx, sy) {
    const x = (sx - view.tx) / view.k;
    const y = (sy - view.ty) / view.k;
    if (view.rot === 90) return { x: y, y: size.h - x };
    if (view.rot === 180) return { x: size.w - x, y: size.h - y };
    if (view.rot === 270) return { x: size.w - y, y: x };
    return { x, y };
}

/** 지시서 좌표 → 화면 px. ctx.setTransform 에 그대로 넣는 6개 값. */
export function matrix(view, size, dpr = 1) {
    const k = view.k * dpr;
    const x = view.tx * dpr;
    const y = view.ty * dpr;
    if (view.rot === 90) return [0, k, -k, 0, x + size.h * k, y];
    if (view.rot === 180) return [-k, 0, 0, -k, x + size.w * k, y + size.h * k];
    if (view.rot === 270) return [0, -k, k, 0, x, y + size.w * k];
    return [k, 0, 0, k, x, y];
}

/** 두 손가락 — 처음 잡은 지점(from)이 지금 손가락 가운데(to)에 그대로 붙어 있게. */
export function pinchView(start, from, to, ratio, minK) {
    const k = Math.min(minK * MAX_ZOOM, Math.max(minK, start.k * ratio));
    const r = k / start.k;
    return { ...start, k, tx: to.x - (from.x - start.tx) * r, ty: to.y - (from.y - start.ty) * r };
}

/** 지시서 가장자리를 화면 가운데까지는 끌 수 있고, 그보다 멀리 사라지지는 않게. */
export function keepInSight(view, stage, size) {
    const s = shownSize(size, view);
    const hold = (v, len, room) => Math.min(room / 2, Math.max(room / 2 - len, v));
    return { ...view, tx: hold(view.tx, s.w, stage.w), ty: hold(view.ty, s.h, stage.h) };
}

const round = (n) => Math.round(n * 10) / 10;

/** 획 = { c: 색, w: 굵기, p: [x0,y0,x1,y1,…] }. 거의 안 움직인 점은 버린다. 넣었으면 true. */
export function addPoint(stroke, pt, minDist) {
    const { p } = stroke;
    const n = p.length;
    if (n && Math.hypot(pt.x - p[n - 2], pt.y - p[n - 1]) < minDist) return false;
    p.push(round(pt.x), round(pt.y));
    return true;
}

/** 지우개 — 점(x,y)에서 r 안에 획이 지나가면 true. */
export function hitStroke(stroke, x, y, r) {
    const { p, w } = stroke;
    const reach = (r + w / 2) ** 2;
    if (p.length === 2) return (x - p[0]) ** 2 + (y - p[1]) ** 2 <= reach;
    for (let i = 2; i < p.length; i += 2) {
        const ax = p[i - 2], ay = p[i - 1], dx = p[i] - ax, dy = p[i + 1] - ay;
        const len = dx * dx + dy * dy;
        const t = len ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len)) : 0;
        if ((x - ax - dx * t) ** 2 + (y - ay - dy * t) ** 2 <= reach) return true;
    }
    return false;
}

function pen(ctx, stroke) {
    ctx.strokeStyle = stroke.c;
    ctx.fillStyle = stroke.c;
    ctx.lineWidth = stroke.w;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
}

const paths = new WeakMap(); // 다 그은 획의 모양 — 움직일 때마다 다시 계산하지 않게

function strokePath(stroke) {
    let path = paths.get(stroke);
    if (path) return path;
    const { p } = stroke;
    path = new Path2D();
    path.moveTo(p[0], p[1]);
    if (p.length > 2) path.lineTo((p[0] + p[2]) / 2, (p[1] + p[3]) / 2);
    for (let i = 2; i < p.length - 2; i += 2) {
        path.quadraticCurveTo(p[i], p[i + 1], (p[i] + p[i + 2]) / 2, (p[i + 1] + p[i + 3]) / 2);
    }
    path.lineTo(p[p.length - 2], p[p.length - 1]);
    paths.set(stroke, path);
    return path;
}

/** 다 그은 획 — 점 사이를 부드러운 곡선으로. ctx 는 지시서 좌표로 맞춰져 있어야 한다. */
export function paintStroke(ctx, stroke) {
    pen(ctx, stroke);
    if (stroke.p.length === 2) {
        ctx.beginPath();
        ctx.arc(stroke.p[0], stroke.p[1], stroke.w / 2, 0, Math.PI * 2);
        ctx.fill();
        return;
    }
    ctx.stroke(strokePath(stroke));
}

const bounds = new WeakMap();

/** 획이 네모(지시서 좌표) 안에 조금이라도 걸치나 — 화면 밖 글씨는 그리지 않으려고. */
export function strokeInBox(stroke, box) {
    let b = bounds.get(stroke);
    if (!b) {
        b = [Infinity, Infinity, -Infinity, -Infinity];
        for (let i = 0; i < stroke.p.length; i += 2) {
            b = [Math.min(b[0], stroke.p[i]), Math.min(b[1], stroke.p[i + 1]), Math.max(b[2], stroke.p[i]), Math.max(b[3], stroke.p[i + 1])];
        }
        bounds.set(stroke, b);
    }
    const r = stroke.w / 2 + 1;
    return b[2] + r >= box[0] && b[0] - r <= box[2] && b[3] + r >= box[1] && b[1] - r <= box[3];
}

/** 긋는 동안 — 마지막으로 넣은 점까지의 토막만 덧그린다(전체를 다시 안 그려 빠름). */
export function paintTail(ctx, stroke) {
    const { p } = stroke;
    const n = p.length;
    if (n < 4) return;
    pen(ctx, stroke);
    ctx.beginPath();
    if (n === 4) ctx.moveTo(p[0], p[1]);
    else ctx.moveTo((p[n - 6] + p[n - 4]) / 2, (p[n - 5] + p[n - 3]) / 2);
    const mx = (p[n - 4] + p[n - 2]) / 2;
    const my = (p[n - 3] + p[n - 1]) / 2;
    if (n === 4) ctx.lineTo(mx, my);
    else ctx.quadraticCurveTo(p[n - 4], p[n - 3], mx, my);
    ctx.stroke();
}

/** 지시서 밖으로 나간 획은 저장 사진에도 안 나오므로 화면에서도 자른다. */
export function clipToPage(ctx, size) {
    ctx.beginPath();
    ctx.rect(0, 0, size.w, size.h);
    ctx.clip();
}
