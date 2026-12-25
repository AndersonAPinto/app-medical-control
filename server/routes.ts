import type { Express, Request, Response } from "express";
import { createServer, type Server } from "node:http";
import { storage } from "./storage";
import {
  insertUserSchema,
  loginSchema,
  updateProfileSchema,
  updateRoleSchema,
  insertMedicationSchema,
  updateMedicationSchema,
  insertConnectionSchema,
  googleAuthSchema,
  requestEmailCodeSchema,
  verifyEmailSchema,
  type User,
  type Medication,
} from "@shared/schema";
import { MAX_BACKDATE_MS, validateTakenAt } from "@shared/dose-time";
import { OAuth2Client } from "google-auth-library";
import bcrypt from "bcryptjs";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import { sendPushToUsers } from "./services/push";
import { sendCodeEmail } from "./services/email";
import { fetchSubscription } from "./services/revenuecat";
import { MISSED_GRACE_MS, runDoseMonitorCycle } from "./services/dose-monitor";
import { randomInt } from "node:crypto";
import {
  bearerToken,
  emailCodeLimiter,
  forgotPasswordLimiter,
  hashEmailCode,
  loginLimiter,
  resetPasswordLimiter,
  safeEqual,
  signupLimiter,
  verifyEmailLimiter,
} from "./security";

declare module "express-session" {
  interface SessionData {
    userId: string;
  }
}

function requireAuth(req: Request, res: Response, next: () => void) {
  if (!req.session.userId) {
    return res.status(401).json({ message: "Not authenticated" });
  }
  next();
}

const SESSION_SECRET = process.env.SESSION_SECRET || "medcontrol-secret-key";
const EMAIL_CODE_TTL_MS = 30 * 60 * 1000;
const EMAIL_CODE_MAX_ATTEMPTS = 5;

/** Cria uma sessão nova a cada login, para não herdar um ID conhecido por terceiros. */
function startSession(req: Request, userId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    req.session.regenerate((error) => {
      if (error) return reject(error);
      req.session.userId = userId;
      req.session.save((saveError) => (saveError ? reject(saveError) : resolve()));
    });
  });
}

async function sendEmailVerification(user: User, email: string): Promise<boolean> {
  const code = String(randomInt(100000, 1000000));
  await storage.saveEmailCode(
    user.id,
    email,
    hashEmailCode(user.id, code, SESSION_SECRET),
    new Date(Date.now() + EMAIL_CODE_TTL_MS),
  );
  return sendCodeEmail({
    to: email,
    name: user.name,
    subject: "Confirme seu e-mail - Toma Aí",
    instruction: "Use o código abaixo no aplicativo para confirmar este e-mail. Ele expira em 30 minutos.",
    code,
  });
}

/**
 * Conexões dão acesso a dados de saúde. Fica desligado até que o envio de e-mails
 * esteja confirmado e a tela de confirmação esteja nos aparelhos.
 */
function mustVerifyEmail(user: User): boolean {
  return process.env.REQUIRE_VERIFIED_EMAIL === "true" && !user.emailVerifiedAt;
}

const VERIFY_EMAIL_RESPONSE = {
  message: "Confirme seu e-mail em Perfil para usar as conexões.",
  requiresEmailVerification: true,
};

function isUniqueViolation(error: unknown): boolean {
  const { code, cause } = (error ?? {}) as { code?: string; cause?: { code?: string } };
  return code === "23505" || cause?.code === "23505";
}

const REVENUECAT_ENTITLEMENT_ID = process.env.REVENUECAT_ENTITLEMENT_ID || "premium";

function toDateOrNull(value: unknown): Date | null {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === "number") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  if (typeof value === "string") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

function inferInterval(
  productId?: string | null,
  preferred?: string | null,
): "monthly" | "yearly" | null {
  if (preferred === "monthly" || preferred === "yearly") return preferred;
  if (!productId) return null;
  const normalized = productId.toLowerCase();
  if (
    normalized.includes("year") ||
    normalized.includes("annual") ||
    normalized.includes("ano") ||
    normalized.includes("anual")
  ) {
    return "yearly";
  }
  if (
    normalized.includes("month") ||
    normalized.includes("mensal") ||
    normalized.includes("mes")
  ) {
    return "monthly";
  }
  return null;
}

function hasFutureExpiry(expiresAt: Date | null | undefined): boolean {
  return Boolean(expiresAt && expiresAt.getTime() > Date.now());
}

async function getMasterAndControllerRecipients(dependentId: string): Promise<string[]> {
  const dependentConns = await storage.getConnectionsByDependent(dependentId);
  const acceptedMasterIds = dependentConns
    .filter((conn) => conn.status === "ACCEPTED")
    .map((conn) => conn.masterId);
  const recipients = new Set<string>(acceptedMasterIds);

  for (const masterId of acceptedMasterIds) {
    const masterConns = await storage.getConnectionsByMaster(masterId);
    const acceptedConns = masterConns.filter((conn) => conn.status === "ACCEPTED");

    for (const conn of acceptedConns) {
      const maybeController = await storage.getUserById(conn.dependentId);
      if (maybeController?.role === "CONTROLLER") {
        recipients.add(maybeController.id);
      }
    }
  }

  return Array.from(recipients);
}

async function createInAppAndPushNotification(params: {
  userId: string;
  type: string;
  title: string;
  message: string;
  relatedId?: string;
}): Promise<void> {
  const { userId, type, title, message, relatedId } = params;
  await storage.createNotification({ userId, type, title, message, relatedId });
  await sendPushToUsers([userId], {
    title,
    body: message,
    data: { type, relatedId },
  });
}

