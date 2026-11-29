import { domainToASCII } from "node:url";
import type { Db } from "@marquekey/db";
import { resellerMembers } from "@marquekey/db/enterprise/resellers";
import { memberships } from "@marquekey/db/members";
import { passkeys } from "@marquekey/db/passkeys";
import { SOCIAL_PROVIDERS } from "@marquekey/db/social-providers";
import { twoFactors } from "@marquekey/db/two-factors";
import { accounts, emailChangeRequests, users, verifications } from "@marquekey/db/users";
import { vendors } from "@marquekey/db/vendors";
import { defineMessage, isLocaleAvailable } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import type { Role } from "@marquekey/platform/roles";
import { hashPassword } from "better-auth/crypto";
import { and, asc, eq, inArray, lt, ne } from "drizzle-orm";
import { z } from "zod";
import { recordUserEvent } from "../audit/audit.service.ts";
import { productGrantsOf } from "../enterprise/roles/roles.grants.ts";
import type { BaseDeps, Deps, Session, Tx } from "../infra/context.ts";
import { withVendor } from "../infra/db.ts";
import { AppError } from "../infra/errors.ts";
import { enqueueEmail } from "../infra/mailer.ts";
import { RESELLER_ROLE_EQUIVALENTS } from "../infra/reseller-roles.ts";
import { hasPasskey } from "../passkeys/passkeys.service.ts";
import { isSecondFactorDeferred } from "../sessions/sessions.better-auth.ts";
import { describeSessionLife, revokeUserSessions } from "../sessions/sessions.service.ts";

const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function parseEmailAddress(input: string): string | null {
  const trimmed = input.trim();
  const at = trimmed.lastIndexOf("@");
  if (at <= 0 || at === trimmed.length - 1) {
    return null;
  }
  const rawDomain = trimmed
    .slice(at + 1)
    .toLowerCase()
    .replace(/\.$/, "");
  const domain = /[\s/\\:@]/.test(rawDomain) ? "" : domainToASCII(rawDomain);
  const email = `${trimmed.slice(0, at).toLowerCase()}@${domain}`;
  if (!domain.split(".").every((label) => DOMAIN_LABEL.test(label)) || !z.email().safeParse(email).success) {
    return null;
  }
  return email;
}

export function normalizeEmail(email: string): string {
  return parseEmailAddress(email) ?? email.trim().toLowerCase().replace(/\.$/, "");
}

