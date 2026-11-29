import { timingSafeEqual } from "node:crypto";
import { domains } from "@marquekey/db/domains";
import { resellerMembers } from "@marquekey/db/enterprise/resellers";
import { scimUsers } from "@marquekey/db/enterprise/scim";
import { ssoAuthRequests, ssoConnectionDomains, ssoConnections, ssoIdentities } from "@marquekey/db/enterprise/sso";
import { memberships } from "@marquekey/db/members";
import { passkeys } from "@marquekey/db/passkeys";
import { sessions } from "@marquekey/db/sessions";
import { accounts, users } from "@marquekey/db/users";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { roleAllows } from "@marquekey/platform/roles";
import { hashSecret } from "@marquekey/platform/secrets";
import { addMinutes } from "@marquekey/platform/time";
import { and, eq, gt, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import * as oidc from "openid-client";
import { z } from "zod";
import { recordEvent } from "../../audit/audit.service.ts";
import {
  assertCapabilityEnabled,
  assertWithinLimit,
  capabilityLimit,
  capabilityStatus,
} from "../../capabilities/capabilities.service.ts";
import { assertWithinPlan } from "../../cloud-plans/cloud-plans.limits.ts";
import { rateLimitAddress } from "../../infra/client-ip.ts";
import type { Actor, Deps, Session, Tx } from "../../infra/context.ts";
import { withVendor } from "../../infra/db.ts";
import { AppError } from "../../infra/errors.ts";
import { enforceRateLimit, perMinute } from "../../infra/rate-limit.ts";
import { instanceSetting } from "../../infra/settings.ts";
import { consumePendingInvitationFor } from "../../invitations/invitations.service.ts";
import { insertMembership } from "../../members/members.service.ts";
import { recordSsoReauthentication } from "../../sessions/sessions.service.ts";
import { insertSsoUser, singleVendorOf, takeOverUnverifiedUser } from "../../users/users.service.ts";
import { assertNotResellerMember } from "../resellers/resellers.members.ts";
import { exchangeOidcCode, oidcAuthorizationUrl } from "./sso.oidc.ts";
import { newSamlRequestId, samlAuthorizationUrl, validateSamlResponse } from "./sso.saml.ts";
import { ssoSeatsUsedBeyond } from "./sso.seats.ts";
import { emailBelongsToDomain, parseConnection, type SsoConnection, ssoSecretAad } from "./sso.service.ts";

export const SSO_COOKIE = "__Host-marquekey.sso";
export const SSO_ERROR_PATH = "/dashboard/sso/error";
const AUTH_TIME_TOLERANCE_MS = 120_000;
const DEFAULT_RETURN_PATH = "/dashboard";
const INVALID_FLOW = defineMessage("this SSO sign-in is not valid in this browser or has expired; start again");

export const SsoStartSchema = z
  .object({
    connectionId: z.string().min(1).max(100),
    purpose: z.enum(["login", "test", "reauth"]),
    returnPath: z.string().max(2000).optional(),
  })
  .strict();

export interface SsoOutcome {
  location: string;
  clearsBinding: boolean;
  session: {
    userId: string;
    vendorId: string;
    connectionId: string;
    idpMfa: boolean;
    replaceSessionId: string | null;
  } | null;
}

interface ProviderIdentity {
  subject: string;
  email: string;
  name: string;
  emailVerified: boolean | null;
  idpMfa: boolean;
}

type RequestRow = typeof ssoAuthRequests.$inferSelect;

type Admission =
  | { kind: "admitted"; userId: string }
  | { kind: "link"; requestId: string }
  | { kind: "locked" }
  | { kind: "limit"; used: number };

const STAGES = {
  oidc: [isNull(ssoAuthRequests.resultSubject), isNotNull(ssoAuthRequests.oidcState)],
  saml: [isNull(ssoAuthRequests.resultSubject), isNotNull(ssoAuthRequests.samlRequestId)],
  acs: [isNotNull(ssoAuthRequests.resultSubject), isNotNull(ssoAuthRequests.samlRequestId)],
  result: [isNotNull(ssoAuthRequests.resultSubject), isNull(ssoAuthRequests.samlRequestId)],
};

const ClaimsSchema = z.record(z.string(), z.unknown());

function withQuery(path: string, name: string, value: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}${name}=${encodeURIComponent(value)}`;
}

function validReturnPath(publicUrl: string, path: string): string | null {
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) {
    return null;
  }
  const base = new URL(publicUrl);
  const url = new URL(path, base);
  return url.origin === base.origin ? `${url.pathname}${url.search}${url.hash}` : null;
}

function ssoUnavailable() {
  return new AppError("sso_unavailable", defineMessage("this SSO connection is not available"));
}

async function throttleFlow(deps: Deps, ip: string) {
  const limit = await perMinute(deps.db, "sso.flowsPerIpPerMinute");
  await enforceRateLimit(deps.db, `sso:ip:${rateLimitAddress(ip)}`, limit, deps.now());
}

async function loadConnection(deps: Deps, id: string): Promise<SsoConnection> {
  const [row] = await deps.db.select().from(ssoConnections).where(eq(ssoConnections.id, id));
  if (!row) {
    throw ssoUnavailable();
  }
  return parseConnection(row);
}

async function requestExpiry(deps: Deps, db: Deps["db"] | Tx) {
  return addMinutes(deps.now(), await instanceSetting(db, "sso.requestMinutes"));
}

async function insertResultRow(
  db: Deps["db"] | Tx,
  deps: Deps,
  values: Omit<typeof ssoAuthRequests.$inferInsert, "id" | "createdAt" | "expiresAt">,
) {
  const id = newId("ssi_", deps.now());
  await db.insert(ssoAuthRequests).values({
    ...values,
    id,
    createdAt: deps.now(),
    expiresAt: await requestExpiry(deps, db),
  });
  return id;
}

function resultColumns(identity: ProviderIdentity) {
  return {
    resultSubject: identity.subject,
    resultEmail: identity.email,
    resultName: identity.name,
    resultIdpMfa: identity.idpMfa,
    resultEmailVerified: identity.emailVerified,
  };
}

function identityOf(row: RequestRow): ProviderIdentity {
  if (!row.resultSubject || !row.resultEmail) {
    throw new AppError("sso_invalid_request", INVALID_FLOW);
  }
  return {
    subject: row.resultSubject,
    email: row.resultEmail,
    name: row.resultName ?? row.resultEmail,
    emailVerified: row.resultEmailVerified,
    idpMfa: row.resultIdpMfa ?? false,
  };
}

async function assertMayTest(deps: Deps, connection: SsoConnection, session: Session) {
  const [membership] = await deps.db
    .select({ role: memberships.role })
    .from(memberships)
    .where(and(eq(memberships.vendorId, connection.vendorId), eq(memberships.userId, session.userId)));
  if (!membership) {
    throw ssoUnavailable();
  }
  if (!session.secondFactorAt || !roleAllows(membership.role, "sso:manage", "write", "live")) {
    throw new AppError("forbidden", defineMessage("testing an SSO connection needs the owner of the vendor"));
  }
  await assertCapabilityEnabled(deps, "auth.sso", connection.vendorId);
}

export async function startSsoFlow(
  deps: Deps,
  input: z.infer<typeof SsoStartSchema> & { session: Session | null; ip: string },
) {
  await throttleFlow(deps, input.ip);
  if (input.purpose !== "login" && !input.session) {
    throw new AppError("unauthenticated", defineMessage("sign in to continue"));
  }
  const connection = await loadConnection(deps, input.connectionId);
  if (input.purpose !== "test" && connection.status !== "active") {
    throw ssoUnavailable();
  }
  const fallback = input.purpose === "test" ? "/dashboard/organization/sso" : DEFAULT_RETURN_PATH;
  const returnPath = validReturnPath(deps.config.MARQUEKEY_PUBLIC_URL, input.returnPath ?? fallback);
  if (!returnPath) {
    throw new AppError(
      "invalid_request",
      defineMessage("returnPath: must be a path of the dashboard"),
      {},
      { setting: "returnPath" },
    );
  }
  if (input.purpose === "test" && input.session) {
    await assertMayTest(deps, connection, input.session);
  }
  if (input.purpose === "reauth" && input.session) {
    const scoped = await withVendor(deps, connection.vendorId);
    const [identity] = await scoped.db
      .select({ subject: ssoIdentities.subject })
      .from(ssoIdentities)
      .where(
        and(
          eq(ssoIdentities.vendorId, connection.vendorId),
          eq(ssoIdentities.ssoConnectionId, connection.id),
          eq(ssoIdentities.userId, input.session.userId),
        ),
      );
    const vendorId = input.session.vendorId ?? (await singleVendorOf(deps.db, input.session.userId));
    if (!identity || vendorId !== connection.vendorId) {
      throw new AppError("forbidden", defineMessage("you have no account in this SSO connection"));
    }
  }
  const binding = deps.randomBytes(32).toString("base64url");
  const id = newId("ssi_", deps.now());
  const isReauth = input.purpose === "reauth";
  const request = {
    id,
    vendorId: connection.vendorId,
    ssoConnectionId: connection.id,
    purpose: input.purpose,
    sessionId: isReauth ? (input.session?.id ?? null) : null,
    browserBindingHash: hashSecret(binding),
    returnPath,
    createdAt: deps.now(),
    expiresAt: await requestExpiry(deps, deps.db),
  };
  if (connection.protocol === "saml") {
    const samlRequestId = newSamlRequestId();
    await deps.db.insert(ssoAuthRequests).values({ ...request, samlRequestId });
    const location = await samlAuthorizationUrl(deps, connection, {
      requestId: samlRequestId,
      relayState: id,
      isReauth,
    });
    return { location, binding, protocol: connection.protocol };
  }
  const state = `${id}.${deps.randomBytes(32).toString("base64url")}`;
  const nonce = oidc.randomNonce();
  const codeVerifier = oidc.randomPKCECodeVerifier();
  await deps.db
    .insert(ssoAuthRequests)
    .values({ ...request, oidcState: state, oidcNonce: nonce, oidcCodeVerifier: codeVerifier });
  const location = await oidcAuthorizationUrl(deps, connection, { state, nonce, codeVerifier, isReauth });
  return { location, binding, protocol: connection.protocol };
}

async function consumeRequest(
  deps: Deps,
  conditions: { id: string; connectionId?: string; purposes: RequestRow["purpose"][]; stage: keyof typeof STAGES },
  binding: string | null,
) {
  const [row] = await deps.db
    .select()
    .from(ssoAuthRequests)
    .where(
      and(
        eq(ssoAuthRequests.id, conditions.id),
        inArray(ssoAuthRequests.purpose, conditions.purposes),
        conditions.connectionId ? eq(ssoAuthRequests.ssoConnectionId, conditions.connectionId) : undefined,
        ...STAGES[conditions.stage],
        gt(ssoAuthRequests.expiresAt, deps.now()),
      ),
    );
  const actual = Buffer.from(binding ? hashSecret(binding) : "");
  const expected = Buffer.from(row?.browserBindingHash ?? "");
  if (!row || actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new AppError("sso_invalid_request", INVALID_FLOW);
  }
  const [consumed] = await deps.db.delete(ssoAuthRequests).where(eq(ssoAuthRequests.id, row.id)).returning();
  if (!consumed) {
    throw new AppError("sso_invalid_request", INVALID_FLOW);
  }
  return consumed;
}

async function knownUserOf(deps: Deps, connection: SsoConnection, subject: string) {
  const scoped = await withVendor(deps, connection.vendorId);
  const [known] = await scoped.db
    .select({ userId: ssoIdentities.userId })
    .from(ssoIdentities)
    .where(
      and(
        eq(ssoIdentities.vendorId, connection.vendorId),
        eq(ssoIdentities.ssoConnectionId, connection.id),
        eq(ssoIdentities.subject, subject),
      ),
    );
  return known?.userId ?? null;
}

async function resolveCandidate(deps: Deps, connection: SsoConnection, identity: ProviderIdentity) {
  const known = await knownUserOf(deps, connection, identity.subject);
  if (known) {
    return known;
  }
  const [user] = await deps.db.select({ id: users.id }).from(users).where(eq(users.email, identity.email));
  return user?.id ?? null;
}

async function recordFailedTest(deps: Deps, row: RequestRow, error: unknown): Promise<string> {
  if (row.purpose !== "test" || !(error instanceof AppError)) {
    throw error;
  }
  deps.log("auth.login.failed", { method: "sso", reason: error.code, detail: error.message, purpose: "test" });
  const testId = await insertResultRow(deps.db, deps, {
    vendorId: row.vendorId,
    ssoConnectionId: row.ssoConnectionId,
    purpose: "test",
    browserBindingHash: row.browserBindingHash,
    resultError: error.message,
    returnPath: row.returnPath,
  });
  return withQuery(row.returnPath, "test", testId);
}

async function finishProviderResponse(
  deps: Deps,
  input: {
    row: RequestRow;
    connection: SsoConnection;
    identity: ProviderIdentity;
    claims: Record<string, unknown>;
    isFresh: boolean;
    browserSession: Session | null;
  },
): Promise<SsoOutcome> {
  const { row, connection, identity } = input;
  const base = { clearsBinding: true, session: null };
  if (row.purpose === "test") {
    const testId = await deps.db.transaction(async (tx) => {
      await tx
        .update(ssoConnections)
        .set({ lastTestPassedAt: deps.now() })
        .where(
          and(
            eq(ssoConnections.id, connection.id),
            or(isNull(ssoConnections.identityChangedAt), lte(ssoConnections.identityChangedAt, row.createdAt)),
          ),
        );
      return insertResultRow(tx, deps, {
        vendorId: connection.vendorId,
        ssoConnectionId: connection.id,
        purpose: "test",
        browserBindingHash: row.browserBindingHash,
        ...resultColumns(identity),
        resultClaims: JSON.parse(JSON.stringify(input.claims)),
        returnPath: row.returnPath,
      });
    });
    return { ...base, location: withQuery(row.returnPath, "test", testId) };
  }
  if (connection.status !== "active") {
    throw ssoUnavailable();
  }
  if (row.purpose === "reauth") {
    const [session] = await deps.db
      .select({ id: sessions.id, userId: sessions.userId })
      .from(sessions)
      .where(eq(sessions.id, row.sessionId ?? ""));
    if (!session) {
      throw new AppError(
        "sso_invalid_request",
        defineMessage("the session to confirm no longer exists; sign in again"),
      );
    }
    if ((await knownUserOf(deps, connection, identity.subject)) !== session.userId) {
      throw new AppError("forbidden", defineMessage("this SSO account is not the one of your session"));
    }
    if (!input.isFresh) {
      throw new AppError(
        "sso_invalid_response",
        defineMessage("the identity provider did not ask you to sign in again"),
      );
    }
    await recordSsoReauthentication(deps.db, session.id, deps.now());
    return { ...base, location: row.returnPath };
  }
  const candidate = await resolveCandidate(deps, connection, identity);
  if (input.browserSession && input.browserSession.userId !== candidate) {
    const pendingId = await insertResultRow(deps.db, deps, {
      vendorId: connection.vendorId,
      ssoConnectionId: connection.id,
      purpose: "login",
      browserBindingHash: row.browserBindingHash,
      ...resultColumns(identity),
      returnPath: row.returnPath,
    });
    return { ...base, clearsBinding: false, location: withQuery("/dashboard/sso/confirm", "request", pendingId) };
  }
  return admitSsoUser(deps, connection, identity, {
    returnPath: row.returnPath,
    browserBindingHash: row.browserBindingHash,
    replaceSessionId: input.browserSession?.id ?? null,
  });
}

export async function finishOidcCallback(
  deps: Deps,
  input: { connectionId: string; search: string; binding: string | null; browserSession: Session | null; ip: string },
): Promise<SsoOutcome> {
  await throttleFlow(deps, input.ip);
  const state = new URLSearchParams(input.search).get("state") ?? "";
  const row = await consumeRequest(
    deps,
    {
      id: state.split(".")[0] ?? "",
      connectionId: input.connectionId,
      purposes: ["login", "test", "reauth"],
      stage: "oidc",
    },
    input.binding,
  );
  const connection = await loadConnection(deps, row.ssoConnectionId);
  if (row.oidcState !== state || !row.oidcNonce || !row.oidcCodeVerifier || connection.protocol !== "oidc") {
    throw new AppError("sso_invalid_request", INVALID_FLOW);
  }
  let exchanged: Awaited<ReturnType<typeof exchangeOidcCode>>;
  try {
    exchanged = await exchangeOidcCode(
      deps,
      {
        id: connection.id,
        config: connection.config,
        clientSecret: connection.secretsEnc
          ? await deps.secrets.open(
              deps.db,
              { vendorId: connection.vendorId },
              connection.secretsEnc,
              ssoSecretAad(connection),
            )
          : "",
      },
      {
        state,
        nonce: row.oidcNonce,
        codeVerifier: row.oidcCodeVerifier,
        isReauth: row.purpose === "reauth",
        search: input.search,
      },
    );
  } catch (error) {
    return { location: await recordFailedTest(deps, row, error), clearsBinding: true, session: null };
  }
  return finishProviderResponse(deps, {
    row,
    connection,
    identity: exchanged,
    claims: exchanged.claims,
    isFresh:
      exchanged.authTime !== null && exchanged.authTime * 1000 >= row.createdAt.getTime() - AUTH_TIME_TOLERANCE_MS,
    browserSession: input.browserSession,
  });
}

async function receiveSamlResponse(
  deps: Deps,
  input: { connectionId: string; samlResponse: string; relayState: string; binding: string | null },
): Promise<string> {
  const row = await consumeRequest(
    deps,
    { id: input.relayState, connectionId: input.connectionId, purposes: ["login", "test", "reauth"], stage: "saml" },
    input.binding,
  );
  const connection = await loadConnection(deps, row.ssoConnectionId);
  if (connection.protocol !== "saml" || !row.samlRequestId) {
    throw new AppError("sso_invalid_request", INVALID_FLOW);
  }
  let identity: Awaited<ReturnType<typeof validateSamlResponse>>;
  try {
    identity = await validateSamlResponse(deps, connection, {
      samlResponse: input.samlResponse,
      requestId: row.samlRequestId,
      requestedAt: row.createdAt,
      isReauth: row.purpose === "reauth",
    });
  } catch (error) {
    return recordFailedTest(deps, row, error);
  }
  const resultId = await insertResultRow(deps.db, deps, {
    vendorId: connection.vendorId,
    ssoConnectionId: connection.id,
    purpose: row.purpose,
    sessionId: row.sessionId,
    samlRequestId: row.samlRequestId,
    browserBindingHash: row.browserBindingHash,
    ...resultColumns(identity),
    resultClaims: identity.claims,
    returnPath: row.returnPath,
  });
  return `/v1/auth/sso/saml/complete/${resultId}`;
}

export async function receiveSamlPost(
  deps: Deps,
  input: { connectionId: string; samlResponse: string; relayState: string; binding: string | null; ip: string },
): Promise<string> {
  await throttleFlow(deps, input.ip);
  return receiveSamlResponse(deps, input).catch((error: unknown) => {
    if (!(error instanceof AppError)) {
      throw error;
    }
    deps.log("auth.login.failed", { method: "sso", reason: error.code, detail: error.message });
    return `${SSO_ERROR_PATH}?error=${encodeURIComponent(error.code)}`;
  });
}

export async function completeSamlResponse(
  deps: Deps,
  input: { requestId: string; binding: string | null; browserSession: Session | null },
): Promise<SsoOutcome> {
  const row = await consumeRequest(
    deps,
    { id: input.requestId, purposes: ["login", "test", "reauth"], stage: "acs" },
    input.binding,
  );
  return finishProviderResponse(deps, {
    row,
    connection: await loadConnection(deps, row.ssoConnectionId),
    identity: identityOf(row),
    claims: ClaimsSchema.parse(row.resultClaims ?? {}),
    isFresh: true,
    browserSession: input.browserSession,
  });
}

async function linkIdentity(
  tx: Tx,
  deps: Pick<Deps, "now">,
  connection: SsoConnection,
  input: { userId: string; subject: string; email: string; createdByConnection: boolean },
) {
  const actor: Actor = { type: "user", id: input.userId };
  const replaced = await tx
    .delete(ssoIdentities)
    .where(
      and(
        eq(ssoIdentities.vendorId, connection.vendorId),
        eq(ssoIdentities.ssoConnectionId, connection.id),
        eq(ssoIdentities.userId, input.userId),
      ),
    )
    .returning({ subject: ssoIdentities.subject });
  await tx.insert(ssoIdentities).values({
    vendorId: connection.vendorId,
    ssoConnectionId: connection.id,
    subject: input.subject,
    userId: input.userId,
    createdByConnection: input.createdByConnection,
    lastLoginAt: deps.now(),
    createdAt: deps.now(),
  });
  const [previous] = replaced;
  await recordEvent(tx, actor, {
    action: previous ? "sso.identity_relinked" : "sso.identity_linked",
    vendorId: connection.vendorId,
    at: deps.now(),
    data: previous
      ? { connectionId: connection.id, userId: input.userId, fromSubject: previous.subject, toSubject: input.subject }
      : { connectionId: connection.id, userId: input.userId, subject: input.subject },
  });
}

async function ensureMembership(
  tx: Tx,
  deps: Deps,
  connection: SsoConnection,
  user: { id: string; email: string },
): Promise<void> {
  const [membership] = await tx
    .select({ id: memberships.id })
    .from(memberships)
    .where(and(eq(memberships.vendorId, connection.vendorId), eq(memberships.userId, user.id)))
    .for("update");
  if (membership) {
    return;
  }
  const [deactivated] = await tx
    .select({ id: scimUsers.id })
    .from(scimUsers)
    .where(and(eq(scimUsers.vendorId, connection.vendorId), eq(scimUsers.userId, user.id)));
  if (deactivated) {
    throw new AppError(
      "sso_membership_deactivated",
      defineMessage("your directory deactivated your membership in this vendor"),
    );
  }
  const now = deps.now();
  const invitation = await consumePendingInvitationFor(tx, connection.vendorId, user.email, now);
  if (!connection.jitProvisioning && !invitation) {
    throw new AppError(
      "sso_invitation_required",
      defineMessage("ask an administrator of the vendor for an invitation"),
    );
  }
  await assertNotResellerMember(tx, connection.vendorId, user.id);
  await assertWithinPlan(tx, { vendorId: connection.vendorId, limit: "users", exceptUserId: user.id }, now);
  const role = invitation?.role ?? "viewer";
  await insertMembership(tx, {
    id: newId("mem_", now),
    vendorId: connection.vendorId,
    userId: user.id,
    role,
    createdAt: now,
  });
  await recordEvent(
    tx,
    { type: "user", id: user.id },
    {
      action: invitation ? "user.joined" : "sso.member_added",
      vendorId: connection.vendorId,
      at: now,
      data: { userId: user.id, role, connectionId: connection.id },
    },
  );
}

async function lockAdmission(tx: Tx, connectionId: string) {
  const [locked] = await tx.select().from(ssoConnections).where(eq(ssoConnections.id, connectionId)).for("share");
  if (locked?.status !== "active") {
    throw new AppError("sso_unavailable", defineMessage("this SSO connection is not active"));
  }
  const verified = await tx
    .select({ hostname: domains.hostname })
    .from(ssoConnectionDomains)
    .innerJoin(domains, eq(domains.id, ssoConnectionDomains.domainId))
    .where(and(eq(ssoConnectionDomains.ssoConnectionId, connectionId), isNotNull(domains.verifiedAt)));
  return {
    connection: parseConnection(locked),
    isInDomains: (email: string) => verified.some((domain) => emailBelongsToDomain(email, domain.hostname)),
  };
}

function assertActiveUser(user: { deactivatedAt: Date | null } | undefined) {
  if (user?.deactivatedAt) {
    throw new AppError("forbidden", defineMessage("this account is deactivated"));
  }
}

async function isConfinedToVendor(tx: Tx, userId: string, vendorId: string) {
  const [elsewhere] = await tx
    .select({ vendorId: memberships.vendorId })
    .from(memberships)
    .where(and(eq(memberships.userId, userId), ne(memberships.vendorId, vendorId)))
    .limit(1);
  const [reseller] = await tx
    .select({ userId: resellerMembers.userId })
    .from(resellerMembers)
    .where(eq(resellerMembers.userId, userId))
    .limit(1);
  return !elsewhere && !reseller;
}

async function blockedNewSsoUser(
  tx: Tx,
  connection: SsoConnection,
  userId: string | null,
  gate: { isLicensed: boolean; limit: number | null },
): Promise<Admission | null> {
  if (!gate.isLicensed) {
    const [linked] = userId
      ? await tx
          .select({ userId: ssoIdentities.userId })
          .from(ssoIdentities)
          .where(and(eq(ssoIdentities.vendorId, connection.vendorId), eq(ssoIdentities.userId, userId)))
          .limit(1)
      : [];
    return linked ? null : { kind: "locked" };
  }
  if (gate.limit === null) {
    return null;
  }
  const used = await ssoSeatsUsedBeyond(tx, connection.vendorId, userId, gate.limit);
  return used === null ? null : { kind: "limit", used };
}

async function recordLogin(
  tx: Tx,
  deps: Pick<Deps, "now">,
  connection: SsoConnection,
  userId: string,
  idpMfa: boolean,
) {
  await recordEvent(
    tx,
    { type: "user", id: userId },
    {
      action: "sso.login",
      vendorId: connection.vendorId,
      at: deps.now(),
      data: { userId, connectionId: connection.id, idpMfa },
    },
  );
}

async function admitSsoUser(
  deps: Deps,
  connection: SsoConnection,
  identity: ProviderIdentity,
  flow: { returnPath: string; browserBindingHash: string; replaceSessionId: string | null },
): Promise<SsoOutcome> {
  const scoped = await withVendor(deps, connection.vendorId);
  const gate = {
    isLicensed: (await capabilityStatus(deps, "auth.sso", connection.vendorId)) === "enabled",
    limit: await capabilityLimit(deps, "sso.users", connection.vendorId),
  };
  const canVouchEmail = identity.emailVerified === true || connection.config.allowMissingEmailVerified;
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the admission steps of spec 07, 5.10.1, run in their order in one transaction
  const admitted = await scoped.db.transaction(async (tx): Promise<Admission> => {
    const { connection: locked, isInDomains } = await lockAdmission(tx, connection.id);
    if (!isInDomains(identity.email)) {
      throw new AppError(
        "sso_email_not_in_domains",
        defineMessage("the email is not in a verified domain of this SSO connection"),
      );
    }
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`sso-admission:${identity.email}`}, 0))`);
    const [known] = await tx
      .select({ userId: ssoIdentities.userId })
      .from(ssoIdentities)
      .where(
        and(
          eq(ssoIdentities.vendorId, locked.vendorId),
          eq(ssoIdentities.ssoConnectionId, locked.id),
          eq(ssoIdentities.subject, identity.subject),
        ),
      );
    const [user] = await tx
      .select()
      .from(users)
      .where(known ? eq(users.id, known.userId) : eq(users.email, identity.email))
      .for("update");
    assertActiveUser(user);
    if (known && user) {
      if (!isInDomains(user.email)) {
        throw new AppError(
          "sso_email_not_in_domains",
          defineMessage("the email of this account is not in a verified domain of the connection"),
        );
      }
      await tx
        .update(ssoIdentities)
        .set({ lastLoginAt: deps.now() })
        .where(
          and(
            eq(ssoIdentities.vendorId, locked.vendorId),
            eq(ssoIdentities.ssoConnectionId, locked.id),
            eq(ssoIdentities.subject, identity.subject),
          ),
        );
      await recordLogin(tx, deps, locked, user.id, identity.idpMfa);
      return { kind: "admitted", userId: user.id };
    }
    if (!canVouchEmail && locked.protocol === "oidc") {
      throw new AppError("sso_email_not_verified", defineMessage("the identity provider did not confirm the email"));
    }
    const blocked = await blockedNewSsoUser(tx, locked, user?.emailVerified ? user.id : null, gate);
    if (blocked) {
      return blocked;
    }
    if (user?.emailVerified) {
      const [account] = await tx
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.userId, user.id))
        .limit(1);
      const [passkey] = await tx
        .select({ id: passkeys.id })
        .from(passkeys)
        .where(eq(passkeys.userId, user.id))
        .limit(1);
      const isOwnAccount = canVouchEmail || user.provisionedByConnectionId === locked.id;
      const isDirect = isOwnAccount && !account && !passkey && (await isConfinedToVendor(tx, user.id, locked.vendorId));
      if (!isDirect) {
        const requestId = await insertResultRow(tx, deps, {
          vendorId: locked.vendorId,
          ssoConnectionId: locked.id,
          purpose: "link",
          linkUserId: user.id,
          linkSubject: identity.subject,
          browserBindingHash: flow.browserBindingHash,
          ...resultColumns(identity),
          returnPath: flow.returnPath,
        });
        return { kind: "link", requestId };
      }
      await ensureMembership(tx, deps, locked, user);
      await linkIdentity(tx, deps, locked, {
        userId: user.id,
        subject: identity.subject,
        email: user.email,
        createdByConnection: user.provisionedByConnectionId === locked.id,
      });
      await recordLogin(tx, deps, locked, user.id, identity.idpMfa);
      return { kind: "admitted", userId: user.id };
    }
    const now = deps.now();
    if (user) {
      await takeOverUnverifiedUser(tx, user.id, { name: identity.name, connectionId: locked.id, at: now });
    }
    const userId =
      user?.id ??
      (await insertSsoUser(tx, { email: identity.email, name: identity.name, connectionId: locked.id, at: now }));
    await ensureMembership(tx, deps, locked, { id: userId, email: identity.email });
    await recordEvent(
      tx,
      { type: "user", id: userId },
      {
        action: "sso.user_provisioned",
        vendorId: locked.vendorId,
        at: now,
        data: { userId, connectionId: locked.id, tookOverUnverified: Boolean(user) },
      },
    );
    await linkIdentity(tx, deps, locked, {
      userId,
      subject: identity.subject,
      email: identity.email,
      createdByConnection: true,
    });
    await recordLogin(tx, deps, locked, userId, identity.idpMfa);
    return { kind: "admitted", userId };
  });
  if (admitted.kind === "locked") {
    await assertCapabilityEnabled(deps, "auth.sso", connection.vendorId);
    throw ssoUnavailable();
  }
  if (admitted.kind === "limit") {
    await assertWithinLimit(deps, {
      vendorId: connection.vendorId,
      limitKey: "sso.users",
      used: admitted.used,
      actor: { type: "system" },
    });
    throw new Error("the sso.users limit was reached without its error");
  }
  if (admitted.kind === "link") {
    return {
      location: withQuery("/dashboard/sso/link", "request", admitted.requestId),
      clearsBinding: false,
      session: null,
    };
  }
  return {
    location: flow.returnPath,
    clearsBinding: true,
    session: {
      userId: admitted.userId,
      vendorId: connection.vendorId,
      connectionId: connection.id,
      idpMfa: identity.idpMfa,
      replaceSessionId: flow.replaceSessionId,
    },
  };
}

