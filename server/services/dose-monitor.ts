import type { DoseSchedule, Medication } from "@shared/schema";
import { storage } from "../storage";
import { sendPushToUsers } from "./push";

const CHECK_INTERVAL_MS = 60 * 1000;
export const MISSED_GRACE_MS = 60 * 60 * 1000;

let monitorHandle: ReturnType<typeof setInterval> | null = null;

function getDueTime(lastTakenMillis: number, intervalInHours: number): number {
    return lastTakenMillis + intervalInHours * 60 * 60 * 1000;
}

async function getMastersAndControllersForDependent(dependentId: string): Promise<string[]> {
    const conns = await storage.getConnectionsByDependent(dependentId);
    const acceptedMasterIds = conns.filter((conn) => conn.status === "ACCEPTED").map((conn) => conn.masterId);
    const recipients = new Set<string>(acceptedMasterIds);

    for (const masterId of acceptedMasterIds) {
        const masterConns = await storage.getConnectionsByMaster(masterId);
        const accepted = masterConns.filter((conn) => conn.status === "ACCEPTED");

        for (const conn of accepted) {
            const linkedUser = await storage.getUserById(conn.dependentId);
            if (linkedUser?.role === "CONTROLLER") {
                recipients.add(linkedUser.id);
            }
        }
    }

    return Array.from(recipients);
}

async function processDueMedication(
    medication: Medication,
    dueTime: number,
    duePending: DoseSchedule | undefined,
    alreadyMissed: boolean,
): Promise<void> {
    if (!duePending && !alreadyMissed) {
        await storage.createSchedule({
            medId: medication.id,
            timeMillis: dueTime,
            status: "PENDING",
            confirmedAt: null,
            ownerId: medication.ownerId,
        });

        await storage.createNotification({
            userId: medication.ownerId,
            type: "DOSE_DUE",
            title: "Hora do medicamento",
            message: `Está na hora do remédio ${medication.name}.`,
            relatedId: medication.id,
        });

        await sendPushToUsers([medication.ownerId], {
            title: "Hora do medicamento",
            body: `Está na hora do remédio ${medication.name}.`,
            data: { type: "DOSE_DUE", relatedId: medication.id },
        });
        return;
    }

    if (!duePending) return;
    if (Date.now() < dueTime + MISSED_GRACE_MS) return;
    await storage.updateScheduleStatus(duePending.id, "MISSED");

    const dependent = await storage.getUserById(medication.ownerId);
    if (!dependent || dependent.role !== "DEPENDENT") return;

    const recipients = await getMastersAndControllersForDependent(dependent.id);
    if (recipients.length === 0) return;

    const title = "Dose em atraso";
    const message = `${dependent.name}: dose de ${medication.name} em atraso.`;

    await Promise.all(
        recipients.map((userId) =>
            storage.createNotification({
                userId,
                type: "DOSE_MISSED",
                title,
                message,
                relatedId: medication.id,
            })
        )
    );

    await sendPushToUsers(recipients, {
        title,
        body: message,
        data: { type: "DOSE_MISSED", relatedId: medication.id, dependentId: dependent.id },
    });
}

let runningCycle: Promise<void> | null = null;

// Chamadas simultâneas compartilham o mesmo ciclo, para não duplicar avisos.
export function runDoseMonitorCycle(): Promise<void> {
    runningCycle ??= checkAllMedications().finally(() => {
        runningCycle = null;
    });
    return runningCycle;
}

// Poucas consultas por ciclo, qualquer que seja o número de remédios: o histórico
// não é carregado, para caber nos limites de hospedagem e banco gratuitos.
async function checkAllMedications(): Promise<void> {
    const [meds, lastTaken] = await Promise.all([
        storage.getAllMedications(),
        storage.getLastTakenTimes(),
    ]);

    const now = Date.now();
    const due = meds.flatMap((medication) => {
        const last = lastTaken.get(medication.id);
        if (last === undefined) return [];
        const dueTime = getDueTime(last, medication.intervalInHours);
        return dueTime > now ? [] : [{ medication, dueTime }];
    });
    if (due.length === 0) return;

    const open = await storage.getSchedulesAtTimes(due.map((item) => item.dueTime));

    for (const { medication, dueTime } of due) {
        const matches = open.filter(
            (schedule) => schedule.medId === medication.id && schedule.timeMillis === dueTime,
        );
        try {
            await processDueMedication(
                medication,
                dueTime,
                matches.find((schedule) => schedule.status === "PENDING"),
                matches.some((schedule) => schedule.status === "MISSED"),
            );
        } catch (error) {
            console.error("Dose monitor medication cycle error:", medication.id, error);
        }
    }
}

export function startDoseMonitor(): void {
    // Em hospedagem que dorme, quem dispara o ciclo é POST /api/cron/dose-check.
    if (monitorHandle || process.env.DOSE_MONITOR_MODE === "cron") return;

    runDoseMonitorCycle().catch((error) => {
        console.error("Dose monitor initial cycle error:", error);
    });

    monitorHandle = setInterval(() => {
        runDoseMonitorCycle().catch((error) => {
            console.error("Dose monitor recurring cycle error:", error);
        });
    }, CHECK_INTERVAL_MS);
}