export function dashboardLink(publicUrl: string, path: string, params: Record<string, string>) {
  const url = new URL(`/dashboard${path}`, publicUrl);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

export async function singleVendorOf(db: Db | Tx, userId: string): Promise<string | null> {
  const rows = await db
    .select({ vendorId: memberships.vendorId })
    .from(memberships)
    .where(eq(memberships.userId, userId))
    .limit(2);
  return rows.length === 1 ? (rows[0]?.vendorId ?? null) : null;
}

async function grantsOf(deps: BaseDeps, userId: string, vendorId: string, role: Role) {
  const scoped = await withVendor(deps, vendorId);
  const grants = await productGrantsOf(scoped.db, {
    vendorId,
    userId,
    role,
    resellerId: null,
    breakGlass: null,
    apiKey: null,
  });
  return grants ? [...grants.user].map(([productId, levels]) => ({ productId, levels })) : [];
}

export async function getMe(deps: BaseDeps, session: Session) {
  const [user] = await deps.db.select().from(users).where(eq(users.id, session.userId));
  if (!user) {
    throw new AppError("unauthenticated", defineMessage("sign in to continue"));
  }
  const passkey = await hasPasskey(deps.db, user.id);
  const social = await deps.db
    .select({ id: accounts.id, provider: accounts.providerId, createdAt: accounts.createdAt })
    .from(accounts)
    .where(and(eq(accounts.userId, user.id), inArray(accounts.providerId, [...SOCIAL_PROVIDERS])))
    .orderBy(asc(accounts.createdAt));
  const vendorRows = await deps.db
    .select({
      membershipId: memberships.id,
      vendorId: vendors.id,
      name: vendors.name,
      slug: vendors.slug,
      role: memberships.role,
      isVendorCreator: memberships.isVendorCreator,
    })
    .from(memberships)
    .innerJoin(vendors, eq(vendors.id, memberships.vendorId))
    .where(eq(memberships.userId, user.id))
    .orderBy(asc(memberships.createdAt));
  const resellerRows = await deps.db
    .select({
      resellerId: resellerMembers.resellerId,
      vendorId: vendors.id,
      name: vendors.name,
      slug: vendors.slug,
      role: resellerMembers.role,
    })
    .from(resellerMembers)
    .innerJoin(vendors, eq(vendors.id, resellerMembers.vendorId))
    .where(eq(resellerMembers.userId, user.id))
    .orderBy(asc(resellerMembers.createdAt));
  const ownVendors = new Set(vendorRows.map((row) => row.vendorId));
  const resellerVendors = [
    ...new Map(
      resellerRows.filter((row) => !ownVendors.has(row.vendorId)).map((row) => [row.vendorId, row] as const),
    ).values(),
  ];
  const memberOf = [...vendorRows, ...resellerVendors];
  const life = await describeSessionLife(deps, session);
  const currentVendorId = session.vendorId ?? (memberOf.length === 1 ? (memberOf[0]?.vendorId ?? null) : null);
  return {
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      locale: user.locale,
      isInstanceOperator: user.isInstanceOperator,
      emailLogin: life.hasPassword,
      twoFactorEnabled: user.twoFactorEnabled,
      hasPasskey: Boolean(passkey),
      socialAccounts: social.flatMap((account) => {
        const provider = SOCIAL_PROVIDERS.find((name) => name === account.provider);
        return provider ? [{ id: account.id, provider, linkedAt: account.createdAt.toISOString() }] : [];
      }),
      createdAt: user.createdAt.toISOString(),
    },
    session: {
      id: session.id,
      kind: session.kind,
      authMethod: session.authMethod,
      ssoConnectionId: session.ssoConnectionId,
      authenticatedAt: session.authenticatedAt.toISOString(),
      secondFactorAt: session.secondFactorAt?.toISOString() ?? null,
      isSecondFactorDeferred: await isSecondFactorDeferred(
        deps,
        { secondFactorAt: session.secondFactorAt, user: session.user },
        vendorRows.find((row) => row.vendorId === currentVendorId) ?? null,
      ),
      expiresAt: life.expiresAt,
      idleExpiresAt: life.idleExpiresAt,
      vendorId: currentVendorId,
    },
    vendors: [
      ...(await Promise.all(
        vendorRows.map(async (row) => ({
          membershipId: row.membershipId,
          id: row.vendorId,
          name: row.name,
          slug: row.slug,
          role: row.role as Role,
          resellerId: null as string | null,
          grants: await grantsOf(deps, user.id, row.vendorId, row.role as Role),
        })),
      )),
      ...resellerVendors.map((row) => ({
        membershipId: row.resellerId,
        id: row.vendorId,
        name: row.name,
        slug: row.slug,
        role: RESELLER_ROLE_EQUIVALENTS[row.role] as Role,
        resellerId: row.resellerId as string | null,
        grants: [],
      })),
    ],
  };
}

export async function updateMe(deps: BaseDeps, session: Session, input: { name?: string; locale?: string | null }) {
  if (input.locale && !isLocaleAvailable(input.locale)) {
    throw new AppError(
      "invalid_request",
      defineMessage("locale: this release does not include {locale}"),
      {
        locale: input.locale,
      },
      { setting: "locale" },
    );
  }
  await deps.db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({
        ...(input.name !== undefined && { name: input.name }),
        ...(input.locale !== undefined && { locale: input.locale }),
        updatedAt: deps.now(),
      })
      .where(eq(users.id, session.userId));
    await recordUserEvent(tx, session.userId, "user.profile_updated", deps.now(), {
      fields: Object.keys(input).sort(),
    });
  });
  return getMe(deps, session);
}

