import { useEffect, useLayoutEffect } from 'react';
import { Navigate, useNavigate, useNavigationType } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { getStoredWorker } from '../../data/workerStorage.js';
import { getAdminMode } from '../../data/adminWorkers.js';
import { startAtTop } from '../../utils/startAtTop.js';
import AdminLogin from '../admin/AdminLogin.jsx';
import SalesAnalytics from '../admin/analytics/SalesAnalytics.tsx';

const LIST = '/m/worksheets';

/** 휴대폰 매출분석 — 관리자모드의 [매출분석]. 매출은 서버가 관리자 로그인에게만 주므로 로그인은 그대로 거친다. */
export default function MobileAnalytics() {
    const { isAdmin, loading, logout } = useAuth();
    const navigate = useNavigate();
    const how = useNavigationType();
    useLayoutEffect(() => {
        return how === 'POP' ? undefined : startAtTop();
        // 들어온 순간과 로그인 직후에만
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isAdmin]);
    // 앞 화면(로그인·지시서)에서 확대된 채로 들어와도 화면에 딱 맞게 — 배율을 1로 묶었다가 풀어 준다(손가락 확대는 그대로 됨).
    useEffect(() => {
        const meta = document.querySelector('meta[name="viewport"]');
        if (!meta) return undefined;
        const original = meta.getAttribute('content') || '';
        meta.setAttribute('content', 'width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=1, viewport-fit=cover');
        const restore = () => meta.setAttribute('content', original);
        const t = setTimeout(restore, 400);
        return () => { clearTimeout(t); restore(); };
    }, [isAdmin]);
    if (!getAdminMode(getStoredWorker())) return <Navigate to={LIST} replace />;
    if (loading) return null;
    if (!isAdmin) return <AdminLogin to="/m/analytics" back={LIST} backLabel="← 작업 지시서로 돌아가기" />;
    return (
        <SalesAnalytics
            onExit={() => navigate(LIST)}
            onExpired={logout}
            onWorksheet={(no) => navigate(`${LIST}/${encodeURIComponent(no)}`, { state: { goBack: true } })}
        />
    );
}
