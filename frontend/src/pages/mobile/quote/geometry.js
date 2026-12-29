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

/** 획 = { c: 색, w: 굵기, p: [x0,y0,x1,y1,…], f: 점마다 굵기 %(예전 획에는 없음) }. 거의 안 움직인 점은 버린다. 넣었으면 true. */
export function addPoint(stroke, pt, minDist, size = 100) {
    const { p } = stroke;
    const n = p.length;
    if (n && Math.hypot(pt.x - p[n - 2], pt.y - p[n - 1]) < minDist) return false;
    p.push(round(pt.x), round(pt.y));
    stroke.f?.push(Math.round(size));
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

// ── 굵기가 변하는 획(f = 점마다 굵기 %) — 테두리를 도형 하나로 만들어 한 번에 칠한다 ──

function dot(path, x, y, r) {
    path.moveTo(x + r, y);
    path.arc(x, y, r, 0, Math.PI * 2, true); // 띠와 도는 방향이 같아야 겹친 곳이 비지 않는다
}

/** 띠의 양옆 테두리를 모았다가 도형 하나로 닫는다 — 토막마다 따로 칠하는 것보다 훨씬 가볍다. */
function closeEdge(path, edge) {
    const n = edge.length;
    if (n >= 8) {
        path.moveTo(edge[0], edge[1]);
        for (let i = 4; i < n; i += 4) path.lineTo(edge[i], edge[i + 1]);
        for (let i = n - 4; i >= 0; i -= 4) path.lineTo(edge[i + 2], edge[i + 3]);
        path.closePath();
    }
    edge.length = 0;
}

/** 곡선(시작 a, 꺾는 점 b, 끝 c)을 따라 굵기가 변하는 띠를 edge 에 잇는다. */
function band(path, edge, ax, ay, bx, by, cx, cy, ra, rb, rc) {
    const ux = bx - ax, uy = by - ay, vx = cx - bx, vy = cy - by;
    if (Math.abs(ux) + Math.abs(uy) + Math.abs(vx) + Math.abs(vy) < 1e-6) return;
    const turn = Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy));
    const sharp = turn > 0.9; // 급하게 꺾는 곳은 테두리가 꼬이므로 거기서 끊고 둥글게
    if (sharp) closeEdge(path, edge);
    const steps = 1 + Math.min(8, Math.ceil(turn / 0.22));
    for (let i = edge.length ? 1 : 0; i <= steps; i += 1) {
        const t = i / steps, q = 1 - t;
        const x = q * q * ax + 2 * q * t * bx + t * t * cx;
        const y = q * q * ay + 2 * q * t * by + t * t * cy;
        const r = q * q * ra + 2 * q * t * rb + t * t * rc;
        const dx = q * ux + t * vx, dy = q * uy + t * vy;
        const len = Math.hypot(dx, dy);
        if (sharp) dot(path, x, y, r);
        if (len < 1e-6) continue;
        edge.push(x - (dy / len) * r, y + (dx / len) * r, x + (dy / len) * r, y - (dx / len) * r);
        if (sharp && i && i < steps) { // 꺾는 동안은 짧은 토막으로
            const keep = edge.slice(-4);
            closeEdge(path, edge);
            edge.push(...keep);
        }
    }
    if (sharp) closeEdge(path, edge);
}

function inkStart(path, edge, { p, f, w }) {
    const r = (i) => (f[i] / 200) * w;
    const mx = (p[0] + p[2]) / 2, my = (p[1] + p[3]) / 2, rm = (r(0) + r(1)) / 2;
    dot(path, p[0], p[1], r(0));
    band(path, edge, p[0], p[1], (p[0] + mx) / 2, (p[1] + my) / 2, mx, my, r(0), (r(0) + rm) / 2, rm);
}

function inkPiece(path, edge, { p, f, w }, i) {
    const r = (n) => (f[n] / 200) * w;
    const k = 2 * i;
    band(path, edge, (p[k - 2] + p[k]) / 2, (p[k - 1] + p[k + 1]) / 2, p[k], p[k + 1], (p[k] + p[k + 2]) / 2, (p[k + 1] + p[k + 3]) / 2,
        (r(i - 1) + r(i)) / 2, r(i), (r(i) + r(i + 1)) / 2);
}

function inkPath(stroke) {
    let path = paths.get(stroke);
    if (path) return path;
    path = new Path2D();
    const edge = [];
    const { p, f, w } = stroke;
    const n = p.length / 2;
    inkStart(path, edge, stroke);
    for (let i = 1; i < n - 1; i += 1) inkPiece(path, edge, stroke, i);
    const x = p[2 * n - 2], y = p[2 * n - 1], r = (f[n - 1] / 200) * w;
    const mx = (p[2 * n - 4] + x) / 2, my = (p[2 * n - 3] + y) / 2, rm = ((f[n - 2] + f[n - 1]) / 400) * w;
    band(path, edge, mx, my, (mx + x) / 2, (my + y) / 2, x, y, rm, (rm + r) / 2, r);
    closeEdge(path, edge);
    dot(path, x, y, r);
    paths.set(stroke, path);
    return path;
}

/**
 * 손떨림 보정 + 필압 — 화면 px 로 들어온 점을 다듬는다.
 * 천천히 쓸 때는 떨림을 많이 걸러 내고, 빨리 쓸 때는 거의 그대로 따라가 늦게 그려지는 느낌이 없다.
 * 굵기(%)는 펜이면 누르는 힘, 손가락이면 속도(빠르면 가늘게)로 정하고 서서히만 바뀐다.
 */
