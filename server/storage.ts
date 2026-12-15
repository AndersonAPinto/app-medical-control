import {
  type User,
  type InsertUser,
  type Medication,
  type InsertMedication,
  type DoseSchedule,
  type Connection,
  type Notification,
  type PushToken,
  users,
  medications,
  doseSchedules,
  connections,
  notifications,
  pushTokens,
  passwordResetTokens,
} from "@shared/schema";
import { drizzle } from "drizzle-orm/neon-serverless";
import { eq, and, or, inArray, desc, sql } from "drizzle-orm";
import ws from "ws";
import { Pool, neonConfig } from "@neondatabase/serverless";

neonConfig.webSocketConstructor = ws;

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL must be set.");
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
export const db = drizzle(pool);

export interface IStorage {
  createUser(user: InsertUser & { password?: string; googleId?: string }): Promise<User>;
  getUserByEmail(email: string): Promise<User | undefined>;
  getUserById(id: string): Promise<User | undefined>;
  getUserByGoogleId(googleId: string): Promise<User | undefined>;
  updateUser(
    id: string,
    data: Partial<
      Pick<
        User,
        | "name"
        | "email"
        | "role"
        | "planType"
        | "subscriptionStatus"
        | "subscriptionInterval"
        | "subscriptionProductId"
        | "subscriptionEntitlementId"
        | "revenueCatCustomerId"
        | "subscriptionStore"
        | "subscriptionWillRenew"
        | "subscriptionStartedAt"
        | "subscriptionExpiresAt"
        | "subscriptionCanceledAt"
        | "subscriptionLastEventAt"
        | "googleId"
      >
    >
  ): Promise<User>;
  getMedicationsByOwner(ownerId: string): Promise<Medication[]>;
  getAllMedications(): Promise<Medication[]>;
  getMedicationById(id: string): Promise<Medication | undefined>;
  createMedication(med: InsertMedication & { ownerId: string }): Promise<Medication>;
  updateMedication(id: string, ownerId: string, data: Partial<Pick<Medication, "name" | "dosage" | "currentStock" | "alertThreshold" | "intervalInHours">>): Promise<Medication>;
  deleteMedication(id: string, ownerId: string): Promise<void>;
  updateMedicationStock(id: string, newStock: number): Promise<void>;
  getSchedulesByOwner(ownerId: string): Promise<DoseSchedule[]>;
  getScheduleById(id: string): Promise<DoseSchedule | undefined>;
  getLastTakenTimes(): Promise<Map<string, number>>;
  getSchedulesAtTimes(times: number[]): Promise<DoseSchedule[]>;
  getConfirmedSchedulesByOwner(ownerId: string): Promise<DoseSchedule[]>;
  createSchedule(schedule: Omit<DoseSchedule, "id">): Promise<DoseSchedule>;
  updateScheduleStatus(id: string, status: string, confirmedAt?: number): Promise<void>;
  createConnection(masterId: string, dependentId: string): Promise<Connection>;
  getConnectionsByMaster(masterId: string): Promise<Connection[]>;
  getConnectionsByDependent(dependentId: string): Promise<Connection[]>;
  getConnectionCount(masterId: string): Promise<number>;
  acceptConnection(id: string): Promise<void>;
  deleteConnection(id: string): Promise<void>;
  getDependentsForMaster(masterId: string): Promise<User[]>;
  createNotification(data: { userId: string; type: string; title: string; message: string; relatedId?: string }): Promise<Notification>;
  getNotificationsByUser(userId: string): Promise<Notification[]>;
  getUnreadCountByUser(userId: string): Promise<number>;
  markNotificationRead(id: string, userId: string): Promise<void>;
  markAllNotificationsRead(userId: string): Promise<void>;
  registerPushToken(userId: string, token: string): Promise<PushToken>;
  getPushTokensByUser(userId: string): Promise<PushToken[]>;
  deletePushToken(token: string): Promise<void>;
  updateUserAvatar(userId: string, avatarUrl: string | null): Promise<User>;
  updatePassword(userId: string, hashedPassword: string): Promise<void>;
  createPasswordResetCode(userId: string, code: string, expiresAt: Date): Promise<void>;
  getPasswordResetByUser(userId: string): Promise<{ id: string; userId: string; code: string; expiresAt: Date } | undefined>;
  deletePasswordResetCode(id: string): Promise<void>;
  deleteExpiredPasswordResetCodes(): Promise<void>;
  deleteAccount(userId: string): Promise<void>;
}

export class DatabaseStorage implements IStorage {
  async createUser(user: InsertUser & { password?: string; googleId?: string }): Promise<User> {
    const [created] = await db.insert(users).values(user).returning();
    return created;
  }