async function sendPasswordReset(
  deps: Pick<Deps, "db" | "secrets" | "now" | "config">,
  input: { userId: string; email: string; token: string; minutes: number },
) {
  const [user] = await deps.db.select({ locale: users.locale }).from(users).where(eq(users.id, input.userId));
  await deps.db.transaction((tx) =>
    enqueueEmail(tx, deps, {
      to: input.email,
      locale: user?.locale ?? null,
      vendor: null,
      subject: defineMessage("Reset your password"),
      lines: [
        defineMessage("Someone asked to reset the password of your account."),
        defineMessage(
          "Use this link within {minutes} minutes to choose a new password. It also signs out every session.",
        ),
        defineMessage("If you did not ask for it, ignore this email."),
      ],
      values: { minutes: input.minutes },
      action: {
        label: defineMessage("Reset password"),
        url: dashboardLink(deps.config.MARQUEKEY_PUBLIC_URL, "/reset-password", { token: input.token }),
        isSecret: true,
      },
    }),
  );
}

export function queuePasswordReset(
  deps: Pick<Deps, "db" | "secrets" | "now" | "config" | "log">,
  input: { userId: string; email: string; token: string; minutes: number },
) {
  sendPasswordReset(deps, input).catch((error: unknown) =>
    deps.log("auth.password_reset_email_failed", { message: error instanceof Error ? error.message : String(error) }),
  );
}

export async function recordPasswordChange(deps: BaseDeps, userId: string, keepSessionId: string) {
  await deps.db.transaction(async (tx) => {
    const revoked = await revokeUserSessions(tx, userId, { sessionId: keepSessionId });
    await recordUserEvent(tx, userId, "user.password_changed", deps.now(), { revokedSessions: revoked });
  });
}

export async function setInstanceOperator(tx: Tx, userId: string, isOperator: boolean, at: Date): Promise<void> {
  await tx.update(users).set({ isInstanceOperator: isOperator, updatedAt: at }).where(eq(users.id, userId));
}

export async function demoteOtherOperators(tx: Tx, keepUserId: string, at: Date): Promise<{ id: string }[]> {
  return tx
    .update(users)
    .set({ isInstanceOperator: false, updatedAt: at })
    .where(and(eq(users.isInstanceOperator, true), ne(users.id, keepUserId)))
    .returning({ id: users.id });
}

export async function setTwoFactorEnabled(tx: Tx, userId: string, isEnabled: boolean, at: Date): Promise<void> {
  await tx.update(users).set({ twoFactorEnabled: isEnabled, updatedAt: at }).where(eq(users.id, userId));
}

export async function insertSsoUser(tx: Tx, input: { email: string; name: string; connectionId: string; at: Date }) {
  const userId = newId("usr_", input.at);
  await tx.insert(users).values({
    id: userId,
    name: input.name,
    email: input.email,
    emailVerified: true,
    provisionedByConnectionId: input.connectionId,
    createdAt: input.at,
    updatedAt: input.at,
  });
  return userId;
}

export async function takeOverUnverifiedUser(
  tx: Tx,
  userId: string,
  input: { name: string; connectionId: string; at: Date },
) {
  await tx.delete(accounts).where(eq(accounts.userId, userId));
  await tx.delete(passkeys).where(eq(passkeys.userId, userId));
  await tx.delete(twoFactors).where(eq(twoFactors.userId, userId));
  await revokeUserSessions(tx, userId);
  await tx
    .update(users)
    .set({
      name: input.name,
      emailVerified: true,
      twoFactorEnabled: false,
      provisionedByConnectionId: input.connectionId,
      updatedAt: input.at,
    })
    .where(eq(users.id, userId));
}

export async function insertUserWithPassword(
  tx: Tx,
  input: {
    email: string;
    name: string;
    password: string;
    isInstanceOperator?: boolean;
    locale?: string | null;
    at: Date;
  },
) {
  const userId = newId("usr_", input.at);
  await tx.insert(users).values({
    id: userId,
    name: input.name,
    email: input.email,
    emailVerified: true,
    isInstanceOperator: input.isInstanceOperator ?? false,
    locale: input.locale ?? null,
    createdAt: input.at,
    updatedAt: input.at,
  });
  await tx.insert(accounts).values({
    id: newId("lgn_", input.at),
    accountId: userId,
    providerId: "credential",
    userId,
    password: await hashPassword(input.password),
    createdAt: input.at,
    updatedAt: input.at,
  });
  return userId;
}

