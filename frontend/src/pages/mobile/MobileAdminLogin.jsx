import { useLocation } from 'react-router-dom';
import AdminLogin from '../admin/AdminLogin.jsx';

const LIST = '/m/worksheets';

/** 휴대폰 관리자모드의 로그인 — 명세서·견적 금액은 서버가 관리자에게만 준다. 끝나면 오던 화면으로. */
export default function MobileAdminLogin() {
    const to = useLocation().state?.to || LIST;
    return <AdminLogin to={to} back={to} backLabel="← 로그인하지 않고 돌아가기" />;
}
