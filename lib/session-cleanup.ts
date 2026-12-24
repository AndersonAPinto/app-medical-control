import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { apiRequest, queryClient } from "@/lib/query-client";
import { clearAllNotifications, scheduleNextDoseNotification } from "@/lib/push-notifications";
import { signOutGoogle } from "@/lib/google-auth";

const PUSH_TOKEN_KEY = "toma.pushToken";
const PENDING_LOGOUT_KEY = "toma.pendingLogout";
const TIMEOUT_MS = 5000;

function withTimeout<T>(promise: Promise<T>): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), TIMEOUT_MS)),
  ]);
}

export function rememberPushToken(token: string): Promise<void> {
  return AsyncStorage.setItem(PUSH_TOKEN_KEY, token);
}

export async function hasPendingLogout(): Promise<boolean> {
  return (await AsyncStorage.getItem(PENDING_LOGOUT_KEY)) !== null;
}

export function cancelPendingLogout(): Promise<void> {
  return AsyncStorage.removeItem(PENDING_LOGOUT_KEY);
}

/**
 * Encerra a sessão no servidor. Se não der (sem internet), deixa a saída marcada
 * para ser concluída na próxima abertura, sem restaurar a conta.
 */
export async function requestServerLogout(): Promise<void> {
  await AsyncStorage.setItem(PENDING_LOGOUT_KEY, "1");
  try {
    const pushToken = await AsyncStorage.getItem(PUSH_TOKEN_KEY);
    await withTimeout(apiRequest("POST", "/api/auth/logout", pushToken ? { pushToken } : undefined));
    await AsyncStorage.multiRemove([PUSH_TOKEN_KEY, PENDING_LOGOUT_KEY]);
  } catch (error) {
    console.log("Saída do servidor pendente:", error);
  }
}

async function logOutPurchases(): Promise<void> {
  if (Platform.OS === "web") return;
  const Purchases = require("react-native-purchases").default;
  await Purchases.logOut();
}

/** Remove do aparelho tudo o que pertence à conta que saiu. */
export async function clearDeviceData(): Promise<void> {
  queryClient.clear();
  await Promise.allSettled([
    clearAllNotifications(),
    withTimeout(signOutGoogle()),
    withTimeout(logOutPurchases()),
  ]);
}

/** A saída apaga os lembretes locais; ao entrar de novo eles são recriados. */
export async function restoreReminders(): Promise<void> {
  try {
    const res = await apiRequest("GET", "/api/medications");
    const meds: { id: string; name: string; intervalInHours: number; lastDoseAt: number | null }[] =
      await res.json();
    await clearAllNotifications();
    for (const med of meds) {
      if (!med.lastDoseAt) continue;
      await scheduleNextDoseNotification(med.id, med.name, med.lastDoseAt + med.intervalInHours * 60 * 60 * 1000);
    }
  } catch (error) {
    console.log("Lembretes não recriados:", error);
  }
}
