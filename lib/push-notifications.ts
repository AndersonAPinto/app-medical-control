import Constants from "expo-constants";
import { apiRequest } from "@/lib/query-client";

// expo-notifications is not supported in Expo Go on SDK 53+
// Only load when running in a development build or production
const isExpoGo = Constants.executionEnvironment === "storeClient";

let Notifications: typeof import("expo-notifications") | null = null;

if (!isExpoGo) {
    Notifications = require("expo-notifications");

    Notifications!.setNotificationHandler({
        handleNotification: async () => ({
            shouldShowBanner: true,
            shouldShowList: true,
            shouldPlaySound: true,
            shouldSetBadge: true,
        }),
    });
}

function getProjectId(): string | undefined {
    return (
        Constants.expoConfig?.extra?.eas?.projectId ||
        Constants.easConfig?.projectId ||
        undefined
    );
}

export async function registerForPushNotificationsAsync(): Promise<string | null> {
    if (!Notifications) return null;

    try {
        const settings = await Notifications.getPermissionsAsync();
        let finalStatus = settings.status;

        if (finalStatus !== "granted") {
            const requested = await Notifications.requestPermissionsAsync();
            finalStatus = requested.status;
        }

        if (finalStatus !== "granted") {
            return null;
        }

        await Notifications.setNotificationChannelAsync("default", {
            name: "Default",
            importance: Notifications.AndroidImportance.MAX,
            vibrationPattern: [0, 250, 250, 250],
            lightColor: "#0D9488",
        });

        const tokenResult = await Notifications.getExpoPushTokenAsync({
            projectId: getProjectId(),
        });

        return tokenResult.data || null;
    } catch (error) {
        console.error("Push registration failed:", error);
        return null;
    }
}

export async function scheduleNextDoseNotification(
    medicationId: string,
    medicationName: string,
    triggerTimeMillis: number
): Promise<string | null> {
    if (!Notifications) return null;

    try {
        const settings = await Notifications.getPermissionsAsync();
        if (settings.status !== "granted") {
            return null;
        }

        const date = new Date(triggerTimeMillis);

        if (date.getTime() <= Date.now()) {
            return null;
        }

        const identifier = await Notifications.scheduleNotificationAsync({
            content: {
                title: "Hora do Medicamento",
                body: `Está na hora do remédio ${medicationName}.`,
                data: { type: "DOSE_DUE", relatedId: medicationId, medicationId },
                sound: true,
                priority: Notifications.AndroidNotificationPriority.MAX,
            },
            trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date },
        });

        return identifier;
    } catch (error) {
        console.error("Failed to schedule local notification:", error);
        return null;
    }
}

export async function cancelMedicationNotifications(medicationId: string): Promise<void> {
    if (!Notifications) return;

    try {
        const scheduledNotifications = await Notifications.getAllScheduledNotificationsAsync();
        const toCancel = scheduledNotifications.filter(
            (notification) => notification.content.data?.medicationId === medicationId
        );

        for (const notification of toCancel) {
            await Notifications.cancelScheduledNotificationAsync(notification.identifier);
        }
    } catch (error) {
        console.error("Failed to cancel local notifications:", error);
    }
}

/** Apaga lembretes agendados, avisos na bandeja e o contador do ícone. */
export async function clearAllNotifications(): Promise<void> {
    if (!Notifications) return;

    await Promise.allSettled([
        Notifications.cancelAllScheduledNotificationsAsync(),
        Notifications.dismissAllNotificationsAsync(),
        Notifications.setBadgeCountAsync(0),
    ]);
}

/** Reagenda o lembrete após uma dose, com o nome e o intervalo do próprio remédio. */
export async function rescheduleAfterDose(medicationId: string, takenAt: number = Date.now()): Promise<void> {
    await cancelMedicationNotifications(medicationId);

    try {
        const res = await apiRequest("GET", `/api/medications/${medicationId}`);
        const med: { name: string; intervalInHours: number } = await res.json();
        await scheduleNextDoseNotification(medicationId, med.name, takenAt + med.intervalInHours * 60 * 60 * 1000);
    } catch (error) {
        // Sem os dados do remédio, melhor não agendar um horário errado: o push do servidor cobre.
        console.error("Failed to reschedule reminder:", error);
    }
}

/**
 * Refaz o lembrete a partir da última dose registrada. Sem dose registrada, só agenda se
 * `countFromNow`, como no cadastro.
 */
export async function rescheduleFromHistory(medicationId: string, countFromNow = false): Promise<void> {
    await cancelMedicationNotifications(medicationId);

    try {
        const res = await apiRequest("GET", "/api/medications");
        const meds: { id: string; name: string; intervalInHours: number; lastDoseAt: number | null }[] = await res.json();
        const med = meds.find((item) => item.id === medicationId);
        const from = med?.lastDoseAt ?? (countFromNow ? Date.now() : null);
        if (med && from !== null) {
            await scheduleNextDoseNotification(med.id, med.name, from + med.intervalInHours * 60 * 60 * 1000);
        }
    } catch (error) {
        console.error("Failed to reschedule reminder:", error);
    }
}
