import { isIP, isIPv4, isIPv6 } from "node:net";
import type { Db } from "@marquekey/db";
import { resellerMembers } from "@marquekey/db/enterprise/resellers";
import { memberships } from "@marquekey/db/members";
import { passkeys } from "@marquekey/db/passkeys";
import { type AuthMethod, sessions } from "@marquekey/db/sessions";
import { accounts, emailChangeRequests, users, verifications } from "@marquekey/db/users";
import { isNotDeletedVendor, vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { addMinutes, addSeconds } from "@marquekey/platform/time";
import {
  type AuthenticatorTransportFuture,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import { verifyPassword } from "better-auth/crypto";
import { and, eq, gt, inArray, isNull, ne, or } from "drizzle-orm";
import { recordEvent, recordUserEvent } from "../audit/audit.service.ts";
import { ipv6Groups, rateLimitAddress } from "../infra/client-ip.ts";
import type { BaseDeps, Principal, Session, Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";

import { assertNotLocked, countFailure, enforceRateLimit, lockoutPolicy, perMinute } from "../infra/rate-limit.ts";
import { instanceSetting } from "../infra/settings.ts";
import { setPasskeyCounter } from "../passkeys/passkeys.service.ts";
import { idleExpiresAt, secondFactorRequired } from "./sessions.better-auth.ts";
import type { PasskeyAssertion } from "./sessions.schemas.ts";

const SESSIONS_ORDER: Keyset = { sort: sessions.lastActiveAt, id: sessions.id, direction: "desc" };

export function passkeyRelyingParty(publicUrl: string): { id: string; origin: string } | null {
  const url = new URL(publicUrl);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) !== 0) {
    return null;
  }
  return { id: host, origin: url.origin };
}

export async function throttleSignInIp(deps: BaseDeps, ip: string) {
  const limit = await perMinute(deps.db, "auth.loginPerIpPerMinute");
  await enforceRateLimit(deps.db, `login:ip:${rateLimitAddress(ip)}`, limit, deps.now());
}

export async function assertSignInAccountOpen(deps: BaseDeps, account: string) {
  await assertNotLocked(deps.db, `login:account:${account}`, deps.now());
}

export type FailedStep = "sign_in" | "reauthentication" | "second_factor";

export async function countFailedAttempt(deps: BaseDeps, key: string, userId: string | null, step: FailedStep) {
  const at = deps.now();
  const lockedUntil = await countFailure(deps.db, key, await lockoutPolicy(deps.db), at);
  await deps.db.transaction(async (tx) => {
    await recordUserEvent(tx, userId ?? "", "user.sign_in_failed", at, { step });
    if (lockedUntil) {
      await recordUserEvent(tx, userId ?? "", "user.locked_out", at, { step, lockedUntil: lockedUntil.toISOString() });
    }
  });
}

export async function countFailedSignIn(deps: BaseDeps, account: string) {
  const [user] = await deps.db.select({ id: users.id }).from(users).where(eq(users.email, account));
  await countFailedAttempt(deps, `login:account:${account}`, user?.id ?? null, "sign_in");
}

export async function completeSignIn(deps: BaseDeps, sessionId: string) {
  const [session] = await deps.db
    .select({ userId: sessions.userId, authMethod: sessions.authMethod })
    .from(sessions)
    .where(and(eq(sessions.id, sessionId), eq(sessions.kind, "web")));
  if (!session) {
    return;
  }
  await deps.db.transaction(async (tx) => {
    await tx.delete(verifications).where(eq(verifications.value, session.userId));
    await recordUserEvent(tx, session.userId, "user.signed_in", deps.now(), { method: session.authMethod, sessionId });
  });
}

function challengeKey(sessionId: string): string {
  return `passkey-challenge-${sessionId}`;
}

async function assertPasskeysUsable(deps: BaseDeps) {
  const relyingParty = passkeyRelyingParty(deps.config.MARQUEKEY_PUBLIC_URL);
  if (!relyingParty || !(await instanceSetting(deps.db, "auth.passkeysEnabled"))) {
    throw new AppError("not_found", defineMessage("route not found"));
  }
  return relyingParty;
}

export async function createSessionPasskeyChallenge(deps: BaseDeps, current: Session) {
  const relyingParty = await assertPasskeysUsable(deps);
  const owned = await deps.db
    .select({ credentialID: passkeys.credentialID, transports: passkeys.transports })
    .from(passkeys)
    .where(eq(passkeys.userId, current.userId));
  if (owned.length === 0) {
    throw new AppError("invalid_request", defineMessage("you have no passkeys"));
  }
  const options = await generateAuthenticationOptions({
    rpID: relyingParty.id,
    userVerification: "required",
    allowCredentials: owned.map((passkey) => ({
      id: passkey.credentialID,
      transports: passkey.transports ? (passkey.transports.split(",") as AuthenticatorTransportFuture[]) : undefined,
    })),
  });
  const now = deps.now();
  const challengeSeconds = await instanceSetting(deps.db, "auth.passkeyChallengeSeconds");
  await deps.db.transaction((tx) =>
    saveVerification(tx, {
      identifier: challengeKey(current.id),
      value: options.challenge,
      expiresAt: addSeconds(now, challengeSeconds),
      at: now,
    }),
  );
  return options;
}

export async function saveVerification(
  tx: Tx,
  input: { identifier: string; value: string; expiresAt: Date; at: Date },
): Promise<void> {
  await tx.delete(verifications).where(eq(verifications.identifier, input.identifier));
  await tx.insert(verifications).values({
    id: newId("vrf_", input.at),
    identifier: input.identifier,
    value: input.value,
    expiresAt: input.expiresAt,
    createdAt: input.at,
    updatedAt: input.at,
  });
}

export async function consumeVerification(
  db: Db | Tx,
  input: { identifier: string; at: Date; value?: string },
): Promise<string | null> {
  const [found] = await db
    .delete(verifications)
    .where(
      and(
        eq(verifications.identifier, input.identifier),
        gt(verifications.expiresAt, input.at),
        input.value === undefined ? undefined : eq(verifications.value, input.value),
      ),
    )
    .returning({ value: verifications.value });
  return found?.value ?? null;
}

export async function verifySessionPasskey(deps: BaseDeps, current: Session, assertion: PasskeyAssertion) {
  const relyingParty = await assertPasskeysUsable(deps);
  const challenge = await consumeVerification(deps.db, { identifier: challengeKey(current.id), at: deps.now() });
  const [passkey] = await deps.db
    .select()
    .from(passkeys)
    .where(and(eq(passkeys.credentialID, assertion.id), eq(passkeys.userId, current.userId)));
  if (!challenge || !passkey) {
    return false;
  }
  const verification = await verifyAuthenticationResponse({
    response: assertion,
    expectedChallenge: challenge,
    expectedOrigin: relyingParty.origin,
    expectedRPID: relyingParty.id,
    credential: {
      id: passkey.credentialID,
      publicKey: new Uint8Array(Buffer.from(passkey.publicKey, "base64")),
      counter: passkey.counter,
    },
    requireUserVerification: true,
  }).catch(() => null);
  if (!verification?.verified) {
    return false;
  }
  await setPasskeyCounter(deps.db, passkey.id, verification.authenticationInfo.newCounter);
  return true;
}

const REAUTH_METHODS: readonly AuthMethod[] = ["password", "passkey"];

function isProof(method: AuthMethod | null): method is "password" | "passkey" {
  return method !== null && REAUTH_METHODS.includes(method);
}

async function hasOwnProofMethod(db: Db | Tx, session: Session) {
  if (session.user.hasPasskey) {
    return true;
  }
  const [credential] = await db
    .select({ password: accounts.password })
    .from(accounts)
    .where(and(eq(accounts.userId, session.userId), eq(accounts.providerId, "credential")));
  return Boolean(credential?.password);
}

export type ReauthScope = "vendor" | "credentials" | "instance";

export async function assertReauthenticated(
  deps: BaseDeps,
  session: Session,
  db: Db | Tx = deps.db,
  scope: ReauthScope = "vendor",
): Promise<AuthMethod> {
  const minutes = await instanceSetting(db, "auth.reauthMinutes");
  const now = deps.now();
  const isFresh = (at: Date) => addMinutes(at, minutes) >= now;
  const acceptsSso = scope !== "instance";
  const isSsoProof = async (method: AuthMethod | null) =>
    acceptsSso && method === "sso" && (scope === "vendor" || !(await hasOwnProofMethod(db, session)));
  const reauthMethod = session.reauthenticatedAt && isFresh(session.reauthenticatedAt) ? session.reauthMethod : null;
  if (reauthMethod && (isProof(reauthMethod) || (await isSsoProof(reauthMethod)))) {
    return reauthMethod;
  }
  if (session.kind === "web" && isFresh(session.authenticatedAt)) {
    if (isProof(session.authMethod) || (await isSsoProof(session.authMethod))) {
      return session.authMethod;
    }
    if ((acceptsSso || session.authMethod !== "sso") && !(await hasOwnProofMethod(db, session))) {
      return session.authMethod;
    }
  }
  throw new AppError("reauth_required", defineMessage("confirm it is you to continue"));
}

export function assertOperatorReauthenticated(deps: BaseDeps, session: Session, db: Db | Tx = deps.db) {
  return assertReauthenticated(deps, session, db, "instance");
}

export async function assertOwnerProof(deps: BaseDeps, principal: Principal, db: Db | Tx = deps.db) {
  if (!principal.session) {
    throw new AppError("panel_session_required", defineMessage("this action needs a signed-in dashboard session"));
  }
  if (!principal.session.secondFactorAt) {
    throw secondFactorRequired({
      totp: principal.session.user.twoFactorEnabled,
      passkey: principal.session.user.hasPasskey,
    });
  }
  await assertReauthenticated(deps, principal.session, db);
}

export async function throttlePasswordCheck(deps: BaseDeps, userId: string, ip: string) {
  const limit = await perMinute(deps.db, "auth.reauthPerIpPerMinute");
  await enforceRateLimit(deps.db, `reauth:ip:${rateLimitAddress(ip)}`, limit, deps.now());
  await assertNotLocked(deps.db, `reauth:account:${userId}`, deps.now());
}

export async function countFailedPasswordCheck(deps: BaseDeps, userId: string) {
  await countFailedAttempt(deps, `reauth:account:${userId}`, userId, "reauthentication");
}

export async function reauthenticate(
  deps: BaseDeps,
  current: Session,
  proof: { password?: string | undefined; passkey?: PasskeyAssertion | undefined },
  ip: string,
) {
  if (!proof.passkey && proof.password === undefined) {
    throw new AppError("invalid_request", defineMessage("send your password or a passkey"));
  }
  await throttlePasswordCheck(deps, current.userId, ip);
  if (proof.passkey) {
    if (!(await verifySessionPasskey(deps, current, proof.passkey))) {
      await countFailedPasswordCheck(deps, current.userId);
      throw new AppError("invalid_passkey", defineMessage("the passkey was not accepted"));
    }
  } else {
    const [credential] = await deps.db
      .select({ password: accounts.password })
      .from(accounts)
      .where(and(eq(accounts.userId, current.userId), eq(accounts.providerId, "credential")));
    const isValid = credential?.password
      ? await verifyPassword({ hash: credential.password, password: proof.password ?? "" })
      : false;
    if (!isValid) {
      await countFailedPasswordCheck(deps, current.userId);
      throw new AppError("invalid_password", defineMessage("the password is not correct"));
    }
  }
  const now = deps.now();
  await deps.db
    .update(sessions)
    .set({ reauthenticatedAt: now, reauthMethod: proof.passkey ? "passkey" : "password" })
    .where(eq(sessions.id, current.id));
  return { reauthenticatedAt: now.toISOString() };
}

export async function selectSessionVendor(deps: BaseDeps, current: Session, membershipId: string) {
  if (current.kind !== "web") {
    throw new AppError(
      "panel_session_required",
      defineMessage("a CLI session stays in the vendor it signed in to; sign in again for another one"),
    );
  }
  const [membership] = await deps.db
    .select({ vendorId: memberships.vendorId })
    .from(memberships)
    .innerJoin(vendors, eq(vendors.id, memberships.vendorId))
    .where(and(eq(memberships.id, membershipId), eq(memberships.userId, current.userId), isNotDeletedVendor))
    .union(
      deps.db
        .select({ vendorId: resellerMembers.vendorId })
        .from(resellerMembers)
        .innerJoin(vendors, eq(vendors.id, resellerMembers.vendorId))
        .where(
          and(
            eq(resellerMembers.resellerId, membershipId),
            eq(resellerMembers.userId, current.userId),
            isNotDeletedVendor,
          ),
        ),
    );
  if (!membership) {
    throw new AppError("not_found", defineMessage("vendor not found"));
  }
  if (current.authMethod === "sso" && membership.vendorId !== current.vendorId) {
    throw new AppError(
      "own_login_required",
      defineMessage(
        "an SSO session stays in the vendor of its connection; sign in with your own method for another one",
      ),
    );
  }
  await deps.db.update(sessions).set({ vendorId: membership.vendorId }).where(eq(sessions.id, current.id));
  return { vendorId: membership.vendorId };
}

function approximateIpOf(raw: string | null): string | null {
  const ip = (raw ?? "").replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");
  if (isIPv4(ip)) {
    return `${ip.split(".").slice(0, 3).join(".")}.0`;
  }
  if (isIPv6(ip)) {
    return `${ipv6Groups(ip).slice(0, 3).join(":")}::`;
  }
  return null;
}

export async function listOwnSessions(deps: BaseDeps, current: Session, request: PageRequest) {
  const window = await pageWindow(deps.db, request, "ses_");
  const rows = await deps.db
    .select()
    .from(sessions)
    .where(and(eq(sessions.userId, current.userId), ownVendorSessions(current), afterPosition(window, SESSIONS_ORDER)))
    .orderBy(...orderOf(SESSIONS_ORDER))
    .limit(window.limit + 1);
  return toPage(
    rows,
    window,
    (row) => ({ key: row.lastActiveAt, id: row.id }),
    (row) => ({
      id: row.id,
      kind: row.kind,
      authMethod: row.authMethod,
      modeMax: row.modeMax,
      userAgent: row.userAgent ?? null,
      approximateIp: approximateIpOf(row.ipAddress),
      authenticatedAt: row.authenticatedAt.toISOString(),
      lastActiveAt: row.lastActiveAt.toISOString(),
      isCurrent: row.id === current.id,
    }),
  );
}

function ownVendorSessions(current: Session) {
  return current.vendorId === null ? undefined : or(isNull(sessions.vendorId), eq(sessions.vendorId, current.vendorId));
}

const REVOKED_SESSION = {
  id: sessions.id,
  kind: sessions.kind,
  vendorId: sessions.vendorId,
  modeMax: sessions.modeMax,
  userAgent: sessions.userAgent,
};

type RevokedSession = Pick<typeof sessions.$inferSelect, keyof typeof REVOKED_SESSION>;

async function recordCliRevocations(
  tx: Tx,
  userId: string,
  revoked: readonly RevokedSession[],
  reason: "logout" | "dashboard",
  at: Date,
) {
  for (const session of revoked) {
    if (session.kind !== "cli" || !session.vendorId || !session.modeMax) {
      continue;
    }
    await recordEvent(
      tx,
      { type: "user", id: userId },
      {
        action: "cli.session_revoked",
        vendorId: session.vendorId,
        at,
        data: { sessionId: session.id, userAgent: session.userAgent ?? "", modeMax: session.modeMax, reason },
      },
    );
  }
}

export async function signOutCliSession(deps: BaseDeps, current: Session) {
  await deps.db.transaction(async (tx) => {
    const deleted = await tx
      .delete(sessions)
      .where(and(eq(sessions.id, current.id), eq(sessions.kind, "cli")))
      .returning(REVOKED_SESSION);
    await recordCliRevocations(tx, current.userId, deleted, "logout", deps.now());
  });
}

export async function revokeOwnSession(deps: BaseDeps, current: Session, sessionId: string) {
  await assertReauthenticated(deps, current);
  await deps.db.transaction(async (tx) => {
    const deleted = await tx
      .delete(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.userId, current.userId), ownVendorSessions(current)))
      .returning(REVOKED_SESSION);
    if (deleted.length === 0) {
      throw new AppError("not_found", defineMessage("session not found"));
    }
    await recordCliRevocations(tx, current.userId, deleted, "dashboard", deps.now());
    await recordUserEvent(tx, current.userId, "user.sessions_revoked", deps.now(), { scope: "one", count: 1 });
  });
  return { status: true as const };
}