/** Dose tomada no horário mas registrada depois deixa de contar como atrasada. */
async function clearMissedDose(med: Medication, lastTakenAt: number, takenAt: number): Promise<void> {
  // Pelas pendências posteriores à última dose, e não por um horário calculado:
  // o intervalo do remédio pode ter sido editado depois que o atraso foi marcado.
  const open = (await storage.getSchedulesByOwner(med.ownerId)).filter(
    (s) =>
      s.medId === med.id &&
      (s.status === "PENDING" || s.status === "MISSED") &&
      s.timeMillis > lastTakenAt &&
      takenAt <= s.timeMillis + MISSED_GRACE_MS,
  );
  const wasMissed = open.some((s) => s.status === "MISSED");
  for (const schedule of open) {
    await storage.updateScheduleStatus(schedule.id, "RESOLVED");
  }
  if (!wasMissed) return;

  // Os responsáveis já receberam o alerta de atraso: avisa que a dose foi tomada.
  const dependent = await storage.getUserById(med.ownerId);
  if (dependent?.role !== "DEPENDENT") return;
  for (const recipientId of await getMasterAndControllerRecipients(dependent.id)) {
    await createInAppAndPushNotification({
      userId: recipientId,
      type: "DOSE_REGISTERED",
      title: "Dose registrada",
      message: `${dependent.name}: a dose de ${med.name} não atrasou, só foi registrada depois.`,
      relatedId: med.id,
    });
  }
}

function resolvePlanTypeFromSubscription(
  isActiveNow: boolean,
  expiresAt: Date | null | undefined,
): "FREE" | "PREMIUM" {
  if (isActiveNow || hasFutureExpiry(expiresAt)) return "PREMIUM";
  return "FREE";
}

