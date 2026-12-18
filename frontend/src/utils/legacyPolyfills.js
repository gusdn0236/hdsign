// 구형 안드로이드 크롬/웹뷰 보완(사용자 2026-12-18 — 구형 폰에서 지시서가 아예 안 열림).
// pdf.js 5 가 크롬 119+ 전용 Promise.withResolvers 등을 많이 써서 그 이전 브라우저는
// 지시서 뷰어가 시작도 못 했다. main.jsx 맨 처음에 불러 다른 코드보다 먼저 채운다.
// 원래 없었는지는 window.__HD_LEGACY_JS 에 남겨 pdf 워커를 legacy 판으로 고르게 한다.
if (typeof window !== 'undefined') {
    const legacy = typeof Promise.withResolvers !== 'function'
        || typeof Object.hasOwn !== 'function'
        || typeof Array.prototype.at !== 'function';
    window.__HD_LEGACY_JS = legacy;
}

if (typeof Promise.withResolvers !== 'function') {
    Promise.withResolvers = function withResolvers() {
        let resolve;
        let reject;
        const promise = new this((res, rej) => { resolve = res; reject = rej; });
        return { promise, resolve, reject };
    };
}

if (typeof Object.hasOwn !== 'function') {
    Object.hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(Object(obj), key);
}

function atPolyfill(n) {
    const len = this.length;
    let i = Math.trunc(n) || 0;
    if (i < 0) i += len;
    return i < 0 || i >= len ? undefined : this[i];
}
for (const C of [Array, String,
    Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array,
    Int32Array, Uint32Array, Float32Array, Float64Array]) {
    if (C && typeof C.prototype.at !== 'function') {
        Object.defineProperty(C.prototype, 'at', { value: atPolyfill, writable: true, configurable: true });
    }
}
