/**
 * 스켈레톤(회색 틀) — 데이터가 오기 전에 카드·표가 들어올 자리를 먼저 보여 준다.
 * - 0.2초 안에 끝나면 아예 안 보인다(번쩍임 방지). 이미 보이던 틀에서 이어지면 기다리지 않고 바로 보인다.
 * - 빛줄기 하나가 틀 전체를 지나간다(현장뷰어는 약한 깜빡임만). 카드가 스르륵 떠오르는 건 PC 관리자 화면에서만(utils/pcMotion).
 * - 화면 CSS 가 아직 안 받아졌을 때(라우트 전환)도 써야 해서 모양은 Skeleton.css 안에서 다 끝낸다.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { revealCards } from '../../utils/pcMotion.js';
import './Skeleton.css';

const DELAY = 200;
// 틀이 걷히면 떠오를 진짜 카드들
const CARDS = '.order-card:not(.wt-row *), .wt-row, .sa-tile';
const shownSince = new Set(); // 지금 떠 있는 틀들의 시작 시각
let lastVisibleAt = -Infinity;

const isContinuing = () => {
    const now = performance.now();
    return now - lastVisibleAt < 300 || [...shownSince].some((t) => now - t.at >= DELAY);
};

export function Skeleton({ label = '불러오는 중', className = '', children }) {
    const [instant] = useState(isContinuing);
    const ref = useRef(null);
    useLayoutEffect(() => {
        const root = ref.current?.closest('.admin-shell');
        const me = { at: performance.now() - (instant ? DELAY : 0) };
        shownSince.add(me);
        return () => {
            shownSince.delete(me);
            if (performance.now() - me.at < DELAY) return; // 보인 적 없는 틀
            lastVisibleAt = performance.now();
            if (root) queueMicrotask(() => revealCards(root, CARDS)); // 새 화면이 붙은 뒤, 그려지기 전
        };
    }, [instant]);
    return (
        <div className={`sk${instant ? ' is-instant' : ''} ${className}`} ref={ref} role="status">
            <span className="sk-sr">{label}</span>
            <div className="sk-pulse" aria-hidden="true">{children}</div>
        </div>
    );
}

/**
 * 회색 막대 하나
 * @param {{ w?: number | string, h?: number, r?: number | string, style?: object }} props
 */
export const Bar = ({ w = '100%', h = 14, r, style }) => (
    <span className="sk-bar" style={{ width: w, height: h, borderRadius: r, ...style }} />
);

const times = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));
const NAME_W = ['62%', '48%', '70%', '54%'];

/** 모바일·태블릿 지시서 목록 — 날짜 줄 + 2열 카드 */
export function WorksheetGridSkeleton() {
    return (
        <Skeleton label="지시서 불러오는 중">
            {times(2, (g) => (
                <div className="sk-group" key={g}>
                    <div className="sk-group-head"><Bar w={48} h={22} r={999} /><Bar w={110} h={18} /></div>
                    <div className="sk-ws-grid">
                        {times(4, (i) => (
                            <div className="sk-ws-card" key={i}>
                                <span className="sk-sheet" />
                                <Bar w={NAME_W[i]} h={13} />
                            </div>
                        ))}
                    </div>
                </div>
            ))}
        </Skeleton>
    );
}

/** 현장 작업뷰어 카드 — 위 거래처, 아래 큰 썸네일 | 버튼 세로 */
export function FieldCardsSkeleton() {
    return (
        <Skeleton label="지시서 불러오는 중" className="sk-calm">
            <div className="sk-fv-cards">
                {times(3, (i) => (
                    <div className="sk-fv-card" key={i}>
                        <div className="sk-fv-head"><Bar w={NAME_W[i]} h={16} /><Bar w="40%" h={12} /></div>
                        <span className="sk-sheet" />
                        <div className="sk-fv-btns">{times(4, (b) => <Bar key={b} h={36} r={8} />)}</div>
                    </div>
                ))}
            </div>
        </Skeleton>
    );
}

/** 발주관리·명세서 탭 카드 */
export function OrderCardsSkeleton({ head = false, count = 8 }) {
    return (
        <Skeleton label="요청 목록 불러오는 중">
            {head && <div className="sk-group-head"><Bar w={52} h={24} r={999} /><Bar w={130} h={18} /></div>}
            <div className="sk-oc-grid">
                {times(count, (i) => (
                    <div className="sk-oc-card" key={i}>
                        <span className="sk-sheet" />
                        <Bar w={NAME_W[i % 4]} h={15} />
                        <Bar w="85%" h={13} />
                        <Bar w="45%" h={11} />
                    </div>
                ))}
            </div>
        </Skeleton>
    );
}

/** 작업현황 — 지시서 카드 + 부서 점 */
export function WorkRowsSkeleton({ head = false }) {
    return (
        <Skeleton label="작업현황 불러오는 중" className="sk-wt">
            {head && <div className="sk-wt-head"><Bar w={210} h={34} r={10} /><Bar w={240} h={34} r={10} /><Bar w={190} h={18} /></div>}
            {times(4, (i) => (
                <div className="sk-wt-row" key={i}>
                    <div className="sk-oc-card">
                        <span className="sk-sheet is-wide" />
                        <Bar w={NAME_W[i]} h={15} />
                        <Bar w="45%" h={11} />
                    </div>
                    <div className="sk-wt-track">
                        {times(5, (d) => (
                            <div className="sk-wt-step" key={d}><Bar w={32} h={32} r="50%" /><Bar w={52} h={12} /></div>
                        ))}
                    </div>
                </div>
            ))}
        </Skeleton>
    );
}

/** 모바일 명세서 보기 — 표 줄 */
export function StatementRowsSkeleton() {
    return (
        <Skeleton label="명세서 불러오는 중">
            {times(7, (i) => (
                <div className="sk-stv-row" key={i}>
                    <Bar w={NAME_W[i % 4]} h={15} />
                    <Bar w={74} h={15} />
                </div>
            ))}
        </Skeleton>
    );
}

/** 단가찾아보기 과거 지시서 사진 — 사진이 안 올 수도 있어 글자는 남긴다 */
export function PhotoSkeleton({ text = '사진 불러오는 중…' }) {
    return (
        <Skeleton label="" className="sk-photo">
            <span className="sk-photo-box">{text}</span>
        </Skeleton>
    );
}

/** 화면(코드)을 받는 동안 — 모양을 아는 화면만 틀, 나머지는 글자 */
export function RouteSkeleton({ pathname }) {
    const path = pathname.replace(/\/+$/, '');
    if (path === '/m/worksheets') {
        return <div className="sk-page-m"><div className="sk-m-head" /><WorksheetGridSkeleton /></div>;
    }
    if (path === '/field') {
        return <div className="sk-page-field"><FieldCardsSkeleton /></div>;
    }
    if (path === '/admin/orders' || path === '/admin/quotes') {
        return <div className="sk-page-admin"><OrderCardsSkeleton head /></div>;
    }
    if (path === '/admin/work-status') {
        return <div className="sk-page-admin"><WorkRowsSkeleton head /></div>;
    }
    return <div className="sk-page-text">불러오는 중...</div>;
}
