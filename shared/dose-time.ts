// Regras do horário em que a dose foi tomada, usadas pelo app e pelo servidor.
const MINUTE_MS = 60 * 1000;

/** Até quanto tempo atrás uma dose pode ser registrada. */
export const MAX_BACKDATE_MS = 48 * 60 * MINUTE_MS;

export type TakenAtError = "FUTURE" | "TOO_OLD" | "BEFORE_LAST_DOSE";

export function validateTakenAt(takenAt: number, now: number, lastDoseAt: number | null): TakenAtError | null {
  // Um minuto de folga para relógios de aparelho levemente adiantados.
  if (takenAt > now + MINUTE_MS) return "FUTURE";
  if (takenAt < now - MAX_BACKDATE_MS) return "TOO_OLD";
  if (lastDoseAt !== null && takenAt <= lastDoseAt) return "BEFORE_LAST_DOSE";
  return null;
}

/** Horário de um dia relativo a hoje (0 = hoje, -1 = ontem), no fuso do aparelho. */
export function timeOnDay(dayOffset: number, minutesOfDay: number, now: number): number {
  const date = new Date(now);
  date.setDate(date.getDate() + dayOffset);
  date.setHours(Math.floor(minutesOfDay / 60), minutesOfDay % 60, 0, 0);
  return date.getTime();
}

export function nextDoseAt(takenAt: number, intervalInHours: number): number {
  return takenAt + intervalInHours * 60 * MINUTE_MS;
}
