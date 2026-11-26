// src/auth/AuthContext.tsx
import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, apiFetch } from "../api/http";
import { clearToken, getToken, setToken } from "./storage";

export type User = {
  id: number;
  email?: string | null;
  username: string;
  name: string;
  role: "ADMIN" | "STAFF" | "COUNTER" | "MULTI_COUNTER" | "PRODUCTION";
  branchId: number | null;
  branchName: string | null;
  accessibleBranchIds?: number[];
  allowedProductIds?: number[];
};

type AuthContextValue = {
  user: User | null;
  loading: boolean;
  token: string | null;
  login: (username: string, password: string) => Promise<User>; // 👈 devuelve user
  logout: () => void;
  refreshMe: () => Promise<User | null>;
};

// Renovación deslizante del JWT (expira en 7d): mientras la sesión se use, el
// token se re-emite y nunca caduca solo por el paso del tiempo.
const TOKEN_REFRESH_INTERVAL_MS = 60 * 60 * 1000;
const TOKEN_REFRESH_MIN_GAP_MS = 5 * 60 * 1000;

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [token, setTokenState] = useState<string | null>(() => getToken());
  const [loading, setLoading] = useState(true);
  const lastTokenRefreshAt = useRef(0);

  async function refreshMe(): Promise<User | null> {
    const t = getToken();
    setTokenState(t);

    if (!t) {
      setUser(null);
      return null;
    }

    try {
      const data = await apiFetch<{ user: User }>("/me");
      setUser(data.user);
      return data.user;
    } catch (e) {
      // SOLO cerrar sesión si el token es inválido
      if (e instanceof ApiError && e.status === 401) {
        clearToken();
        setTokenState(null);
        setUser(null);
      }

      return null;
    }
  }

  // Falla en silencio: si no se pudo renovar, se sigue con el token actual
  // hasta que expire o hasta el siguiente intento exitoso.
  async function refreshToken() {
    if (!getToken()) return;
    if (Date.now() - lastTokenRefreshAt.current < TOKEN_REFRESH_MIN_GAP_MS) return;
    lastTokenRefreshAt.current = Date.now();

    try {
      const data = await apiFetch<{ token: string }>("/auth/refresh", { method: "POST" });
      setToken(data.token);
      setTokenState(data.token);
    } catch {
      // Ignorado a propósito.
    }
  }

  async function login(username: string, password: string): Promise<User> {
    const data = await apiFetch<{ token: string; user: User }>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    });

    setToken(data.token);
    setTokenState(data.token);

    // Si tu /auth/login ya trae user, úsalo directo:
    setUser(data.user);
    return data.user;

    // Si prefieres siempre validar contra /me, cambia por:
    // setToken(data.token);
    // setTokenState(data.token);
    // const me = await refreshMe();
    // if (!me) throw new Error("No se pudo cargar el usuario");
    // return me;
  }

  function logout() {
    clearToken();
    setTokenState(null);
    setUser(null);
  }

  useEffect(() => {
    (async () => {
      try {
        await refreshMe();
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!user) return;

    void refreshToken();
    const intervalId = window.setInterval(() => void refreshToken(), TOKEN_REFRESH_INTERVAL_MS);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void refreshToken();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
    // Solo depende de si hay sesión, no de cada cambio del objeto user.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  const value = useMemo<AuthContextValue>(
    () => ({ user, loading, token, login, logout, refreshMe }),
    [user, loading, token]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth debe usarse dentro de <AuthProvider>");
  return ctx;
}
