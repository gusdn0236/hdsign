import { createContext, useContext, useState, useEffect } from "react";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
    // ── 관리자 ──
    const [isAdmin, setIsAdmin] = useState(false);
    const [token, setToken]     = useState(null);
    const [loading, setLoading] = useState(true);

    // ── 거래처 ──
    const [clientUser, setClientUser]     = useState(null);
    const [clientToken, setClientToken]   = useState(null);
    const [clientLoading, setClientLoading] = useState(true);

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

        const clientStored = localStorage.getItem("clientToken");
        const clientUserStored = localStorage.getItem("clientUser");
        if (clientStored) {
            setClientToken(clientStored);
            if (clientUserStored) {
                try {
                    setClientUser(JSON.parse(clientUserStored));
                } catch {
                    setClientUser({});
                }
            } else {
                setClientUser({});
            }
        }
        setClientLoading(false);
        return () => { clearTimeout(timer); if (ch) ch.close(); };
    }, []);

    const login  = (jwt) => { sessionStorage.setItem("adminToken", jwt);  setToken(jwt);        setIsAdmin(true); };
    const logout = ()    => { sessionStorage.removeItem("adminToken"); sessionStorage.removeItem("sa-unlocked"); setToken(null); setIsAdmin(false); };

    const clientLogin  = (jwt, profile = {}) => {
        const normalizedProfile = profile && typeof profile === "object" ? profile : {};
        localStorage.setItem("clientToken", jwt);
        localStorage.setItem("clientUser", JSON.stringify(normalizedProfile));
        setClientToken(jwt);
        setClientUser(normalizedProfile);
    };
    const clientLogout = () => {
        localStorage.removeItem("clientToken");
        localStorage.removeItem("clientUser");
        setClientToken(null);
        setClientUser(null);
    };

    return (
        <AuthContext.Provider value={{
            isAdmin, token, login, logout, loading,
            clientUser, clientToken, clientLogin, clientLogout, clientLoading,
        }}>
            {children}
        </AuthContext.Provider>
    );
}

export function useAuth() { return useContext(AuthContext); }