  async getUserByEmail(email: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.email, email));
    if (user) return user;
    const [other] = await db.select().from(users).where(sql`lower(${users.email}) = lower(${email})`);
    return other;
  }

  async getUserById(id: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.id, id));
    return user;
  }

  async getUserByGoogleId(googleId: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.googleId, googleId));
    return user;
  }

  async updateUser(
    id: string,
    data: Partial<
      Pick<
        User,
        | "name"
        | "email"
        | "role"
        | "planType"
        | "subscriptionStatus"
        | "subscriptionInterval"
        | "subscriptionProductId"
        | "subscriptionEntitlementId"
        | "revenueCatCustomerId"
        | "subscriptionStore"
        | "subscriptionWillRenew"
        | "subscriptionStartedAt"
        | "subscriptionExpiresAt"
        | "subscriptionCanceledAt"
        | "subscriptionLastEventAt"
        | "googleId"
      >
    >
  ): Promise<User> {
    const [updated] = await db.update(users).set(data).where(eq(users.id, id)).returning();
    return updated;
  }

  async getMedicationsByOwner(ownerId: string): Promise<Medication[]> {
    return db.select().from(medications).where(eq(medications.ownerId, ownerId));
  }

  async getAllMedications(): Promise<Medication[]> {
    return db.select().from(medications);
  }

  async getMedicationById(id: string): Promise<Medication | undefined> {
    const [med] = await db.select().from(medications).where(eq(medications.id, id));
    return med;
  }

  async createMedication(med: InsertMedication & { ownerId: string }): Promise<Medication> {
    const [created] = await db.insert(medications).values(med).returning();
    return created;
  }

  async updateMedication(id: string, ownerId: string, data: Partial<Pick<Medication, "name" | "dosage" | "currentStock" | "alertThreshold" | "intervalInHours">>): Promise<Medication> {
    const [updated] = await db.update(medications).set(data).where(and(eq(medications.id, id), eq(medications.ownerId, ownerId))).returning();
    return updated;
  }

  async deleteMedication(id: string, ownerId: string): Promise<void> {
    await db.delete(medications).where(and(eq(medications.id, id), eq(medications.ownerId, ownerId)));
  }

  async updateMedicationStock(id: string, newStock: number): Promise<void> {
    await db.update(medications).set({ currentStock: newStock }).where(eq(medications.id, id));
  }

  async getSchedulesByOwner(ownerId: string): Promise<DoseSchedule[]> {
    return db.select().from(doseSchedules).where(eq(doseSchedules.ownerId, ownerId));
  }

  async getLastTakenTimes(): Promise<Map<string, number>> {
    const rows = await db
      .select({ medId: doseSchedules.medId, last: sql<string>`max(${doseSchedules.timeMillis})` })
      .from(doseSchedules)
      .where(eq(doseSchedules.status, "TAKEN"))
      .groupBy(doseSchedules.medId);
    return new Map(rows.map((row) => [row.medId, Number(row.last)]));
  }

  async getSchedulesAtTimes(times: number[]): Promise<DoseSchedule[]> {
    return db.select().from(doseSchedules)
      .where(and(inArray(doseSchedules.status, ["PENDING", "MISSED"]), inArray(doseSchedules.timeMillis, times)));
  }

  async getScheduleById(id: string): Promise<DoseSchedule | undefined> {
    const [schedule] = await db.select().from(doseSchedules).where(eq(doseSchedules.id, id));
    return schedule;
  }

  async getConfirmedSchedulesByOwner(ownerId: string): Promise<DoseSchedule[]> {
    return db.select().from(doseSchedules)
      .where(and(eq(doseSchedules.ownerId, ownerId), eq(doseSchedules.status, "TAKEN")))
      .orderBy(desc(doseSchedules.confirmedAt));
  }

  async createSchedule(schedule: Omit<DoseSchedule, "id">): Promise<DoseSchedule> {
    const [created] = await db.insert(doseSchedules).values(schedule).returning();
    return created;
  }

  async updateScheduleStatus(id: string, status: string, confirmedAt?: number): Promise<void> {
    await db.update(doseSchedules).set({ status, confirmedAt: confirmedAt ?? null }).where(eq(doseSchedules.id, id));
  }

  async createConnection(masterId: string, dependentId: string): Promise<Connection> {
    const [created] = await db.insert(connections).values({ masterId, dependentId }).returning();
    return created;
  }

  async getConnectionsByMaster(masterId: string): Promise<Connection[]> {
    return db.select().from(connections).where(eq(connections.masterId, masterId));
  }

  async getConnectionsByDependent(dependentId: string): Promise<Connection[]> {
    return db.select().from(connections).where(eq(connections.dependentId, dependentId));
  }

  async getConnectionCount(masterId: string): Promise<number> {
    const conns = await db.select().from(connections).where(eq(connections.masterId, masterId));
    return conns.length;
  }

  async acceptConnection(id: string): Promise<void> {
    await db.update(connections).set({ status: "ACCEPTED" }).where(eq(connections.id, id));
  }

  async deleteConnection(id: string): Promise<void> {
    await db.delete(connections).where(eq(connections.id, id));
  }

  async getSchedulesByOwnerWithStatus(ownerId: string, statuses: string[]): Promise<DoseSchedule[]> {
    const allSchedules = await db.select().from(doseSchedules).where(eq(doseSchedules.ownerId, ownerId)).orderBy(desc(doseSchedules.timeMillis));
    return allSchedules.filter(s => statuses.includes(s.status));
  }

  async createNotification(data: { userId: string; type: string; title: string; message: string; relatedId?: string }): Promise<Notification> {
    const [created] = await db.insert(notifications).values(data).returning();
    return created;
  }

  async getNotificationsByUser(userId: string): Promise<Notification[]> {
    return db.select().from(notifications).where(eq(notifications.userId, userId)).orderBy(desc(notifications.createdAt));
  }

  async getUnreadCountByUser(userId: string): Promise<number> {
    const [result] = await db.select({ count: sql<number>`count(*)` }).from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.read, false)));
    return Number(result.count);
  }

  async markNotificationRead(id: string, userId: string): Promise<void> {
    await db.update(notifications).set({ read: true }).where(and(eq(notifications.id, id), eq(notifications.userId, userId)));
  }

  async markAllNotificationsRead(userId: string): Promise<void> {
    await db.update(notifications).set({ read: true }).where(eq(notifications.userId, userId));
  }

  async registerPushToken(userId: string, token: string): Promise<PushToken> {
    const [existing] = await db.select().from(pushTokens).where(and(eq(pushTokens.userId, userId), eq(pushTokens.token, token)));
    if (existing) return existing;
    const [created] = await db.insert(pushTokens).values({ userId, token }).returning();
    return created;
  }

  async getPushTokensByUser(userId: string): Promise<PushToken[]> {
    return db.select().from(pushTokens).where(eq(pushTokens.userId, userId));
  }

  async deletePushToken(token: string): Promise<void> {
    await db.delete(pushTokens).where(eq(pushTokens.token, token));
  }

  async updateUserAvatar(userId: string, avatarUrl: string | null): Promise<User> {
    const [updated] = await db.update(users).set({ avatarUrl }).where(eq(users.id, userId)).returning();
    return updated;
  }

  async updatePassword(userId: string, hashedPassword: string): Promise<void> {
    await db.update(users).set({ password: hashedPassword }).where(eq(users.id, userId));
  }

  async createPasswordResetCode(userId: string, code: string, expiresAt: Date): Promise<void> {
    await db.delete(passwordResetTokens).where(eq(passwordResetTokens.userId, userId));
    await db.insert(passwordResetTokens).values({ userId, code, expiresAt });
  }

  async getPasswordResetByUser(userId: string): Promise<{ id: string; userId: string; code: string; expiresAt: Date } | undefined> {
    const [row] = await db.select().from(passwordResetTokens).where(eq(passwordResetTokens.userId, userId));
    if (!row) return undefined;
    return { id: row.id, userId: row.userId, code: row.code, expiresAt: row.expiresAt! };
  }

  async deletePasswordResetCode(id: string): Promise<void> {
    await db.delete(passwordResetTokens).where(eq(passwordResetTokens.id, id));
  }

  async deleteExpiredPasswordResetCodes(): Promise<void> {
    await db.delete(passwordResetTokens).where(sql`expires_at < now()`);
  }

  async deleteAccount(userId: string): Promise<void> {
    await db.transaction(async (tx) => {
      const ownConnections = or(eq(connections.masterId, userId), eq(connections.dependentId, userId));
      const meds = await tx.select({ id: medications.id }).from(medications).where(eq(medications.ownerId, userId));
      const conns = await tx.select({ id: connections.id }).from(connections).where(ownConnections);
      const relatedIds = [...meds, ...conns].map((row) => row.id);

      // Inclui avisos enviados a familiares que citam remédios desta pessoa.
      await tx.delete(notifications).where(
        or(
          eq(notifications.userId, userId),
          relatedIds.length > 0 ? inArray(notifications.relatedId, relatedIds) : undefined,
        ),
      );
      await tx.delete(doseSchedules).where(eq(doseSchedules.ownerId, userId));
      await tx.delete(medications).where(eq(medications.ownerId, userId));
      await tx.delete(connections).where(ownConnections);
      await tx.delete(pushTokens).where(eq(pushTokens.userId, userId));
      await tx.delete(passwordResetTokens).where(eq(passwordResetTokens.userId, userId));
      await tx.update(users).set({ linkedMasterId: null }).where(eq(users.linkedMasterId, userId));
      await tx.execute(sql`delete from "session" where sess->>'userId' = ${userId}`);
      await tx.delete(users).where(eq(users.id, userId));
    });
  }

  async getDependentsForMaster(masterId: string): Promise<User[]> {
    const conns = await this.getConnectionsByMaster(masterId);
    const acceptedConns = conns.filter(c => c.status === "ACCEPTED");
    const dependents: User[] = [];
    for (const conn of acceptedConns) {
      try {
        const user = await this.getUserById(conn.dependentId);
        if (user) dependents.push(user);
      } catch (err) {
        console.error(`Failed to fetch dependent ${conn.dependentId}:`, err);
      }
    }
    return dependents;
  }
}

export const storage = new DatabaseStorage();
