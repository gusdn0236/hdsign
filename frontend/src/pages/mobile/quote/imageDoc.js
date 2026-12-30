// 견적서 사진들을 pdf.js 문서처럼 보이게 감싼다 — 지시서와 같은 화면(PadEngine)에서 확대·이동·눕히기가 그대로 된다.

function load(url) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error(`견적서 사진을 불러오지 못했어요. (${url})`));
        img.src = url;
    });
}

export function imagePage(img) {
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    return {
        rotate: 0,
        getViewport({ scale, rotation = 0 }) {
            const side = rotation % 180 !== 0;
            return { scale, rotation, width: (side ? h : w) * scale, height: (side ? w : h) * scale };
        },
        render({ canvasContext: ctx, viewport, transform }) {
            ctx.save();
            if (transform) ctx.transform(...transform);
            ctx.translate(viewport.width / 2, viewport.height / 2);
            ctx.rotate((viewport.rotation * Math.PI) / 180);
            ctx.scale(viewport.scale, viewport.scale);
            ctx.drawImage(img, -w / 2, -h / 2);
            ctx.restore();
            return { promise: Promise.resolve(), cancel() {} };
        },
    };
}

export function imageDoc(urls) {
    const pages = new Map();
    return {
        numPages: urls.length,
        getPage(no) {
            if (!pages.has(no)) {
                const page = load(urls[no - 1]).then(imagePage);
                page.catch(() => pages.delete(no)); // 다시 열면 새로 받게
                pages.set(no, page);
            }
            return pages.get(no);
        },
    };
}
