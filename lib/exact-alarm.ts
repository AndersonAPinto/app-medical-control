import { AppState, Linking, Platform } from "react-native";
import { restoreReminders } from "@/lib/session-cleanup";

/** Android 12+ tem o ajuste "Alarmes e lembretes"; no 14+ ele vem desligado. */
export const hasExactAlarmSetting = Platform.OS === "android" && Number(Platform.Version) >= 31;

export async function openExactAlarmSettings(): Promise<void> {
  // Só os lembretes agendados depois da permissão usam o horário exato: recria na volta.
  let leftApp = false;
  const subscription = AppState.addEventListener("change", (state) => {
    if (state !== "active") {
      leftApp = true;
    } else if (leftApp) {
      subscription.remove();
      restoreReminders();
    }
  });

  try {
    await Linking.sendIntent("android.settings.REQUEST_SCHEDULE_EXACT_ALARM");
  } catch {
    await Linking.openSettings();
  }
}