export class Smoother {
    constructor(pt, width) {
        this.raw = pt;
        this.x = pt.x;
        this.y = pt.y;
        this.speed = 0;
        this.size = 85;
        this.width = Math.max(2, width);
    }

    next(pt) {
        const dt = Math.min(50, Math.max(2, (pt.t || 0) - (this.raw.t || 0)));
        const v = Math.hypot(pt.x - this.raw.x, pt.y - this.raw.y) / dt; // px/ms
        this.speed += (v - this.speed) * (1 - Math.exp(-dt / 25));
        const a = 1 - Math.exp((-2 * Math.PI * dt * (4 + 28 * this.speed)) / 1000);
        const dx = (pt.x - this.x) * a, dy = (pt.y - this.y) * a;
        this.x += dx;
        this.y += dy;
        this.raw = pt;
        const goal = pt.pressure > 0 ? 55 + 85 * Math.min(0.8, pt.pressure) : 118 - 55 * Math.min(1, this.speed / 0.9);
        this.size += (goal - this.size) * (1 - Math.exp(-Math.hypot(dx, dy) / (this.width * 2)));
        return { x: this.x, y: this.y };
    }
}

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
    if (stroke.f?.length === stroke.p.length / 2) ctx.fill(inkPath(stroke));
    else ctx.stroke(strokePath(stroke));
}

/**
 * 손을 뗀 뒤 한 번 더 다듬은 획 — 남은 잔떨림을 펴고(모서리는 그대로, px 만큼까지만 옮김) 시작과 끝을 살짝 가늘게.
 * px = 화면 1px 의 지시서 좌표 크기.
 */
export function polish(stroke, px) {
    const n = stroke.p.length / 2;
    if (n < 3 || !stroke.f) return stroke;
    const from = stroke.p;
    let p = from;
    const corner = (i) => {
        const a = Math.max(0, i - 2) * 2, c = Math.min(n - 1, i + 2) * 2, b = i * 2;
        const ux = from[b] - from[a], uy = from[b + 1] - from[a + 1], vx = from[c] - from[b], vy = from[c + 1] - from[b + 1];
        return Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)) > 0.95;
    };
    const keep = Array.from({ length: n }, (_, i) => i === 0 || i === n - 1 || corner(i));
    const near = (v, o) => Math.max(o - 2 * px, Math.min(o + 2 * px, v));
    for (let pass = 0; pass < 4; pass += 1) {
        const q = p.slice();
        for (let i = 1; i < n - 1; i += 1) {
            if (keep[i]) continue;
            for (let k = 2 * i; k < 2 * i + 2; k += 1) q[k] = near((p[k - 2] + 2 * p[k] + p[k + 2]) / 4, from[k]);
        }
        p = q;
    }
    const along = [0];
    for (let i = 1; i < n; i += 1) along.push(along[i - 1] + Math.hypot(p[2 * i] - p[2 * i - 2], p[2 * i + 1] - p[2 * i - 1]));
    const total = along[n - 1];
    const reach = Math.min(stroke.w * 1.5, total / 4);
    const f = stroke.f.map((v, i) => Math.round(v * (0.65 + 0.35 * Math.min(1, Math.min(along[i], total - along[i]) / reach))));
    return { ...stroke, p: p.map(round), f };
}

const bounds = new WeakMap();

/** 획이 차지하는 네모(지시서 좌표, 굵기 포함). */
export function strokeBox(stroke) {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i < stroke.p.length; i += 2) {
        b[0] = Math.min(b[0], stroke.p[i]);
        b[1] = Math.min(b[1], stroke.p[i + 1]);
        b[2] = Math.max(b[2], stroke.p[i]);
        b[3] = Math.max(b[3], stroke.p[i + 1]);
    }
    const r = stroke.w * 0.65 + 1; // 가장 굵을 때 123%
    return [b[0] - r, b[1] - r, b[2] + r, b[3] + r];
}

/** 획이 네모(지시서 좌표) 안에 조금이라도 걸치나 — 화면 밖 글씨는 그리지 않으려고. */
export function strokeInBox(stroke, box) {
    let b = bounds.get(stroke);
    if (!b) {
        b = strokeBox(stroke);
        bounds.set(stroke, b);
    }
    return b[2] >= box[0] && b[0] <= box[2] && b[3] >= box[1] && b[1] <= box[3];
}

/** 긋는 동안 — 마지막으로 넣은 점까지의 토막만 덧그린다(전체를 다시 안 그려 빠름). */
export function paintTail(ctx, stroke) {
    const n = stroke.p.length / 2;
    if (n < 2) return;
    const path = new Path2D();
    const edge = [];
    if (n === 2) inkStart(path, edge, stroke);
    else {
        const { p, f, w } = stroke;
        const i = n - 2;
        dot(path, (p[2 * i - 2] + p[2 * i]) / 2, (p[2 * i - 1] + p[2 * i + 1]) / 2, ((f[i - 1] + f[i]) / 400) * w); // 토막 사이 실금 방지
        inkPiece(path, edge, stroke, i);
    }
    closeEdge(path, edge);
    ctx.fillStyle = stroke.c;
    ctx.fill(path);
}

/** 지시서 밖으로 나간 획은 저장 사진에도 안 나오므로 화면에서도 자른다. */
export function clipToPage(ctx, size) {
    ctx.beginPath();
    ctx.rect(0, 0, size.w, size.h);
    ctx.clip();
}
