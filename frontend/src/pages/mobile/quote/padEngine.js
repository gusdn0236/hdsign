// 지시서 위에 손으로 쓰기 — 화면(React)과 떼어 놓은 그리기 엔진.
//   종이(paper)  : 지시서를 한 번 그려 두고 확대·이동은 CSS 로만 → 가볍다
//   또렷(detail) : 확대하고 멈추면 보이는 부분만 화면 해상도로 다시 그려 얹는다
//   글씨(ink)    : 화면 크기 캔버스. 긋는 동안은 새 토막만 덧그린다
// 손가락 하나 = 쓰기, 두 손가락 = 확대·이동. 펜을 쓰기 시작하면 손가락(손바닥)은 이동만 한다.
import {
    Smoother, addPoint, clipToPage, fitView, hitStroke, keepInSight, matrix, pageSize, paintStroke, paintTail,
    pinchView, polish, shownSize, strokeBox, strokeInBox, toPage,
} from './geometry.js';

const LOW_END = typeof navigator !== 'undefined' && navigator.deviceMemory > 0 && navigator.deviceMemory <= 4;
const PAPER_PIXELS = LOW_END ? 3_000_000 : 6_000_000;
const SETTLE_MS = LOW_END ? 320 : 150;
const ERASER_PX = 12;
const SLOW_PAINT_MS = 4;
const EXPORT_LONG_SIDE = 2400;

const screenDpr = () => Math.min(window.devicePixelRatio || 1, LOW_END ? 2 : 3);
const mid = (pts) => (pts.length > 1 ? { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 } : pts[0]);
const gap = (pts) => (pts.length > 1 ? Math.max(10, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)) : 1);

function swapIn(holder, canvas) {
    const old = holder.firstChild;
    holder.replaceChildren(...(canvas ? [canvas] : []));
    if (old) old.width = 0; // 메모리 바로 돌려주기(iOS)
}

export class PadEngine {
    /** readOnly = 쓰기 없이 보기만(손가락 하나도 이동).
     *  onChange(strokes) = 획이 바뀜, onView(k) = 확대·이동이 멈춤, onPen() = 펜을 처음 씀, onError(err) */
    constructor({ stage, paper, detail, ink, onChange, onView, onPen, onError, readOnly = false }) {
        Object.assign(this, { stage, paper, detail, ink, onChange, onView, onPen, onError, readOnly });
        this.tool = { color: '#111827', width: 6, erase: false };
        this.strokes = [];
        this.history = [];
        this.fingers = new Map();
        this.live = null;
        this.drag = null;
        this.penSeen = false;
        this.box = { w: 0, h: 0, left: 0, top: 0 };
        const on = (type, fn) => stage.addEventListener(type, fn, { passive: false });
        this.off = [];
        for (const [type, fn] of [
            ['pointerdown', this.down], ['pointermove', this.move], ['pointerup', this.up], ['pointercancel', this.cancel],
            ['wheel', this.wheel], ['touchstart', this.block], ['touchmove', this.block], ['contextmenu', this.block],
        ]) {
            on(type, fn);
            this.off.push(() => stage.removeEventListener(type, fn));
        }
        this.watch = new ResizeObserver(() => this.resized());
        this.watch.observe(stage);
    }

    destroy() {
        this.dead = true;
        this.watch.disconnect();
        this.off.forEach((f) => f());
        clearTimeout(this.settleTimer);
        cancelAnimationFrame(this.frame);
        this.paperTask?.cancel();
        this.detailTask?.cancel();
        swapIn(this.paper, null);
        swapIn(this.detail, null);
        this.ink.width = 0;
    }

    // ── 지시서 ──

    open(pdfPage, strokes, rot) {
        const vp = pdfPage.getViewport({ scale: 1 });
        this.page = pdfPage;
        this.size = pageSize(vp.width, vp.height);
        this.strokes = strokes;
        this.history = [];
        this.live = null;
        this.drag = null;
        this.fingers.clear();
        this.measure();
        this.turn(rot);
    }

