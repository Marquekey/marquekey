import { createHash, pbkdf2 as pbkdf2Callback, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { rootSessions, rootUsers } from "@marquekey/db/root";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, gt } from "drizzle-orm";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import type { AppEnv, SessionUser } from "./context.ts";
import { AppError } from "./errors.ts";

export type Policy = { public: true } | { user: true };

const SESSION_COOKIE = "root_session";
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

const PBKDF2_ITERATIONS = 600_000;
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const pbkdf2 = promisify(pbkdf2Callback);

function derive(password: string, salt: Buffer, iterations: number): Promise<Buffer> {
  return pbkdf2(password, salt, iterations, 32, "sha256");
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await derive(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, iterations, salt, hash] = stored.split("$");
  if (scheme !== "pbkdf2" || !iterations || !salt || !hash) {
    return false;
  }
  const candidate = await derive(password, Buffer.from(salt, "base64url"), Number(iterations));
  const expected = Buffer.from(hash, "base64url");
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

export function newSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function isHttps(c: Context<AppEnv>): boolean {
  return new URL(c.req.url).protocol === "https:";
}

export function setSessionCookie(c: Context<AppEnv>, token: string) {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "Strict",
    secure: isHttps(c),
    path: "/",
    maxAge: SESSION_TTL_MS / 1000,
  });
}

export function clearSessionCookie(c: Context<AppEnv>) {
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
}

export function sessionToken(c: Context<AppEnv>): string | undefined {
  return getCookie(c, SESSION_COOKIE);
}

async function authenticate(c: Context<AppEnv>): Promise<SessionUser | null> {
  const token = sessionToken(c);
  if (!token) {
    return null;
  }
  const { db, now } = c.var.deps;
  const [row] = await db
    .select({ id: rootUsers.id, email: rootUsers.email })
    .from(rootSessions)
    .innerJoin(rootUsers, eq(rootUsers.id, rootSessions.userId))
    .where(and(eq(rootSessions.tokenHash, sha256Hex(token)), gt(rootSessions.expiresAt, now())));
  return row ?? null;
}

export function isLoopback(url: string): boolean {
  return LOOPBACK_HOSTS.has(new URL(url).hostname);
}

function assertSameOrigin(c: Context<AppEnv>) {
  if (SAFE_METHODS.has(c.req.method)) {
    return;
  }
  const origin = c.req.header("origin");
  const originHost = origin ? URL.parse(origin)?.host : undefined;
  if (!originHost || originHost !== new URL(c.req.url).host) {
    throw new AppError("forbidden", defineMessage("cross-origin request rejected"));
  }
}

export function policyMiddleware(policy: Policy) {
  return createMiddleware<AppEnv>(async (c, next) => {
    assertSameOrigin(c);
    if ("user" in policy) {
      const user = await authenticate(c);
      if (!user) {
        throw new AppError("unauthenticated", defineMessage("sign in to the root app first"));
      }
      c.set("user", user);
    }
    await next();
  });
}
