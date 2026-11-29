import { createHmac, timingSafeEqual } from "node:crypto";
import { passkeys } from "@marquekey/db/passkeys";
import { AUTH_METHODS, type AuthMethod, type SessionKind, sessions } from "@marquekey/db/sessions";
import { users } from "@marquekey/db/users";
import { defineMessage } from "@marquekey/i18n";
import type { Role } from "@marquekey/platform/roles";
import { hashSecret } from "@marquekey/platform/secrets";
import { ACTIVITY_RESOLUTION_SECONDS, addDays, addMinutes, secondsSince } from "@marquekey/platform/time";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { bearerTokenOf, hasBearerToken } from "../infra/client-ip.ts";
import type { BaseDeps, Session } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { instanceSetting, instanceSettingOf, instanceSettingSql } from "../infra/settings.ts";

export const COOKIE_PREFIX = "__Host-marquekey";
export const SESSION_COOKIE = `${COOKIE_PREFIX}.session_token`;

const CLI_TOKEN_PREFIX = "mk_cs_";
const FirstFactorSchema = z.enum(AUTH_METHODS);
const AUTH_METHOD_BY_SIGN_IN: Record<string, AuthMethod> = {
  "/sign-in/email": "password",
  "/passkey/verify-authentication": "passkey",
  "/callback/:id/github": "github",
  "/callback/:id/google": "google",
};

const SSO_SESSION_PATHS: ReadonlySet<string> = new Set([
  "/sso/oidc/callback/:id",
  "/sso/saml/complete/:id",
  "/sso/complete/:id",
  "/sso/confirm-link",
]);

export function isCliToken(token: string): boolean {
  return token.startsWith(CLI_TOKEN_PREFIX);
}

export function signSessionToken(secret: string, token: string): string {
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  return `${token}.${signature}`;
}

function verifiedSessionToken(secret: string, signed: string): string | null {
  const separator = signed.lastIndexOf(".");
  if (separator <= 0) {
    return null;
  }
  const token = signed.slice(0, separator);
  const expected = Buffer.from(signSessionToken(secret, token));
  const actual = Buffer.from(signed);
  return expected.length === actual.length && timingSafeEqual(expected, actual) ? token : null;
}

