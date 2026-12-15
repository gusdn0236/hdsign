import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";

export default function PrivateRoute({ children }) {
  const { isAdmin, loading } = useAuth();
  const location = useLocation();
  if (loading) return null;
  // 로그인 뒤 원래 가려던 곳(예: 워처 완료 알림 → 작업현황 ?order=)으로 돌아오게 같이 넘김
  return isAdmin ? children : <Navigate to="/admin/login" replace state={{ from: location }} />;
}