    turn(rot) {
        this.rot = rot;
        this.moving = false;
        this.fit = fitView(this.box, this.size, rot);
        this.view = this.fit;
        this.hideDetail();
        this.renderPaper();
        this.paint();
        this.onView?.(this.view.k);
    }

    measure() {
        this.moving = false;
        const r = this.stage.getBoundingClientRect();
        this.box = { w: r.width, h: r.height, left: r.left, top: r.top };
        const dpr = screenDpr();
        const w = Math.round(r.width * dpr);
        const h = Math.round(r.height * dpr);
        if (this.ink.width !== w || this.ink.height !== h) {
            this.ink.width = w;
            this.ink.height = h;
            this.ink.style.width = `${w / dpr}px`;
            this.ink.style.height = `${h / dpr}px`;
        }
        this.dpr = dpr;
    }

    resized() {
        if (!this.page || this.dead) return;
        const before = this.box;
        const r = this.stage.getBoundingClientRect();
        if (Math.abs(r.width - before.w) < 1 && Math.abs(r.height - before.h) < 1) return;
        if (this.live) this.finish();
        const zoom = this.view.k / this.fit.k;
        const center = toPage(this.view, this.size, before.w / 2, before.h / 2);
        this.measure();
        this.fit = fitView(this.box, this.size, this.rot);
        this.view = this.fit;
        if (zoom > 1.02) { // 확대해 보던 자리를 그대로 가운데에
            const v = { ...this.fit, k: this.fit.k * zoom, tx: 0, ty: 0 };
            const [a, b, c, d, e, f] = matrix(v, this.size);
            this.view = keepInSight({
                ...v,
                tx: this.box.w / 2 - (a * center.x + c * center.y + e),
                ty: this.box.h / 2 - (b * center.x + d * center.y + f),
            }, this.box, this.size);
        }
        this.hideDetail();
        this.renderPaper();
        this.paint();
        this.settle();
    }

    viewport(scale) {
        return this.page.getViewport({ scale, rotation: (this.page.rotate + this.rot) % 360 });
    }

    async renderPaper() {
        this.paperTask?.cancel();
        const shown = shownSize(this.size, this.fit);
        const density = Math.min(screenDpr() * 1.5, Math.sqrt(PAPER_PIXELS / (shown.w * shown.h)));
        const viewport = this.viewport((shown.w * density) / this.viewport(1).width);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        this.paper.style.width = `${shown.w}px`;
        this.paper.style.height = `${shown.h}px`;
        this.paperK = this.fit.k;
        const task = this.page.render({ canvasContext: canvas.getContext('2d'), viewport });
        this.paperTask = task;
        try {
            await task.promise;
            if (!this.dead && this.paperTask === task) swapIn(this.paper, canvas);
        } catch (err) {
            if (!this.dead && this.paperTask === task && err?.name !== 'RenderingCancelledException') this.onError?.(err);
        }
    }

    hideDetail() {
        clearTimeout(this.settleTimer);
        this.detailTask?.cancel();
        this.detailTask = null;
        this.detail.style.visibility = 'hidden';
        this.sharp = false;
    }

    settle() {
        clearTimeout(this.settleTimer);
        this.settleTimer = setTimeout(() => {
            if (this.moving) this.rest();
            this.onView?.(this.view.k);
            this.renderDetail();
        }, SETTLE_MS);
    }

    /** 움직임이 끝남 — 글씨를 제자리에 또렷하게 다시 그린다. */
    rest() {
        this.moving = false;
        cancelAnimationFrame(this.frame);
        this.paint();
    }

