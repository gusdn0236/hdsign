import { createContext, useContext, useState, useEffect } from "react";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
    // ── 관리자 ──
    const [isAdmin, setIsAdmin] = useState(false);
    const [token, setToken]     = useState(null);
    const [loading, setLoading] = useState(true);

    // 관리자 로그인은 탭마다(sessionStorage) — 브라우저 다 닫으면 로그아웃되는 규칙은 그대로.
    // 다만 새 탭(워처 '작업 완료' 알림이 여는 작업현황 등)은 이미 로그인된 다른 탭에서 로그인을 빌려 온다.
    // BroadcastChannel = 같은 사이트(hdsigncraft.com) 탭끼리만 통함.
    useEffect(() => {
        let ch = null;
        try { ch = new BroadcastChannel("hd-admin-auth"); } catch { ch = null; }
        let timer = null;
        if (ch) {
            ch.onmessage = (e) => {
                const m = e.data || {};
                if (m.type === "ask") {
                    const t = sessionStorage.getItem("adminToken");
                    if (t) ch.postMessage({ type: "token", token: t });
                } else if (m.type === "token" && m.token && !sessionStorage.getItem("adminToken")) {
                    sessionStorage.setItem("adminToken", m.token);
                    setToken(m.token);
                    setIsAdmin(true);
                    clearTimeout(timer);
                    setLoading(false);
                }
            };
        }
        const adminStored = sessionStorage.getItem("adminToken");
        if (adminStored) {
            setToken(adminStored); setIsAdmin(true); setLoading(false);
        } else if (ch) {
            ch.postMessage({ type: "ask" });
            timer = setTimeout(() => setLoading(false), 400); // 열린 탭 없으면 0.4초 뒤 로그인 화면
        } else {
            setLoading(false);
        }

        // 거래처 로그인 폐기(2026-12-17) — 예전에 남은 거래처 로그인 정보는 지운다.
        try { localStorage.removeItem("clientToken"); localStorage.removeItem("clientUser"); } catch { /* ignore */ }
        return () => { clearTimeout(timer); if (ch) ch.close(); };
    }, []);

    const login  = (jwt) => { sessionStorage.setItem("adminToken", jwt);  setToken(jwt);        setIsAdmin(true); };
    const logout = ()    => { sessionStorage.removeItem("adminToken"); sessionStorage.removeItem("sa-unlocked"); setToken(null); setIsAdmin(false); };

    return (
        <AuthContext.Provider value={{
            isAdmin, token, login, logout, loading,
        }}>
            {children}
        </AuthContext.Provider>
    );
}

export function useAuth() { return useContext(AuthContext); }