export async function registerRoutes(app: Express): Promise<Server> {
  const isProduction = process.env.NODE_ENV === "production";
  if (!process.env.SESSION_SECRET) {
    if (isProduction) {
      throw new Error("SESSION_SECRET must be set in production");
    }
    console.warn("WARNING: SESSION_SECRET not set. Using insecure default for development only.");
  }

  if (isProduction) {
    app.set("trust proxy", 1);
  }

  const PgSession = connectPgSimple(session);

  app.use(
    session({
      store: new PgSession({
        conString: process.env.DATABASE_URL,
        createTableIfMissing: true,
        // O padrão (15 min) acordaria o banco gratuito sem necessidade.
        pruneSessionInterval: 6 * 60 * 60,
      }),
      secret: SESSION_SECRET,
      name: "toma.sid",
      proxy: isProduction,
      resave: false,
      saveUninitialized: false,
      cookie: {
        secure: isProduction,
        httpOnly: true,
        maxAge: 30 * 24 * 60 * 60 * 1000,
        sameSite: "lax",
      },
    })
  );

  app.post("/api/cron/dose-check", async (req: Request, res: Response) => {
    const cronSecret = process.env.CRON_SECRET;
    if (!cronSecret) {
      return res.status(503).json({ message: "Cron not configured" });
    }
    if (!safeEqual(bearerToken(req), cronSecret)) {
      return res.status(401).json({ message: "Invalid cron token" });
    }
    try {
      await runDoseMonitorCycle();
      res.json({ ok: true });
    } catch (error) {
      console.error("Cron dose check error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.post("/api/auth/register", signupLimiter, async (req: Request, res: Response) => {
    try {
      const parsed = insertUserSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid data", errors: parsed.error.flatten() });
      }

      const existing = await storage.getUserByEmail(parsed.data.email);
      if (existing) {
        return res.status(409).json({ message: "Email already registered" });
      }

      const hashedPassword = await bcrypt.hash(parsed.data.password, 10);
      const user = await storage.createUser({
        ...parsed.data,
        password: hashedPassword,
      });

      await startSession(req, user.id);
      const { password: _, ...safeUser } = user;
      res.status(201).json(safeUser);

      // A conta já existe: uma falha aqui não pode virar erro de cadastro.
      sendEmailVerification(user, user.email).catch((error) =>
        console.error("Verification email error:", error),
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        return res.status(409).json({ message: "Email already registered" });
      }
      console.error("Register error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.post("/api/auth/login", loginLimiter, async (req: Request, res: Response) => {
    try {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid credentials" });
      }

      const user = await storage.getUserByEmail(parsed.data.email);
      if (!user) {
        return res.status(401).json({ message: "Invalid email or password" });
      }

      if (!user.password) {
        return res.status(401).json({ message: "Esta conta usa login com Google. Use o botão 'Entrar com Google'." });
      }

      const valid = await bcrypt.compare(parsed.data.password, user.password);
      if (!valid) {
        return res.status(401).json({ message: "Invalid email or password" });
      }

      await startSession(req, user.id);
      const { password: _, ...safeUser } = user;
      res.json(safeUser);
    } catch (error) {
      console.error("Login error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.post("/api/auth/logout", async (req: Request, res: Response) => {
    // Vale mesmo com a sessão expirada: quem tem o token é o próprio aparelho.
    const pushToken = req.body?.pushToken;
    if (typeof pushToken === "string" && pushToken) {
      try {
        await storage.deletePushToken(pushToken);
      } catch (error) {
        console.error("Logout push token error:", error);
        return res.status(500).json({ message: "Server error" });
      }
    }
    req.session.destroy(() => {
      res.clearCookie("toma.sid");
      res.json({ message: "Logged out" });
    });
  });

  app.delete("/api/auth/account", requireAuth, async (req: Request, res: Response) => {
    try {
      await storage.deleteAccount(req.session.userId!);
      req.session.destroy(() => {
        res.clearCookie("toma.sid");
        res.json({ message: "Conta excluída" });
      });
    } catch (error) {
      console.error("Delete account error:", error);
      res.status(500).json({ message: "Não foi possível excluir a conta" });
    }
  });

  app.post("/api/auth/google", signupLimiter, async (req: Request, res: Response) => {
    try {
      const parsed = googleAuthSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid data" });
      }

      const googleClientId = process.env.GOOGLE_CLIENT_ID;
      if (!googleClientId) {
        return res.status(500).json({ message: "Google auth not configured" });
      }

      const validAudiences = [googleClientId];
      if (process.env.GOOGLE_ANDROID_CLIENT_ID) {
        validAudiences.push(process.env.GOOGLE_ANDROID_CLIENT_ID);
      }
      if (process.env.GOOGLE_IOS_CLIENT_ID) {
        validAudiences.push(process.env.GOOGLE_IOS_CLIENT_ID);
      }

      const client = new OAuth2Client();
      const ticket = await client.verifyIdToken({
        idToken: parsed.data.idToken,
        audience: validAudiences,
      });
      const payload = ticket.getPayload();
      if (!payload || !payload.email) {
        return res.status(401).json({ message: "Invalid Google token" });
      }

      const { email, sub: googleId, name, picture, email_verified } = payload;
      if (!email_verified) {
        return res.status(401).json({ message: "Google email not verified" });
      }

      const byEmail = await storage.getUserByEmail(email);
      const byGoogle = await storage.getUserByGoogleId(googleId);
      // Um googleId em conta não verificada pode ter sido informado por terceiros;
      // nesse caso, vale a conta que tem o e-mail comprovado pelo token.
      let user = byGoogle?.emailVerifiedAt ? byGoogle : (byEmail ?? byGoogle);

      if (!user) {
        user = await storage.createUser({
          name: name || email.split("@")[0],
          email,
          googleId,
          avatarUrl: picture ?? null,
          role: parsed.data.role || "MASTER",
          emailVerifiedAt: new Date(),
        });
      } else {
        if (byGoogle && byGoogle.id !== user.id) {
          await storage.updateUser(byGoogle.id, { googleId: null });
        }
        const avatarUrl = user.avatarUrl ?? picture ?? null;
        if (!user.emailVerifiedAt) {
          user = await storage.claimAccountWithGoogle(user.id, { googleId, email, avatarUrl });
        } else if (user.googleId !== googleId) {
          user = await storage.linkGoogle(user.id, googleId, avatarUrl);
        }
      }

      await startSession(req, user.id);
      const { password: _, ...safeUser } = user;
      res.json(safeUser);
    } catch (error) {
      console.error("Google auth error:", error instanceof Error ? error.message : error);
      res.status(500).json({ message: "Falha na autenticação com Google" });
    }
  });

  app.get("/api/auth/me", async (req: Request, res: Response) => {
    if (!req.session.userId) {
      return res.status(401).json({ message: "Not authenticated" });
    }
    const user = await storage.getUserById(req.session.userId);
    if (!user) {
      return res.status(401).json({ message: "User not found" });
    }
    const { password: _, ...safeUser } = user;
    res.json(safeUser);
  });

  app.patch("/api/auth/profile", requireAuth, async (req: Request, res: Response) => {
    try {
      const parsed = updateProfileSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid data" });
      }

      const user = await storage.getUserById(req.session.userId!);
      if (!user) return res.status(401).json({ message: "User not found" });

      const { name, email } = parsed.data;
      if (email && email !== user.email.toLowerCase()) {
        return res.status(409).json({
          message: "Para trocar o e-mail, atualize o aplicativo e confirme o novo endereço.",
        });
      }

      const updated = name ? await storage.updateUser(user.id, { name }) : user;
      const { password: _, ...safeUser } = updated;
      res.json(safeUser);
    } catch (error) {
      console.error("Update profile error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  // Envia um código para confirmar o e-mail atual ou um novo endereço.
  app.post("/api/auth/email/code", requireAuth, emailCodeLimiter, async (req: Request, res: Response) => {
    try {
      const parsed = requestEmailCodeSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({ message: "E-mail inválido" });
      }
      const user = await storage.getUserById(req.session.userId!);
      if (!user) return res.status(401).json({ message: "User not found" });

      const email = parsed.data.email ?? user.email;
      const sameEmail = email.toLowerCase() === user.email.toLowerCase();
      if (sameEmail && user.emailVerifiedAt) {
        return res.status(400).json({ message: "Este e-mail já está confirmado." });
      }
      if (!sameEmail && (await storage.getUserByEmail(email))) {
        return res.status(409).json({ message: "Este e-mail já está em uso." });
      }

      const sent = await sendEmailVerification(user, email);
      if (!sent && process.env.NODE_ENV === "production") {
        return res.status(502).json({ message: "Não foi possível enviar o código agora." });
      }
      res.json({ message: "Código enviado", email });
    } catch (error) {
      console.error("Email code error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.post("/api/auth/email/verify", requireAuth, verifyEmailLimiter, async (req: Request, res: Response) => {
    try {
      const parsed = verifyEmailSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Digite o código de 6 dígitos." });
      }
      const userId = req.session.userId!;
      const pending = await storage.useEmailCodeAttempt(userId, EMAIL_CODE_MAX_ATTEMPTS);
      if (!pending || !safeEqual(pending.codeHash, hashEmailCode(userId, parsed.data.code, SESSION_SECRET))) {
        return res.status(400).json({ message: "Código inválido ou expirado. Peça um novo se necessário." });
      }
      const owner = await storage.getUserByEmail(pending.email);
      if (owner && owner.id !== userId) {
        return res.status(409).json({ message: "Este e-mail já está em uso." });
      }
      const updated = await storage.confirmEmail(userId, pending.email);
      const { password: _, ...safeUser } = updated;
      res.json(safeUser);
    } catch (error) {
      if (isUniqueViolation(error)) {
        return res.status(409).json({ message: "Este e-mail já está em uso." });
      }
      console.error("Verify email error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.patch("/api/auth/avatar", requireAuth, async (req: Request, res: Response) => {
    try {
      const { avatarUrl } = req.body ?? {};

      if (avatarUrl !== null && typeof avatarUrl !== "string") {
        return res.status(400).json({ message: "avatarUrl deve ser string ou null" });
      }

      if (typeof avatarUrl === "string") {
        const MAX_BYTES = 150 * 1024;
        if (Buffer.byteLength(avatarUrl, "utf8") > MAX_BYTES) {
          return res.status(413).json({ message: "Imagem muito grande. Máximo 150KB." });
        }
        if (!avatarUrl.startsWith("data:image/")) {
          return res.status(400).json({ message: "Formato inválido. Use data URI de imagem." });
        }
      }

      const updated = await storage.updateUserAvatar(req.session.userId!, avatarUrl ?? null);
      const { password: _, ...safeUser } = updated;
      res.json(safeUser);
    } catch (error) {
      console.error("Update avatar error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.patch("/api/auth/role", requireAuth, async (req: Request, res: Response) => {
    try {
      const parsed = updateRoleSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid role" });
      }

      const updated = await storage.updateUser(req.session.userId!, { role: parsed.data.role });
      const { password: _, ...safeUser } = updated;
      res.json(safeUser);
    } catch (error) {
      console.error("Update role error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.post("/api/auth/forgot-password", forgotPasswordLimiter, async (req: Request, res: Response) => {
    try {
      const { email } = req.body ?? {};
      if (!email || typeof email !== "string") {
        return res.status(400).json({ message: "Email inválido" });
      }
      const user = await storage.getUserByEmail(email.trim().toLowerCase());
      // Always respond success to avoid user enumeration
      if (!user) return res.json({ message: "Se o email existir, um código será enviado." });

      await storage.deleteExpiredPasswordResetCodes();
      const code = String(randomInt(100000, 1000000));
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour
      await storage.createPasswordResetCode(user.id, code, expiresAt);

      await sendCodeEmail({
        to: user.email,
        name: user.name,
        subject: "Código para redefinir sua senha - Toma Aí",
        instruction: "Use o código abaixo para redefinir sua senha. Ele expira em 1 hora.",
        code,
      });

      res.json({ message: "Se o email existir, um código será enviado." });
    } catch (error) {
      console.error("Forgot password error:", error);
      res.status(500).json({ message: "Erro no servidor" });
    }
  });

  app.post("/api/auth/reset-password", resetPasswordLimiter, async (req: Request, res: Response) => {
    try {
      const { email, code, newPassword } = req.body ?? {};
      if (!email || typeof email !== "string" || !code || typeof newPassword !== "string" || newPassword.length < 6) {
        return res.status(400).json({ message: "Email, código e senha (mínimo 6 caracteres) são obrigatórios" });
      }
      const user = await storage.getUserByEmail(email.trim().toLowerCase());
      const record = user ? await storage.getPasswordResetByUser(user.id) : undefined;
      if (!record || !safeEqual(record.code, String(code))) {
        return res.status(400).json({ message: "Código inválido ou expirado" });
      }
      if (record.expiresAt < new Date()) {
        await storage.deletePasswordResetCode(record.id);
        return res.status(400).json({ message: "Código expirado" });
      }
      const hashed = await bcrypt.hash(newPassword, 10);
      await storage.resetPassword(record.userId, hashed);
      res.json({ message: "Senha redefinida com sucesso" });
    } catch (error) {
      console.error("Reset password error:", error);
      res.status(500).json({ message: "Erro no servidor" });
    }
  });

  // Endpoint desabilitado - upgrade deve ser feito via RevenueCat/Google Play
  app.post("/api/auth/upgrade", requireAuth, async (_req: Request, res: Response) => {
    return res.status(403).json({ message: "Upgrade deve ser realizado através da loja de aplicativos" });
  });

  app.post("/api/auth/sync-plan", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = await storage.getUserById(req.session.userId!);
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }

      const { source, selectedInterval } = req.body ?? {};
      if (source !== "revenuecat") {
        return res.status(400).json({ message: "Invalid sync source" });
      }

      const verified = await fetchSubscription(user.id, REVENUECAT_ENTITLEMENT_ID);

      let updated = user;
      if (!verified) {
        // Sem chave secreta, só o webhook do RevenueCat altera o plano.
        console.warn("sync-plan: REVENUECAT_SECRET_API_KEY não configurada");
      } else if (!verified.active) {
        updated = await storage.updateUser(user.id, {
          planType: "FREE",
          subscriptionStatus: user.subscriptionStatus === "INACTIVE" ? "INACTIVE" : "EXPIRED",
          subscriptionWillRenew: false,
          subscriptionLastEventAt: new Date(),
        });
      } else {
        const { productId, startedAt, expiresAt, willRenew, store } = verified.active;
        updated = await storage.updateUser(user.id, {
          planType: "PREMIUM",
          subscriptionStatus: willRenew ? "ACTIVE" : "CANCELED",
          subscriptionInterval: inferInterval(productId, selectedInterval),
          subscriptionProductId: productId,
          subscriptionEntitlementId: REVENUECAT_ENTITLEMENT_ID,
          revenueCatCustomerId: verified.customerId || user.revenueCatCustomerId,
          subscriptionStore: store || user.subscriptionStore,
          subscriptionWillRenew: willRenew,
          subscriptionStartedAt: startedAt || user.subscriptionStartedAt,
          subscriptionExpiresAt: expiresAt,
          subscriptionCanceledAt: willRenew ? null : user.subscriptionCanceledAt,
          subscriptionLastEventAt: new Date(),
        });
      }

      const { password: _, ...safeUser } = updated;
      res.json(safeUser);
    } catch (error) {
      console.error("Sync plan error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.post("/api/revenuecat/webhook", async (req: Request, res: Response) => {
    try {
      const webhookSecret = process.env.REVENUECAT_WEBHOOK_SECRET;
      const token = bearerToken(req);

      if (!webhookSecret) {
        return res.status(503).json({ message: "Webhook not configured" });
      }
      if (!safeEqual(token, webhookSecret)) {
        return res.status(401).json({ message: "Invalid webhook token" });
      }

      const event = req.body?.event;
      if (!event) {
        return res.status(400).json({ message: "Missing event payload" });
      }

      const appUserId = event.app_user_id || event.original_app_user_id;
      if (!appUserId || typeof appUserId !== "string") {
        return res.status(200).json({ received: true, ignored: "missing app_user_id" });
      }

      const user = await storage.getUserById(appUserId);
      if (!user) {
        return res.status(200).json({ received: true, ignored: "user not found" });
      }

      const eventType = String(event.type || "UNKNOWN").toUpperCase();
      const productId = typeof event.product_id === "string" ? event.product_id : user.subscriptionProductId;
      const interval = inferInterval(productId, user.subscriptionInterval as string | null);
      const entitlementIds = Array.isArray(event.entitlement_ids) ? event.entitlement_ids : [];
      const entitlementId =
        (entitlementIds[0] as string | undefined) ||
        user.subscriptionEntitlementId ||
        REVENUECAT_ENTITLEMENT_ID;
      const startedAt =
        toDateOrNull(event.purchased_at_ms) ||
        toDateOrNull(event.purchased_at) ||
        user.subscriptionStartedAt;
      const expiresAt =
        toDateOrNull(event.expiration_at_ms) ||
        toDateOrNull(event.expiration_at) ||
        user.subscriptionExpiresAt;
      const eventAt =
        toDateOrNull(event.event_timestamp_ms) ||
        toDateOrNull(event.event_timestamp) ||
        new Date();

      let subscriptionStatus = user.subscriptionStatus || "INACTIVE";
      let willRenew = user.subscriptionWillRenew;
      let canceledAt = user.subscriptionCanceledAt;
      let planType = user.planType as "FREE" | "PREMIUM";

      if (["INITIAL_PURCHASE", "RENEWAL", "UNCANCELLATION", "PRODUCT_CHANGE"].includes(eventType)) {
        subscriptionStatus = "ACTIVE";
        willRenew = true;
        canceledAt = null;
        planType = "PREMIUM";
      } else if (eventType === "CANCELLATION") {
        subscriptionStatus = "CANCELED";
        willRenew = false;
        canceledAt = eventAt;
        planType = resolvePlanTypeFromSubscription(false, expiresAt);
      } else if (eventType === "BILLING_ISSUE") {
        subscriptionStatus = "BILLING_ISSUE";
        willRenew = false;
        planType = resolvePlanTypeFromSubscription(false, expiresAt);
      } else if (eventType === "EXPIRATION") {
        subscriptionStatus = "EXPIRED";
        willRenew = false;
        planType = "FREE";
      } else {
        planType = resolvePlanTypeFromSubscription(planType === "PREMIUM", expiresAt);
        if (planType === "FREE" && subscriptionStatus === "ACTIVE" && !hasFutureExpiry(expiresAt)) {
          subscriptionStatus = "EXPIRED";
        }
      }

      if (!hasFutureExpiry(expiresAt) && subscriptionStatus === "CANCELED") {
        subscriptionStatus = "EXPIRED";
      }

      const updated = await storage.updateUser(user.id, {
        planType,
        subscriptionStatus,
        subscriptionInterval: interval,
        subscriptionProductId: productId,
        subscriptionEntitlementId: entitlementId,
        revenueCatCustomerId:
          (event.original_app_user_id as string | undefined) ||
          (event.app_user_id as string | undefined) ||
          user.revenueCatCustomerId,
        subscriptionStore:
          (event.store as string | undefined) || user.subscriptionStore,
        subscriptionWillRenew: willRenew,
        subscriptionStartedAt: startedAt,
        subscriptionExpiresAt: expiresAt,
        subscriptionCanceledAt: canceledAt,
        subscriptionLastEventAt: eventAt,
      });

      return res.status(200).json({
        received: true,
        eventType,
        userId: updated.id,
        planType: updated.planType,
      });
    } catch (error) {
      console.error("RevenueCat webhook error:", error);
      return res.status(500).json({ message: "Server error" });
    }
  });

  app.get("/api/users/search/:identifier", requireAuth, async (req: Request, res: Response) => {
    try {
      const { identifier } = req.params;
      let user = await storage.getUserById(identifier);
      if (!user) {
        user = await storage.getUserByEmail(identifier);
      }
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }
      res.json({ id: user.id, name: user.name, email: user.email, role: user.role });
    } catch (error) {
      console.error("Search user error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.get("/api/medications", requireAuth, async (req: Request, res: Response) => {
    try {
      const meds = await storage.getMedicationsByOwner(req.session.userId!);
      const schedules = await storage.getConfirmedSchedulesByOwner(req.session.userId!);
      
      const enrichedMeds = meds.map(med => {
        const medSchedules = schedules.filter(s => s.medId === med.id);
        const lastSchedule = medSchedules.length > 0 ? medSchedules[0] : null;
        return {
          ...med,
          lastDoseAt: lastSchedule ? lastSchedule.timeMillis : null
        };
      });
      
      res.json(enrichedMeds);
    } catch (error) {
      console.error("Get medications error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.get("/api/medications/:id", requireAuth, async (req: Request, res: Response) => {
    try {
      const med = await storage.getMedicationById(req.params.id);
      if (!med) {
        return res.status(404).json({ message: "Medication not found" });
      }
      if (med.ownerId !== req.session.userId) {
        return res.status(403).json({ message: "Acesso negado" });
      }
      res.json(med);
    } catch (error) {
      console.error("Get medication error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.post("/api/medications", requireAuth, async (req: Request, res: Response) => {
    try {
      const parsed = insertMedicationSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid data", errors: parsed.error.flatten() });
      }

      const user = await storage.getUserById(req.session.userId!);
      if (user && user.planType === "FREE") {
        const existingMeds = await storage.getMedicationsByOwner(req.session.userId!);
        if (existingMeds.length >= 10) {
          return res.status(403).json({
            message: "Limite de 10 medicamentos atingido no plano Free. Assine o Premium para adicionar medicamentos ilimitados.",
            requiresUpgrade: true,
          });
        }
      }

      // Hora da última dose já tomada antes do cadastro (opcional). Vira uma dose
      // TAKEN no histórico, e a próxima dose passa a ser calculada a partir dela.
      const rawLastDose = req.body?.lastDoseAt;
      let lastDoseAt: number | null = null;
      if (rawLastDose !== undefined && rawLastDose !== null) {
        const now = Date.now();
        const oneDay = 24 * 60 * 60 * 1000;
        if (
          typeof rawLastDose !== "number" ||
          !Number.isFinite(rawLastDose) ||
          rawLastDose > now + 60 * 1000 ||
          rawLastDose < now - 2 * oneDay
        ) {
          return res.status(400).json({ message: "Horário da última dose inválido" });
        }
        lastDoseAt = Math.min(Math.round(rawLastDose), now);
      }

      const med = await storage.createMedication({
        ...parsed.data,
        ownerId: req.session.userId!,
      });

      if (lastDoseAt !== null) {
        await storage.createSchedule({
          medId: med.id,
          timeMillis: lastDoseAt,
          status: "TAKEN",
          confirmedAt: lastDoseAt,
          ownerId: req.session.userId!,
        });
      }
      res.status(201).json({ ...med, lastDoseAt });
    } catch (error) {
      console.error("Create medication error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.patch("/api/medications/:id", requireAuth, async (req: Request, res: Response) => {
    try {
      const parsed = updateMedicationSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid data" });
      }

      const updated = await storage.updateMedication(req.params.id, req.session.userId!, parsed.data);
      if (!updated) {
        return res.status(404).json({ message: "Medication not found" });
      }
      res.json(updated);
    } catch (error) {
      console.error("Update medication error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.delete("/api/medications/:id", requireAuth, async (req: Request, res: Response) => {
    try {
      const med = await storage.getMedicationById(req.params.id);
      if (!med) {
        return res.status(404).json({ message: "Medication not found" });
      }
      if (med.ownerId !== req.session.userId) {
        return res.status(403).json({ message: "Not your medication" });
      }
      await storage.deleteMedication(req.params.id, req.session.userId!);
      res.json({ message: "Deleted" });
    } catch (error) {
      console.error("Delete medication error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.patch("/api/medications/:id/stock", requireAuth, async (req: Request, res: Response) => {
    try {
      const { currentStock } = req.body;
      if (typeof currentStock !== "number" || currentStock < 0) {
        return res.status(400).json({ message: "Invalid stock value" });
      }
      const med = await storage.getMedicationById(req.params.id);
      if (!med) {
        return res.status(404).json({ message: "Medication not found" });
      }
      if (med.ownerId !== req.session.userId) {
        return res.status(403).json({ message: "Acesso negado" });
      }
      await storage.updateMedicationStock(req.params.id, currentStock);
      res.json({ message: "Stock updated" });
    } catch (error) {
      console.error("Update stock error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.get("/api/schedules", requireAuth, async (req: Request, res: Response) => {
    try {
      const schedules = await storage.getSchedulesByOwner(req.session.userId!);
      res.json(schedules);
    } catch (error) {
      console.error("Get schedules error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.get("/api/schedules/history", requireAuth, async (req: Request, res: Response) => {
    try {
      const schedules = await storage.getConfirmedSchedulesByOwner(req.session.userId!);
      const meds = await storage.getMedicationsByOwner(req.session.userId!);
      const medMap = new Map(meds.map(m => [m.id, m]));

      const enriched = schedules.map(s => ({
        ...s,
        medicationName: medMap.get(s.medId)?.name || "Remedio removido",
        medicationDosage: medMap.get(s.medId)?.dosage || "",
      }));

      res.json(enriched);
    } catch (error) {
      console.error("Get history error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.post("/api/schedules", requireAuth, async (req: Request, res: Response) => {
    try {
      const { medId, timeMillis } = req.body;
      if (!medId || !timeMillis) {
        return res.status(400).json({ message: "medId and timeMillis required" });
      }

      const med = await storage.getMedicationById(String(medId));
      if (!med || med.ownerId !== req.session.userId) {
        return res.status(403).json({ message: "Acesso negado" });
      }

      const schedule = await storage.createSchedule({
        medId,
        timeMillis,
        status: "PENDING",
        confirmedAt: null,
        ownerId: req.session.userId!,
      });
      res.status(201).json(schedule);
    } catch (error) {
      console.error("Create schedule error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.patch("/api/schedules/:id/confirm", requireAuth, async (req: Request, res: Response) => {
    try {
      const schedule = await storage.getScheduleById(req.params.id);
      if (!schedule) {
        return res.status(404).json({ message: "Schedule not found" });
      }
      if (schedule.ownerId !== req.session.userId) {
        return res.status(403).json({ message: "Not your schedule" });
      }
      await storage.updateScheduleStatus(req.params.id, "TAKEN", Date.now());
      res.json({ message: "Dose confirmed" });
    } catch (error) {
      console.error("Confirm dose error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  // Desfaz uma dose marcada por engano. Só a última de cada remédio, para não abrir
  // buracos no meio do histórico que mudariam o cálculo das seguintes.
  app.delete("/api/schedules/:id", requireAuth, async (req: Request, res: Response) => {
    try {
      const userId = req.session.userId!;
      const schedule = await storage.getScheduleById(String(req.params.id));
      if (!schedule || schedule.ownerId !== userId || schedule.status !== "TAKEN") {
        return res.status(404).json({ message: "Dose não encontrada" });
      }
      // Mais antiga que isso não daria para registrar de novo.
      if (schedule.timeMillis < Date.now() - MAX_BACKDATE_MS) {
        return res.status(400).json({ message: "Só dá para desfazer doses das últimas 48 horas" });
      }
      const med = await storage.getMedicationById(schedule.medId);
      if (!med || med.ownerId !== userId) {
        return res.status(404).json({ message: "Este remédio não está mais na sua lista" });
      }
      const taken = await storage.getConfirmedSchedulesByOwner(userId);
      if (taken.some((s) => s.medId === med.id && s.timeMillis > schedule.timeMillis)) {
        return res.status(400).json({ message: "Só a última dose deste remédio pode ser desfeita" });
      }
      if (!(await storage.deleteSchedule(schedule.id, userId))) {
        return res.status(404).json({ message: "Dose não encontrada" });
      }
      // Quem decide é a pessoa: doses registradas sem estoque não descontaram nada.
      if (req.query.restoreStock === "true") {
        await storage.updateMedicationStock(med.id, med.currentStock + 1);
      }
      res.json({ message: "Dose desfeita" });
    } catch (error) {
      console.error("Undo dose error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.post("/api/medications/:id/take-dose", requireAuth, async (req: Request, res: Response) => {
    try {
      const medId = req.params.id;
      const userId = req.session.userId!;
      const now = Date.now();

      const med = await storage.getMedicationById(medId);
      if (!med) {
        return res.status(404).json({ message: "Medication not found" });
      }
      if (med.ownerId !== userId) {
        return res.status(403).json({ message: "Not your medication" });
      }

      const schedules = await storage.getConfirmedSchedulesByOwner(userId);
      const medSchedules = schedules.filter(s => s.medId === medId);
      const lastSchedule = medSchedules.length > 0 ? medSchedules[0] : null;
      if (lastSchedule) {
        const nextDoseTime = lastSchedule.timeMillis + med.intervalInHours * 60 * 60 * 1000;
        const canTakeDose = now >= nextDoseTime - 5 * 60 * 1000;
        if (!canTakeDose) {
          return res.status(400).json({ message: "Ainda não está na hora desta dose" });
        }
      }

      // Horário real da tomada, quando a pessoa marca depois de ter tomado.
      // A próxima dose passa a ser contada a partir dele.
      const rawTakenAt = req.body?.takenAt;
      let takenAt = now;
      if (rawTakenAt !== undefined && rawTakenAt !== null) {
        if (
          typeof rawTakenAt !== "number" ||
          !Number.isFinite(rawTakenAt) ||
          validateTakenAt(rawTakenAt, now, lastSchedule?.timeMillis ?? null)
        ) {
          return res.status(400).json({ message: "Horário da dose inválido" });
        }
        takenAt = Math.min(Math.round(rawTakenAt), now);
      }

      const schedule = await storage.createSchedule({
        medId,
        timeMillis: takenAt,
        status: "TAKEN",
        confirmedAt: takenAt,
        ownerId: userId,
      });

      if (med.currentStock > 0) {
        await storage.updateMedicationStock(medId, med.currentStock - 1);
      }

      if (lastSchedule) {
        try {
          await clearMissedDose(med, lastSchedule.timeMillis, takenAt);
        } catch (error) {
          console.error("Clear missed dose error:", error);
        }
      }

      const newStock = Math.max(0, med.currentStock - 1);
      try {
        const dependent = await storage.getUserById(userId);
        const supervisorRecipients =
          dependent?.role === "DEPENDENT" ? await getMasterAndControllerRecipients(userId) : [];

        if (newStock === 0) {
          await createInAppAndPushNotification({
            userId,
            type: "STOCK_EMPTY",
            title: "Estoque Zerado",
            message: `${med.name} está sem estoque. Reponha o quanto antes.`,
            relatedId: medId,
          });
          if (dependent && supervisorRecipients.length > 0) {
            for (const recipientId of supervisorRecipients) {
              await createInAppAndPushNotification({
                userId: recipientId,
                type: "STOCK_EMPTY",
                title: "Estoque Zerado",
                message: `${dependent.name}: ${med.name} sem estoque`,
                relatedId: medId,
              });
            }
          }
        } else if (newStock > 0 && newStock <= med.alertThreshold) {
          await createInAppAndPushNotification({
            userId,
            type: "STOCK_LOW",
            title: "Estoque Baixo",
            message: `${med.name} com apenas ${newStock} unidades restantes`,
            relatedId: medId,
          });
          if (dependent && supervisorRecipients.length > 0) {
            for (const recipientId of supervisorRecipients) {
              await createInAppAndPushNotification({
                userId: recipientId,
                type: "STOCK_LOW",
                title: "Estoque Baixo",
                message: `${dependent.name}: ${med.name} com apenas ${newStock} unidades restantes`,
                relatedId: medId,
              });
            }
          }
        }
      } catch (notifError) {
        console.error("Notification error (take-dose):", notifError);
      }

      res.status(201).json({
        schedule,
        medName: med.name,
        patientId: userId,
        timestamp: now,
        status: "TAKEN",
      });
    } catch (error) {
      console.error("Take dose error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.get("/api/connections", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = await storage.getUserById(req.session.userId!);
      if (!user) return res.status(401).json({ message: "User not found" });

      if (user.role === "MASTER") {
        const conns = await storage.getConnectionsByMaster(req.session.userId!);
        const enriched = [];
        for (const conn of conns) {
          const dep = await storage.getUserById(conn.dependentId);
          enriched.push({
            ...conn,
            linkedName: dep?.name || "Unknown",
            linkedEmail: dep?.email || "",
            linkedRole: dep?.role || "",
          });
        }
        res.json(enriched);
      } else {
        const conns = await storage.getConnectionsByDependent(req.session.userId!);
        const enriched = [];
        for (const conn of conns) {
          const master = await storage.getUserById(conn.masterId);
          enriched.push({
            ...conn,
            linkedName: master?.name || "Unknown",
            linkedEmail: master?.email || "",
            linkedRole: master?.role || "",
          });
        }
        res.json(enriched);
      }
    } catch (error) {
      console.error("Get connections error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.post("/api/connections", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = await storage.getUserById(req.session.userId!);
      if (!user) return res.status(401).json({ message: "User not found" });

      if (user.role !== "MASTER") {
        return res.status(403).json({ message: "Only MASTER users can add connections" });
      }

      const parsed = insertConnectionSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid data" });
      }

      if (mustVerifyEmail(user)) {
        return res.status(403).json(VERIFY_EMAIL_RESPONSE);
      }

      let target = await storage.getUserById(parsed.data.targetId);
      if (!target) {
        target = await storage.getUserByEmail(parsed.data.targetId);
      }
      if (!target) {
        return res.status(404).json({ message: "User not found" });
      }

      if (target.id === req.session.userId) {
        return res.status(400).json({ message: "Cannot connect to yourself" });
      }

      if (user.planType === "FREE") {
        const count = await storage.getConnectionCount(req.session.userId!);
        if (count >= 1) {
          return res.status(403).json({
            message: "Plano FREE limitado a 1 conexao. Faca upgrade para PREMIUM.",
            requiresUpgrade: true,
          });
        }
      }

      const conn = await storage.createConnection(req.session.userId!, target.id);

      try {
        await storage.createNotification({
          userId: target.id,
          type: "CONNECTION_REQUEST",
          title: "Solicitação de Conexão",
          message: `${user.name} quer se conectar com você`,
          relatedId: conn.id,
        });
      } catch (notifError) {
        console.error("Notification error (create-connection):", notifError);
      }

      res.status(201).json({
        ...conn,
        linkedName: target.name,
        linkedEmail: target.email,
        linkedRole: target.role,
      });
    } catch (error) {
      console.error("Create connection error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.delete("/api/connections/:id", requireAuth, async (req: Request, res: Response) => {
    try {
      const connsByMaster = await storage.getConnectionsByMaster(req.session.userId!);
      const connsByDep = await storage.getConnectionsByDependent(req.session.userId!);
      const allConns = [...connsByMaster, ...connsByDep];
      const conn = allConns.find(c => c.id === req.params.id);
      if (!conn) {
        return res.status(403).json({ message: "Você não tem permissão para remover esta conexão" });
      }
      await storage.deleteConnection(req.params.id);
      res.json({ message: "Connection removed" });
    } catch (error) {
      console.error("Delete connection error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.patch("/api/connections/:id/accept", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = await storage.getUserById(req.session.userId!);
      if (!user) return res.status(401).json({ message: "User not found" });
      if (mustVerifyEmail(user)) {
        return res.status(403).json(VERIFY_EMAIL_RESPONSE);
      }

      const conns = await storage.getConnectionsByDependent(req.session.userId!);
      const conn = conns.find(c => c.id === req.params.id);
      if (!conn) {
        return res.status(403).json({ message: "Você não tem permissão para aceitar esta conexão" });
      }
      await storage.acceptConnection(req.params.id);

      try {
        if (conn) {
          const dependent = await storage.getUserById(conn.dependentId);
          if (dependent) {
            await storage.createNotification({
              userId: conn.masterId,
              type: "CONNECTION_ACCEPTED",
              title: "Conexão Aceita",
              message: `${dependent.name} aceitou sua conexão`,
              relatedId: conn.id,
            });
          }
        }
      } catch (notifError) {
        console.error("Notification error (accept-connection):", notifError);
      }

      res.json({ message: "Connection accepted" });
    } catch (error) {
      console.error("Accept connection error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.get("/api/dependents/:id/medications", requireAuth, async (req: Request, res: Response) => {
    try {
      const masterConns = await storage.getConnectionsByMaster(req.session.userId!);
      const hasAccess = masterConns.some(
        c => c.dependentId === req.params.id && c.status === "ACCEPTED"
      );
      if (!hasAccess) {
        return res.status(403).json({ message: "Você não tem acesso aos medicamentos deste dependente" });
      }
      const meds = await storage.getMedicationsByOwner(req.params.id);
      const schedules = await storage.getConfirmedSchedulesByOwner(req.params.id);
      
      const enrichedMeds = meds.map(med => {
        const medSchedules = schedules.filter(s => s.medId === med.id);
        const lastSchedule = medSchedules.length > 0 ? medSchedules[0] : null;
        return {
          ...med,
          lastDoseAt: lastSchedule ? lastSchedule.timeMillis : null
        };
      });
      
      res.json(enrichedMeds);
    } catch (error) {
      console.error("Get dependent medications error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.get("/api/dependents", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = await storage.getUserById(req.session.userId!);
      if (!user || user.role !== "MASTER") {
        return res.status(403).json({ message: "Only MASTER users can view dependents" });
      }

      const dependents = await storage.getDependentsForMaster(req.session.userId!);
      const enriched = [];

      for (const dep of dependents) {
        const schedules = await storage.getSchedulesByOwner(dep.id);
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const todayStart = today.getTime();

        const todaySchedules = schedules.filter(s => s.timeMillis >= todayStart);
        const takenToday = todaySchedules.filter(s => s.status === "TAKEN").length;
        const missedToday = todaySchedules.filter(s => s.status === "MISSED").length;

        const meds = await storage.getMedicationsByOwner(dep.id);

        enriched.push({
          id: dep.id,
          name: dep.name,
          email: dep.email,
          role: dep.role,
          takenToday,
          missedToday,
          totalMeds: meds.length,
        });
      }

      res.json(enriched);
    } catch (error) {
      console.error("Get dependents error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.get("/api/dependents/:id/history", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = await storage.getUserById(req.session.userId!);
      if (!user || user.role !== "MASTER") {
        return res.status(403).json({ message: "Only MASTER users can view dependent history" });
      }

      const depId = req.params.id as string;
      const masterConns = await storage.getConnectionsByMaster(req.session.userId!);
      if (!masterConns.some((c) => c.dependentId === depId && c.status === "ACCEPTED")) {
        return res.status(403).json({ message: "Você não tem acesso ao histórico deste dependente" });
      }
      const schedules = await storage.getSchedulesByOwnerWithStatus(depId, ["TAKEN", "MISSED"]);
      const meds = await storage.getMedicationsByOwner(depId);
      const medMap = new Map(meds.map(m => [m.id, m]));

      const enriched = schedules.map(s => ({
        ...s,
        medicationName: medMap.get(s.medId)?.name || "Remedio removido",
        medicationDosage: medMap.get(s.medId)?.dosage || "",
      }));

      res.json(enriched);
    } catch (error) {
      console.error("Get dependent history error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.get("/api/notifications", requireAuth, async (req: Request, res: Response) => {
    try {
      const notifs = await storage.getNotificationsByUser(req.session.userId!);
      res.json(notifs);
    } catch (error) {
      console.error("Get notifications error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.get("/api/notifications/unread-count", requireAuth, async (req: Request, res: Response) => {
    try {
      const count = await storage.getUnreadCountByUser(req.session.userId!);
      res.json({ count });
    } catch (error) {
      console.error("Get unread count error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.patch("/api/notifications/:id/read", requireAuth, async (req: Request, res: Response) => {
    try {
      await storage.markNotificationRead(req.params.id as string, req.session.userId!);
      res.json({ message: "Notification marked as read" });
    } catch (error) {
      console.error("Mark notification read error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.patch("/api/notifications/read-all", requireAuth, async (req: Request, res: Response) => {
    try {
      await storage.markAllNotificationsRead(req.session.userId!);
      res.json({ message: "All notifications marked as read" });
    } catch (error) {
      console.error("Mark all notifications read error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  app.post("/api/push-tokens", requireAuth, async (req: Request, res: Response) => {
    try {
      const { token } = req.body;
      if (!token || typeof token !== "string") {
        return res.status(400).json({ message: "Token is required" });
      }
      const pushToken = await storage.registerPushToken(req.session.userId!, token);
      res.status(201).json(pushToken);
    } catch (error) {
      console.error("Register push token error:", error);
      res.status(500).json({ message: "Server error" });
    }
  });

  const httpServer = createServer(app);
  return httpServer;
}
