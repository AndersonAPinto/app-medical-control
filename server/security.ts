import type { Request } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export function safeEqual(a: string, b: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}

/** O código curto não vai para o banco: sem o segredo do servidor, o hash não é reversível. */
export function hashEmailCode(userId: string, code: string, secret: string): string {
  return createHmac("sha256", secret).update(`${userId}:${code}`).digest("hex");
}

export function bearerToken(req: Request): string {
  const header = req.header("authorization") || "";
  return header.startsWith("Bearer ") ? header.slice(7).trim() : header.trim();
}

function emailOf(req: Request): string {
  const email = req.body?.email;
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}

const ipOf = (req: Request) => ipKeyGenerator(req.ip ?? "unknown");

function limiter(options: {
  windowMinutes: number;
  limit: number;
  key: (req: Request) => string;
  skipSuccessfulRequests?: boolean;
}) {
  return rateLimit({
    windowMs: options.windowMinutes * 60 * 1000,
    limit: options.limit,
    keyGenerator: options.key,
    skipSuccessfulRequests: options.skipSuccessfulRequests ?? false,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { message: "Muitas tentativas. Aguarde alguns minutos e tente novamente." },
  });
}

export const loginLimiter = limiter({
  windowMinutes: 15,
  limit: 10,
  key: (req) => `${ipOf(req)}:${emailOf(req)}`,
  skipSuccessfulRequests: true,
});

export const signupLimiter = limiter({ windowMinutes: 15, limit: 100, key: ipOf });

// Por e-mail: o código de reset tem só 6 dígitos e trocar de IP não pode ajudar.
export const forgotPasswordLimiter = limiter({
  windowMinutes: 60,
  limit: 5,
  key: (req) => emailOf(req) || ipOf(req),
});

export const resetPasswordLimiter = limiter({
  windowMinutes: 15,
  limit: 5,
  key: (req) => emailOf(req) || ipOf(req),
  skipSuccessfulRequests: true,
});

export const emailCodeLimiter = limiter({
  windowMinutes: 60,
  limit: 5,
  key: (req) => req.session.userId ?? ipOf(req),
});

export const verifyEmailLimiter = limiter({
  windowMinutes: 15,
  limit: 15,
  key: (req) => req.session.userId ?? ipOf(req),
});