export async function insertUnverifiedUser(
  tx: Tx,
  input: { email: string; name: string; passwordHash: string; locale: string | null; at: Date },
): Promise<string | null> {
  const userId = newId("usr_", input.at);
  const [created] = await tx
    .insert(users)
    .values({
      id: userId,
      name: input.name,
      email: input.email,
      emailVerified: false,
      locale: input.locale,
      createdAt: input.at,
      updatedAt: input.at,
    })
    .onConflictDoNothing({ target: users.email })
    .returning({ id: users.id });
  if (!created) {
    return null;
  }
  await tx.insert(accounts).values({
    id: newId("lgn_", input.at),
    accountId: userId,
    providerId: "credential",
    userId,
    password: input.passwordHash,
    createdAt: input.at,
    updatedAt: input.at,
  });
  return userId;
}

export async function replaceUnverifiedCredential(
  tx: Tx,
  userId: string,
  input: { name: string; passwordHash: string; locale: string | null; at: Date },
): Promise<void> {
  const [replaced] = await tx
    .update(users)
    .set({ name: input.name, locale: input.locale, updatedAt: input.at })
    .where(and(eq(users.id, userId), eq(users.emailVerified, false)))
    .returning({ id: users.id });
  if (!replaced) {
    return;
  }
  await tx
    .update(accounts)
    .set({ password: input.passwordHash, updatedAt: input.at })
    .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "credential")));
}

export async function insertVerifiedUserWithoutPassword(
  tx: Tx,
  input: { email: string; name: string; locale: string | null; at: Date },
): Promise<string | null> {
  const [created] = await tx
    .insert(users)
    .values({
      id: newId("usr_", input.at),
      name: input.name,
      email: input.email,
      emailVerified: true,
      locale: input.locale,
      createdAt: input.at,
      updatedAt: input.at,
    })
    .onConflictDoNothing({ target: users.email })
    .returning({ id: users.id });
  return created?.id ?? null;
}

export async function takeOverUnverifiedAccount(tx: Tx, userId: string, takeover: { name: string; at: Date }) {
  await tx.delete(accounts).where(eq(accounts.userId, userId));
  await tx.delete(passkeys).where(eq(passkeys.userId, userId));
  await tx.delete(twoFactors).where(eq(twoFactors.userId, userId));
  await revokeUserSessions(tx, userId);
  await tx.delete(emailChangeRequests).where(eq(emailChangeRequests.userId, userId));
  await tx.delete(verifications).where(eq(verifications.value, userId));
  await tx
    .update(users)
    .set({ name: takeover.name, emailVerified: true, twoFactorEnabled: false, updatedAt: takeover.at })
    .where(eq(users.id, userId));
}

export async function passwordHashOf(db: Db | Tx, userId: string): Promise<string | null> {
  const [credential] = await db
    .select({ password: accounts.password })
    .from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "credential")));
  return credential?.password ?? null;
}

export async function credentialReplacedAt(db: Db | Tx, userId: string): Promise<Date | null> {
  const [credential] = await db
    .select({ createdAt: accounts.createdAt, updatedAt: accounts.updatedAt })
    .from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "credential")));
  return credential && credential.updatedAt > credential.createdAt ? credential.updatedAt : null;
}

export async function markEmailVerified(tx: Tx, userId: string, at: Date): Promise<void> {
  await tx.update(users).set({ emailVerified: true, updatedAt: at }).where(eq(users.id, userId));
}

export async function deleteUnverifiedUsersBefore(db: Db | Tx, cutoff: Date): Promise<number> {
  const deleted = await db
    .delete(users)
    .where(and(eq(users.emailVerified, false), lt(users.updatedAt, cutoff)))
    .returning({ id: users.id });
  return deleted.length;
}

export async function recordPasswordReset(deps: BaseDeps, userId: string) {
  await deps.db.transaction((tx) =>
    recordUserEvent(tx, userId, "user.password_changed", deps.now(), { via: "reset", sessionsRevoked: true }),
  );
}

export async function recordSocialAccount(
  deps: BaseDeps,
  userId: string,
  action: "user.social_account_linked" | "user.social_account_unlinked",
  data: { provider?: string; accountId?: string },
) {
  await deps.db.transaction((tx) => recordUserEvent(tx, userId, action, deps.now(), data));
}
