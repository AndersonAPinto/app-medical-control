import { nextDoseAt } from "@shared/dose-time";

type DoseNotice = { type: string; relatedId?: string | null; createdAt?: string | Date | null };
type DoseMed = { id: string; intervalInHours: number; lastDoseAt?: number | null };

const isDoseNotification = (item: DoseNotice) => item.type === "DOSE_DUE" || item.type === "DOSE_MISSED";

/**
 * O que mostrar num aviso de dose: "due" (botões), "done" (já registrada) ou nada.
 * Só o aviso mais recente de cada remédio da própria pessoa responde.
 */
export function getDoseAction(notification: DoseNotice, all: DoseNotice[], meds: DoseMed[]): "due" | "done" | null {
  if (!isDoseNotification(notification)) return null;
  const med = meds.find((item) => item.id === notification.relatedId);
  if (!med) return null;

  const createdAt = new Date(notification.createdAt!).getTime();
  const hasNewer = all.some(
    (item) => isDoseNotification(item) && item.relatedId === med.id && new Date(item.createdAt!).getTime() > createdAt,
  );
  if (hasNewer) return null;

  const early = 5 * 60 * 1000;
  return !med.lastDoseAt || Date.now() >= nextDoseAt(med.lastDoseAt, med.intervalInHours) - early ? "due" : "done";
}