    async renderDetail() {
        if (this.dead || this.live || this.drag || this.sharp || this.view.k <= this.fit.k * 1.05) return;
        const { dpr, view, box } = this;
        const canvas = document.createElement('canvas');
        canvas.width = this.ink.width;
        canvas.height = this.ink.height;
        canvas.style.width = `${canvas.width / dpr}px`;
        canvas.style.height = `${canvas.height / dpr}px`;
        const shown = shownSize(this.size, view);
        const viewport = this.viewport((shown.w * dpr) / this.viewport(1).width);
        const ctx = canvas.getContext('2d');
        if (!ctx || !box.w) return;
        // pdf.js 는 캔버스 전체를 흰색으로 칠한다 → 종이 자리만 흰색으로 칠하고 배경은 투명하게
        ctx.fillStyle = '#fff';
        ctx.fillRect(view.tx * dpr, view.ty * dpr, viewport.width, viewport.height);
        const task = this.page.render({
            canvasContext: ctx, viewport, transform: [1, 0, 0, 1, view.tx * dpr, view.ty * dpr], background: 'rgba(0,0,0,0)',
        });
        this.detailTask = task;
        try {
            await task.promise;
            if (this.dead || this.detailTask !== task) return;
            swapIn(this.detail, canvas);
            this.detail.style.visibility = 'visible';
            this.sharp = true;
        } catch { /* 움직여서 취소됨 — 종이 그림이 그대로 보인다 */ }
    }

    // ── 글씨 ──