export async function revokeOwnOtherSessions(deps: BaseDeps, current: Session) {
  await assertReauthenticated(deps, current);
  const count = await deps.db.transaction(async (tx) => {
    const deleted = await tx
      .delete(sessions)
      .where(and(eq(sessions.userId, current.userId), ne(sessions.id, current.id), ownVendorSessions(current)))
      .returning(REVOKED_SESSION);
    await recordCliRevocations(tx, current.userId, deleted, "dashboard", deps.now());
    await tx.delete(emailChangeRequests).where(eq(emailChangeRequests.userId, current.userId));
    await recordUserEvent(tx, current.userId, "user.sessions_revoked", deps.now(), {
      scope: "others",
      count: deleted.length,
    });
    return deleted.length;
  });
  return { revoked: count };
}

export async function clearSecondFactorOfSessions(db: Db | Tx, userId: string) {
  await db.update(sessions).set({ secondFactorAt: null }).where(eq(sessions.userId, userId));
}

export async function markSecondFactor(db: Db | Tx, sessionId: string, at: Date) {
  await db.update(sessions).set({ secondFactorAt: at }).where(eq(sessions.id, sessionId));
}

export async function revokeUserSessions(tx: Tx, userId: string, keep: { sessionId?: string } = {}): Promise<number> {
  const revoked = await tx
    .delete(sessions)
    .where(and(eq(sessions.userId, userId), keep.sessionId ? ne(sessions.id, keep.sessionId) : undefined))
    .returning({ id: sessions.id });
  return revoked.length;
}

