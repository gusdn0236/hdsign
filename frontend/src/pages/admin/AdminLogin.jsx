import { useState } from "react";
import { Navigate, useNavigate, useLocation, Link } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { loginApi } from "../../api/auth";
import "./AdminLogin.css";

// to·back = 휴대폰 매출분석처럼 다른 화면 안에서 로그인만 받을 때
export default function AdminLogin({ to, back = "/", backLabel = "← 메인 사이트로 돌아가기" } = {}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const { login, isAdmin } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  // 로그인 화면으로 튕겨 오기 전 가려던 관리자 주소(없으면 발주관리)
  const from = location.state?.from;
  const backTo = to ? to : from?.pathname?.startsWith("/admin") && from.pathname !== "/admin/login"
    ? `${from.pathname}${from.search || ""}`
    : "/admin/orders";

  if (isAdmin) {
    return <Navigate to={backTo} replace />;
  }

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const { token } = await loginApi(username, password);
      login(token);
      navigate(backTo, { replace: true });
    } catch (err) {
      setError(err.message || "로그인에 실패했습니다.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="admin-login-page">
      <div className="admin-login-card">
        <div className="admin-login-logo">
          <h1>관리자 로그인</h1>
          <p>HD Sign 관리자 전용 페이지입니다</p>
        </div>
        <form className="admin-login-form" onSubmit={handleSubmit}>
          {error && <div className="login-error">{error}</div>}
          <div className="form-group">
            <label htmlFor="username">아이디</label>
            <input id="username" type="text" value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="관리자 아이디" autoComplete="username" required />
          </div>
          <div className="form-group">
            <label htmlFor="password">비밀번호</label>
            <input id="password" type="password" value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="비밀번호" autoComplete="current-password" required />
          </div>
          <button type="submit" className="login-btn" disabled={loading}>
            {loading ? "로그인 중..." : "로그인"}
          </button>
        </form>
        <Link to={back} className="back-link">{backLabel}</Link>
      </div>
    </div>
  );
}
