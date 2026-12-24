import React, { createContext, useContext, useState, useEffect, useMemo, ReactNode } from "react";
import { apiRequest, getApiUrl } from "@/lib/query-client";
import { fetch } from "expo/fetch";
import { registerForPushNotificationsAsync } from "@/lib/push-notifications";
import {
  cancelPendingLogout,
  clearDeviceData,
  hasPendingLogout,
  rememberPushToken,
  requestServerLogout,
  restoreReminders,
} from "@/lib/session-cleanup";

interface UserProfile {
  id: string;
  name: string;
  email: string;
  role: string;
  planType: string;
  subscriptionStatus?: string;
  subscriptionInterval?: "monthly" | "yearly" | null;
  subscriptionProductId?: string | null;
  subscriptionEntitlementId?: string | null;
  revenueCatCustomerId?: string | null;
  subscriptionStore?: string | null;
  subscriptionWillRenew?: boolean;
  subscriptionStartedAt?: string | null;
  subscriptionExpiresAt?: string | null;
  subscriptionCanceledAt?: string | null;
  subscriptionLastEventAt?: string | null;
  googleId?: string | null;
  emailVerifiedAt?: string | null;
  linkedMasterId: string | null;
  avatarUrl?: string | null;
}

interface AuthContextValue {
  user: UserProfile | null;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (name: string, email: string, password: string, role: string) => Promise<void>;
  loginWithGoogle: (idToken: string, role?: string) => Promise<void>;
  logout: () => Promise<void>;
  deleteAccount: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const refreshUser = async () => {
    try {
      // Saída feita sem internet: conclui no servidor e não restaura a conta.
      if (await hasPendingLogout()) {
        await requestServerLogout();
        setUser(null);
        return;
      }
      const baseUrl = getApiUrl();
      const url = new URL("/api/auth/me", baseUrl);
      const res = await fetch(url.toString(), { credentials: "include" });
      if (res.ok) {
        const data = await res.json();
        setUser(data);
      } else {
        setUser(null);
      }
    } catch {
      setUser(null);
    }
  };

  useEffect(() => {
    refreshUser().finally(() => setIsLoading(false));
  }, []);

  useEffect(() => {
    if (!user?.id) return;

    let cancelled = false;

    const registerPushToken = async () => {
      const token = await registerForPushNotificationsAsync();
      if (!token || cancelled) return;

      try {
        await rememberPushToken(token);
        await apiRequest("POST", "/api/push-tokens", { token });
      } catch (error) {
        console.error("Failed to register push token:", error);
      }
    };

    registerPushToken();

    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  const startSession = async (res: Awaited<ReturnType<typeof apiRequest>>) => {
    const data = await res.json();
    await cancelPendingLogout();
    setUser(data);
    void restoreReminders();
  };

  const login = async (email: string, password: string) => {
    await startSession(await apiRequest("POST", "/api/auth/login", { email, password }));
  };

  const register = async (name: string, email: string, password: string, role: string) => {
    await startSession(await apiRequest("POST", "/api/auth/register", { name, email, password, role }));
  };

  const loginWithGoogle = async (idToken: string, role?: string) => {
    await startSession(await apiRequest("POST", "/api/auth/google", { idToken, role }));
  };

  const logout = async () => {
    await requestServerLogout();
    setUser(null);
    await clearDeviceData();
  };

  const deleteAccount = async () => {
    await apiRequest("DELETE", "/api/auth/account");
    setUser(null);
    await clearDeviceData();
  };

  const value = useMemo(
    () => ({ user, isLoading, login, register, loginWithGoogle, logout, deleteAccount, refreshUser }),
    [user, isLoading]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