export async function revokeConnectionSessions(tx: Tx, connectionId: string, userIds?: readonly string[]) {
  const revoked = await tx
    .delete(sessions)
    .where(
      and(eq(sessions.ssoConnectionId, connectionId), userIds ? inArray(sessions.userId, [...userIds]) : undefined),
    )
    .returning({ id: sessions.id });
  return revoked.length;
}

export async function endReplacedSession(db: Db | Tx, replacedId: string | null, keptId: string) {
  if (!replacedId || replacedId === keptId) {
    return;
  }
  await db.delete(sessions).where(eq(sessions.id, replacedId));
}

export async function recordSsoReauthentication(db: Db | Tx, sessionId: string, at: Date) {
  await db.update(sessions).set({ reauthenticatedAt: at, reauthMethod: "sso" }).where(eq(sessions.id, sessionId));
}

export async function revokeVendorSessions(tx: Tx, vendorId: string, userId: string, hasOtherVendors: boolean) {
  const revoked = await tx
    .delete(sessions)
    .where(
      and(
        eq(sessions.userId, userId),
        hasOtherVendors
          ? eq(sessions.vendorId, vendorId)
          : or(isNull(sessions.vendorId), eq(sessions.vendorId, vendorId)),
      ),
    )
    .returning({ id: sessions.id });
  return revoked.length;
}

export async function describeSessionLife(deps: BaseDeps, current: Session) {
  const [row] = await deps.db
    .select({ expiresAt: sessions.expiresAt, lastActiveAt: sessions.lastActiveAt })
    .from(sessions)
    .where(eq(sessions.id, current.id));
  const [credential] = await deps.db
    .select({ password: accounts.password })
    .from(accounts)
    .where(and(eq(accounts.userId, current.userId), eq(accounts.providerId, "credential")));
  const lastActiveAt = row?.lastActiveAt ?? deps.now();
  return {
    expiresAt: (row?.expiresAt ?? deps.now()).toISOString(),
    idleExpiresAt: (await idleExpiresAt(deps, { kind: current.kind, lastActiveAt })).toISOString(),
    hasPassword: Boolean(credential?.password),
  };
}
