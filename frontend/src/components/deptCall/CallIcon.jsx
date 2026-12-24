const PATHS = {
    bell: <><path d="M6 9.5a6 6 0 0 1 12 0c0 5 2 6.5 2 6.5H4s2-1.500 2-6.500Z" /><path d="M10 19.500a2.200 2.200 0 0 0 4 0" /></>,
    call: <><path d="M4 10v4h3.500L13 18.500v-13L7.500 10H4Z" /><path d="M16.500 9a4.200 4.200 0 0 1 0 6M19 6.500a8 8 0 0 1 0 11" /></>,
    check: <path d="m5 12.500 4.700 4.700L19.500 7.300" />,
    clock: <><circle cx="12" cy="12" r="8.500" /><path d="M12 7.500V12l3 2" /></>,
    close: <path d="m6.500 6.500 11 11m0-11-11 11" />,
};

/** 호출 창 공용 선 아이콘 */
export default function CallIcon({ name }) {
    return (
        <svg className="dc-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{PATHS[name]}</svg>
    );
}