    paint = () => {
        if (this.dead) return;
        const { view } = this;
        this.paper.style.transform = `translate(${view.tx}px, ${view.ty}px) scale(${view.k / this.paperK})`;
        // 글씨가 많아 다시 그리기가 무거우면, 움직이는 동안은 그려 둔 글씨를 통째로 옮기고 멈추면 다시 그린다
        if (this.moving && this.paintCost > SLOW_PAINT_MS) {
            const from = this.inkView;
            const z = view.k / from.k;
            this.ink.style.transform = `translate(${view.tx - from.tx * z}px, ${view.ty - from.ty * z}px) scale(${z})`;
            return;
        }
        this.ink.style.transform = '';
        this.inkView = view;
        const began = performance.now();
        const ctx = this.ink.getContext('2d');
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, this.ink.width, this.ink.height);
        const p = toPage(view, this.size, 0, 0);
        const q = toPage(view, this.size, this.box.w, this.box.h);
        const seen = [Math.min(p.x, q.x), Math.min(p.y, q.y), Math.max(p.x, q.x), Math.max(p.y, q.y)];
        this.onPaper(ctx, () => this.strokes.forEach((s) => strokeInBox(s, seen) && paintStroke(ctx, s)));
        this.paintCost = performance.now() - began;
    };

    /** 네모(지시서 좌표) 안만 다시 그린다 — 글씨가 많아도 획 하나 다듬는 값이 싸다. */
    repaint(box) {
        const ctx = this.ink.getContext('2d');
        const [a, b, c, d, e, f] = matrix(this.view, this.size, this.dpr);
        const xs = [a * box[0] + c * box[1] + e, a * box[2] + c * box[3] + e];
        const ys = [b * box[0] + d * box[1] + f, b * box[2] + d * box[3] + f];
        // 화면 픽셀에 딱 맞춘 네모로 — 어긋나면 걸친 다른 획에 실금이 남는다
        const x = Math.floor(Math.min(...xs)) - 2;
        const y = Math.floor(Math.min(...ys)) - 2;
        const w = Math.ceil(Math.max(...xs)) + 2 - x;
        const h = Math.ceil(Math.max(...ys)) + 2 - y;
        const p = toPage(this.view, this.size, x / this.dpr, y / this.dpr);
        const q = toPage(this.view, this.size, (x + w) / this.dpr, (y + h) / this.dpr);
        const seen = [Math.min(p.x, q.x), Math.min(p.y, q.y), Math.max(p.x, q.x), Math.max(p.y, q.y)];
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.beginPath();
        ctx.rect(x, y, w, h);
        ctx.clip();
        ctx.clearRect(x, y, w, h);
        this.onPaper(ctx, () => this.strokes.forEach((s) => strokeInBox(s, seen) && paintStroke(ctx, s)));
        ctx.restore();
    }

    onPaper(ctx, draw) {
        ctx.save();
        ctx.setTransform(...matrix(this.view, this.size, this.dpr));
        clipToPage(ctx, this.size);
        draw();
        ctx.restore();
    }

    schedule() {
        cancelAnimationFrame(this.frame);
        this.frame = requestAnimationFrame(this.paint);
    }

    undo() {
        if (this.live || !this.history.length) return;
        this.moving = false;
        this.strokes = this.history.pop();
        this.paint();
        this.onChange?.(this.strokes);
    }

    begin(id, kind, pt) {
        if (!this.sharp) { // 또렷하게 그리던 중이면 멈추고 글씨부터 — 다 쓰면 다시
            clearTimeout(this.settleTimer);
            this.detailTask?.cancel();
            this.detailTask = null;
        }
        if (this.moving) this.rest();
        const { color, width, erase } = this.tool;
        this.live = { id, kind, before: this.strokes, since: performance.now(), length: 0, last: pt };
        if (erase) {
            this.live.erase = true;
            this.eraseAt(pt);
        } else {
            this.live.stroke = { c: color, w: width, p: [], f: [] };
            this.live.pen = new Smoother(pt, width * this.view.k);
            addPoint(this.live.stroke, toPage(this.view, this.size, pt.x, pt.y), 0, this.live.pen.size);
        }
    }

    extend(points) {
        const { live } = this;
        const ctx = this.ink.getContext('2d');
        const step = 1.2 / this.view.k;
        const run = () => points.forEach((pt) => {
            live.length += Math.hypot(pt.x - live.last.x, pt.y - live.last.y);
            live.last = pt;
            if (live.erase) {
                this.eraseAt(pt);
                return;
            }
            const s = live.pen.next(pt);
            if (addPoint(live.stroke, toPage(this.view, this.size, s.x, s.y), step, live.pen.size)) paintTail(ctx, live.stroke);
        });
        if (live.erase) run();
        else this.onPaper(ctx, run);
    }

    eraseAt(pt) {
        const { x, y } = toPage(this.view, this.size, pt.x, pt.y);
        const left = this.strokes.filter((s) => !hitStroke(s, x, y, ERASER_PX / this.view.k));
        if (left.length === this.strokes.length) return;
        this.strokes = left;
        this.schedule();
    }

    finish() {
        const { live } = this;
        this.live = null;
        if (!live) return;
        if (live.stroke) {
            // 보정하느라 조금 뒤따라온 만큼 — 손을 뗀 자리까지 마저 잇는다(점만 찍은 것은 점 그대로)
            if (live.length > 2) addPoint(live.stroke, toPage(this.view, this.size, live.last.x, live.last.y), 0.6 / this.view.k, live.pen.size);
            const raw = live.stroke;
            this.strokes = [...this.strokes, polish(raw, 1 / this.view.k)];
            this.repaint(strokeBox(raw));
        } else this.paint();
        if (this.strokes !== live.before) {
            this.history.push(live.before);
            this.onChange?.(this.strokes);
        }
        if (!this.sharp) this.settle();
    }

    /** 두 번째 손가락이 닿음 — 확대하려다 찍힌 짧은 자국은 버리고, 쓰던 글씨면 살린다. */
    interrupt() {
        const { live } = this;
        if (!live) return;
        if (live.length > 24 && performance.now() - live.since > 250) {
            this.finish();
            return;
        }
        this.live = null;
        this.strokes = live.before;
        this.paint();
    }

    // ── 손가락·펜 ──

    at(e) {
        return {
            x: e.clientX - this.box.left, y: e.clientY - this.box.top, t: e.timeStamp, pressure: e.pointerType === 'pen' ? e.pressure : 0,
        };
    }

    block = (e) => e.preventDefault();

    down = (e) => {
        if (!this.page || e.button > 0) return;
        e.preventDefault();
        if (!this.live && !this.drag) {
            const r = this.stage.getBoundingClientRect();
            this.box.left = r.left;
            this.box.top = r.top;
        }
        try { this.stage.setPointerCapture(e.pointerId); } catch { /* 이미 뗀 손가락 */ }
        const pt = this.at(e);
        if (this.readOnly) {
            this.fingers.set(e.pointerId, pt);
            this.grab();
            return;
        }
        if (e.pointerType !== 'touch') {
            if (e.pointerType === 'pen' && !this.penSeen) {
                this.penSeen = true;
                this.onPen?.();
            }
            if (this.live?.kind === 'touch') { // 펜보다 먼저 닿은 손바닥 자국
                this.strokes = this.live.before;
                this.live = null;
                this.paint();
            }
            if (this.live) return;
            this.fingers.clear();
            this.drag = null;
            this.begin(e.pointerId, e.pointerType, pt);
            return;
        }
        if (this.live && this.live.kind !== 'touch') return; // 펜으로 쓰는 중에 닿은 손바닥
        this.fingers.set(e.pointerId, pt);
        if (this.fingers.size === 1 && !this.penSeen) {
            this.begin(e.pointerId, 'touch', pt);
            return;
        }
        this.interrupt();
        this.grab();
    };

    grab() {
        this.hideDetail();
        this.moving = true;
        this.drag = { view: this.view, pts: [...this.fingers.values()].slice(0, 2) };
    }

    move = (e) => {
        if (this.live) {
            if (e.pointerId !== this.live.id) return;
            const all = e.getCoalescedEvents?.() || [];
            this.extend((all.length ? all : [e]).map((x) => this.at(x)));
            return;
        }
        if (!this.drag || !this.fingers.has(e.pointerId)) return;
        this.fingers.set(e.pointerId, this.at(e));
        const now = [...this.fingers.values()].slice(0, 2);
        const { view, pts } = this.drag;
        this.view = keepInSight(pinchView(view, mid(pts), mid(now), gap(now) / gap(pts), this.fit.k), this.box, this.size);
        this.schedule();
    };

    up = (e) => {
        if (this.live?.id === e.pointerId) {
            this.fingers.delete(e.pointerId);
            this.finish();
            return;
        }
        if (this.fingers.delete(e.pointerId)) this.release();
    };

    cancel = (e) => {
        this.fingers.delete(e.pointerId);
        if (this.live?.id === e.pointerId) {
            this.interrupt();
            if (!this.sharp) this.settle();
        } else this.release();
    };

    release() {
        if (!this.drag) return;
        if (this.fingers.size) { // 한 손가락이 남으면 뗄 때까지 이동만 — 확대 끝에 줄이 그어지지 않게
            this.grab();
            return;
        }
        this.drag = null;
        if (this.view.k <= this.fit.k * 1.03) this.view = this.fit;
        this.schedule();
        this.settle();
    }

    wheel = (e) => {
        e.preventDefault();
        if (!this.page || this.live) return;
        this.hideDetail();
        this.moving = true;
        const pt = this.at(e);
        this.view = keepInSight(pinchView(this.view, pt, pt, Math.exp(-e.deltaY / 400), this.fit.k), this.box, this.size);
        this.schedule();
        this.settle();
    };
}

/** 글씨가 있는 쪽마다 지시서+글씨를 합친 사진(JPEG). */
export async function exportPages(pdfDoc, pages) {
    const out = [];
    for (const [no, strokes] of Object.entries(pages)) {
        if (!strokes.length) continue;
        const page = await pdfDoc.getPage(Number(no));
        const one = page.getViewport({ scale: 1 });
        const size = pageSize(one.width, one.height);
        const viewport = page.getViewport({ scale: EXPORT_LONG_SIDE / Math.max(one.width, one.height) });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        const ctx = canvas.getContext('2d');
        await page.render({ canvasContext: ctx, viewport }).promise;
        ctx.setTransform(viewport.width / size.w, 0, 0, viewport.height / size.h, 0, 0);
        strokes.forEach((s) => paintStroke(ctx, s));
        const blob = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.88));
        canvas.width = 0;
        if (!blob) throw new Error('견적서 사진을 만들지 못했어요.');
        out.push(blob);
    }
    return out;
}