export const EXPIRED_SESSION_COOKIE = `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

const QUOTED_VALUE = /^"[^"]*"$/;

function acceptedValue(raw: string): string | null {
  if (!raw.includes('"')) {
    return raw;
  }
  return QUOTED_VALUE.test(raw) ? raw.slice(1, -1) : null;
}

function sessionCookieParts(header: string) {
  const others: string[] = [];
  const values: string[] = [];
  for (const part of header.split(";")) {
    const at = part.indexOf("=");
    if (at !== -1 && part.slice(0, at).trim() === SESSION_COOKIE) {
      values.push(part.slice(at + 1).trim());
      continue;
    }
    if (part.trim() !== "") {
      others.push(part.trim());
    }
  }
  const [only] = values;
  return {
    others,
    value: values.length === 1 && only !== undefined ? acceptedValue(only) : null,
    isRepeated: values.length > 1,
  };
}

export function hasRepeatedSessionCookie(header: string): boolean {
  return sessionCookieParts(header).isRepeated;
}

export function canonicalCookieHeader(header: string): string {
  const { others, value } = sessionCookieParts(header);
  return [...others, ...(value === null ? [] : [`${SESSION_COOKIE}=${value}`])].join("; ");
}

function sessionCookieValue(header: string): string | null {
  const { value } = sessionCookieParts(header);
  if (value === null || !value.includes("%")) {
    return value;
  }
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function secondFactorRequired(factors: { totp: boolean; passkey: boolean }) {
  return new AppError(
    "second_factor_required",
    defineMessage("verify your second factor to continue"),
    {},
    { secondFactors: factors },
  );
}

export async function idleExpiresAt(deps: BaseDeps, session: { kind: SessionKind; lastActiveAt: Date }) {
  if (session.kind === "cli") {
    return addDays(session.lastActiveAt, await instanceSetting(deps.db, "cli.sessionIdleDays"));
  }
  return addMinutes(session.lastActiveAt, await instanceSetting(deps.db, "auth.sessionIdleMinutes"));
}

async function loadSession(deps: BaseDeps, where: SQL | undefined, touch = true): Promise<Session | null> {
  const [found] = await deps.db
    .select({
      session: sessions,
      user: users,
      hasPasskey: sql<boolean>`exists (select 1 from ${passkeys} where ${passkeys.userId} = ${users.id})`,
      idleMinutes: instanceSettingSql("auth.sessionIdleMinutes"),
      idleDays: instanceSettingSql("cli.sessionIdleDays"),
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(where);
  if (!found) {
    return null;
  }
  const { session, user } = found;
  const now = deps.now();
  const isExpired = session.expiresAt <= now;
  const idleAt =
    session.kind === "cli"
      ? addDays(session.lastActiveAt, instanceSettingOf("cli.sessionIdleDays", found.idleDays))
      : addMinutes(session.lastActiveAt, instanceSettingOf("auth.sessionIdleMinutes", found.idleMinutes));
  const isIdle = idleAt < now;
  if (user.deactivatedAt || !user.emailVerified || isExpired || isIdle) {
    await deps.db.delete(sessions).where(eq(sessions.id, session.id));
    return null;
  }
  if (touch && secondsSince(session.lastActiveAt, now) >= ACTIVITY_RESOLUTION_SECONDS) {
    await deps.db.update(sessions).set({ lastActiveAt: deps.now() }).where(eq(sessions.id, session.id));
  }
  return {
    id: session.id,
    kind: session.kind,
    userId: user.id,
    vendorId: session.vendorId,
    modeMax: session.modeMax,
    authMethod: session.authMethod,
    authenticatedAt: session.authenticatedAt,
    reauthenticatedAt: session.reauthenticatedAt,
    reauthMethod: session.reauthMethod,
    ssoConnectionId: session.ssoConnectionId,
    idpMfa: session.idpMfa,
    secondFactorAt: session.secondFactorAt,
    lastActiveAt: session.lastActiveAt,
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      locale: user.locale,
      isInstanceOperator: user.isInstanceOperator,
      twoFactorEnabled: user.twoFactorEnabled,
      hasPasskey: found.hasPasskey,
    },
  };
}

export async function resolveSessionById(deps: BaseDeps, id: string) {
  return loadSession(deps, eq(sessions.id, id));
}

export async function resolveCookieSession(deps: BaseDeps, headers: Headers, touch = true): Promise<Session | null> {
  const signed = sessionCookieValue(headers.get("cookie") ?? "");
  const token = signed ? verifiedSessionToken(deps.config.MARQUEKEY_SESSION_SECRET, signed) : null;
  if (!token || hasBearerToken(headers)) {
    return null;
  }
  return loadSession(deps, and(eq(sessions.token, token), eq(sessions.kind, "web")), touch);
}

export async function resolveCliSession(deps: BaseDeps, headers: Headers): Promise<Session | null> {
  const token = bearerTokenOf(headers);
  if (!isCliToken(token)) {
    return null;
  }
  return loadSession(deps, and(eq(sessions.cliTokenHash, hashSecret(token)), eq(sessions.kind, "cli")));
}

function hasAnySecondFactor(session: Pick<Session, "user">) {
  return session.user.twoFactorEnabled || session.user.hasPasskey;
}

export function assertSecondFactorWhenEnrolled(session: Session) {
  if (!session.secondFactorAt && hasAnySecondFactor(session)) {
    throw secondFactorRequired({ totp: session.user.twoFactorEnabled, passkey: session.user.hasPasskey });
  }
}

export async function isSecondFactorDeferred(
  deps: Pick<BaseDeps, "db">,
  session: Pick<Session, "secondFactorAt" | "user">,
  membership: { role: Role; isVendorCreator: boolean } | null,
): Promise<boolean> {
  if (session.secondFactorAt || hasAnySecondFactor(session)) {
    return false;
  }
  if (membership?.role !== "owner" || !membership.isVendorCreator || session.user.isInstanceOperator) {
    return false;
  }
  return (await instanceSetting(deps.db, "instance.profile")) === "cloud";
}

export async function assertMayChangeFactors(deps: BaseDeps, sessionId: string) {
  const session = await resolveSessionById(deps, sessionId);
  if (session) {
    assertSecondFactorWhenEnrolled(session);
  }
  return session;
}

export async function newSessionFields(
  deps: BaseDeps,
  input: {
    userId: string;
    path: string;
    signInKey: string;
    isReissue: boolean;
    pendingFirstFactor: () => Promise<unknown>;
    vendorId: string | null;
  },
) {
  const [user] = await deps.db
    .select({ deactivatedAt: users.deactivatedAt, emailVerified: users.emailVerified })
    .from(users)
    .where(eq(users.id, input.userId));
  if (!user || user.deactivatedAt) {
    throw new AppError("forbidden", defineMessage("this account is deactivated"));
  }
  if (!user.emailVerified) {
    throw new AppError("forbidden", defineMessage("verify your email before signing in"));
  }
  const now = deps.now();
  if (SSO_SESSION_PATHS.has(input.path)) {
    return {
      authenticatedAt: now,
      lastActiveAt: now,
      secondFactorAt: now,
      reauthenticatedAt: null,
      reauthMethod: null,
    };
  }
  if (input.isReissue) {
    return { lastActiveAt: now, ...(input.path === "/two-factor/verify-totp" && { secondFactorAt: now }) };
  }
  const isSecondFactorStep =
    input.path === "/two-factor/verify-totp" || input.path === "/two-factor/verify-backup-code";
  let firstFactor: AuthMethod | null = null;
  if (isSecondFactorStep) {
    const parsed = FirstFactorSchema.safeParse(await input.pendingFirstFactor());
    if (!parsed.success) {
      throw new AppError("unauthenticated", defineMessage("this sign-in expired; sign in again"));
    }
    firstFactor = parsed.data;
  }
  const authMethod = firstFactor ?? AUTH_METHOD_BY_SIGN_IN[input.signInKey];
  if (!authMethod) {
    throw new AppError("internal_error", defineMessage("a session was created outside a sign-in"));
  }
  return {
    authMethod,
    authenticatedAt: now,
    lastActiveAt: now,
    secondFactorAt: firstFactor || authMethod === "passkey" ? now : null,
    reauthenticatedAt: null,
    reauthMethod: null,
    vendorId: input.vendorId,
  };
}