export async function completePendingLogin(
  deps: Deps,
  input: { requestId: string; binding: string | null; browserSession: Session | null; ip: string },
): Promise<SsoOutcome> {
  await throttleFlow(deps, input.ip);
  const row = await consumeRequest(deps, { id: input.requestId, purposes: ["login"], stage: "result" }, input.binding);
  const connection = await loadConnection(deps, row.ssoConnectionId);
  if (connection.status !== "active") {
    throw ssoUnavailable();
  }
  return admitSsoUser(deps, connection, identityOf(row), {
    returnPath: row.returnPath,
    browserBindingHash: row.browserBindingHash,
    replaceSessionId: input.browserSession?.id ?? null,
  });
}

export async function confirmSsoLink(
  deps: Deps,
  input: { requestId: string; binding: string | null; session: Session; ip: string },
): Promise<SsoOutcome> {
  await throttleFlow(deps, input.ip);
  if (input.session.authMethod === "sso") {
    throw new AppError("forbidden", defineMessage("confirm the link with your own sign-in method, not with SSO"));
  }
  const [pending] = await deps.db
    .select({ linkUserId: ssoAuthRequests.linkUserId, createdAt: ssoAuthRequests.createdAt })
    .from(ssoAuthRequests)
    .where(and(eq(ssoAuthRequests.id, input.requestId), eq(ssoAuthRequests.purpose, "link")));
  if (pending?.linkUserId !== input.session.userId) {
    throw new AppError("forbidden", defineMessage("sign in with the account this SSO login belongs to"));
  }
  if (input.session.authenticatedAt <= pending.createdAt) {
    throw new AppError("reauth_required", defineMessage("sign in again with your own method to confirm the link"));
  }
  const row = await consumeRequest(deps, { id: input.requestId, purposes: ["link"], stage: "result" }, input.binding);
  const identity = identityOf(row);
  const connection = await loadConnection(deps, row.ssoConnectionId);
  const scoped = await withVendor(deps, connection.vendorId);
  const gate = {
    isLicensed: (await capabilityStatus(deps, "auth.sso", connection.vendorId)) === "enabled",
    limit: await capabilityLimit(deps, "sso.users", connection.vendorId),
  };
  const outcome = await scoped.db.transaction(async (tx): Promise<Admission> => {
    const { connection: locked, isInDomains } = await lockAdmission(tx, connection.id);
    const [user] = await tx.select().from(users).where(eq(users.id, input.session.userId)).for("update");
    assertActiveUser(user);
    if (!user || !isInDomains(user.email) || !isInDomains(identity.email)) {
      throw new AppError(
        "sso_email_not_in_domains",
        defineMessage("the email is not in a verified domain of this SSO connection"),
      );
    }
    const [taken] = await tx
      .select({ userId: ssoIdentities.userId })
      .from(ssoIdentities)
      .where(
        and(
          eq(ssoIdentities.vendorId, locked.vendorId),
          eq(ssoIdentities.ssoConnectionId, locked.id),
          eq(ssoIdentities.subject, identity.subject),
        ),
      );
    if (taken && taken.userId !== user.id) {
      throw new AppError("sso_identity_taken", defineMessage("this SSO account is already linked to another person"));
    }
    const blocked = await blockedNewSsoUser(tx, locked, user.id, gate);
    if (blocked) {
      return blocked;
    }
    await ensureMembership(tx, deps, locked, user);
    await linkIdentity(tx, deps, locked, {
      userId: user.id,
      subject: identity.subject,
      email: user.email,
      createdByConnection: user.provisionedByConnectionId === locked.id,
    });
    await recordLogin(tx, deps, locked, user.id, identity.idpMfa);
    return { kind: "admitted", userId: user.id };
  });
  if (outcome.kind === "locked") {
    await assertCapabilityEnabled(deps, "auth.sso", connection.vendorId);
    throw ssoUnavailable();
  }
  if (outcome.kind === "limit") {
    await assertWithinLimit(deps, {
      vendorId: connection.vendorId,
      limitKey: "sso.users",
      used: outcome.used,
      actor: { type: "user", id: input.session.userId },
    });
    throw new Error("the sso.users limit was reached without its error");
  }
  return {
    location: row.returnPath,
    clearsBinding: true,
    session: {
      userId: input.session.userId,
      vendorId: connection.vendorId,
      connectionId: connection.id,
      idpMfa: identity.idpMfa,
      replaceSessionId: input.session.id,
    },
  };
}

export async function purgeSsoRequests(deps: Pick<Deps, "db" | "now">) {
  const deleted = await deps.db
    .delete(ssoAuthRequests)
    .where(lt(ssoAuthRequests.expiresAt, deps.now()))
    .returning({ id: ssoAuthRequests.id });
  return { requests: deleted.length };
}
