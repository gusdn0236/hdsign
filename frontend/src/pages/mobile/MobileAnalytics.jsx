import { useLayoutEffect } from 'react';
import { Navigate, useNavigate, useNavigationType } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { getStoredWorker } from '../../data/workerStorage.js';
import { getAdminMode } from '../../data/adminWorkers.js';
import AdminLogin from '../admin/AdminLogin.jsx';
import SalesAnalytics from '../admin/analytics/SalesAnalytics.tsx';

const LIST = '/m/worksheets';

/** 휴대폰 매출분석 — 관리자모드의 [매출분석]. 매출은 서버가 관리자 로그인에게만 주므로 로그인은 그대로 거친다. */
export default function MobileAnalytics() {
    const { isAdmin, loading, logout } = useAuth();
    const navigate = useNavigate();
    const how = useNavigationType();
    useLayoutEffect(() => {
        if (how !== 'POP') window.scrollTo({ top: 0, behavior: 'instant' });
        // 들어온 순간에만
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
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
