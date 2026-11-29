import { domains } from "@marquekey/db/domains";
import { scimTokens } from "@marquekey/db/enterprise/scim";
import { ssoConnectionDomains, ssoConnections } from "@marquekey/db/enterprise/sso";
import { memberships } from "@marquekey/db/members";
import { users } from "@marquekey/db/users";
import { isNotDeletedVendor, vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { generateSecret, hashSecret } from "@marquekey/platform/secrets";
import { addDays } from "@marquekey/platform/time";
import { and, desc, eq, gt, isNotNull, isNull, lt, or, type SQL } from "drizzle-orm";
import { recordEvent } from "../../audit/audit.service.ts";
import { assertCapabilityEnabled } from "../../capabilities/capabilities.service.ts";
import { assertVendorStanding } from "../../cloud-vendors/cloud-vendors.service.ts";
import type { BaseDeps, Deps, Principal, ScimPrincipal, Tx } from "../../infra/context.ts";
import { withVendor } from "../../infra/db.ts";
import { AppError } from "../../infra/errors.ts";
import { PLAIN_DETAIL } from "../../infra/i18n.ts";
import { enforceRateLimit } from "../../infra/rate-limit.ts";
import { instanceSetting } from "../../infra/settings.ts";
import { assertOwnerProof } from "../../sessions/sessions.service.ts";
import { emailBelongsToDomain } from "../sso/sso.service.ts";
import { SCIM_MAX_PAGE } from "./scim.schemas.ts";

const TOKEN_PREFIX = "mk_scim_";
const SHOWN_PREFIX_LENGTH = TOKEN_PREFIX.length + 4;
const FILTER_PATTERN = /^\s*([A-Za-z.]+)\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i;

export const SCIM_TOKEN_STATUSES = ["active", "expired", "revoked", "creator_not_owner"] as const;

export function attributeHandler<T>(handlers: Record<string, T>, attribute: string): T | undefined {
  return Object.hasOwn(handlers, attribute) ? handlers[attribute] : undefined;
}

export function scimBaseUrl(publicUrl: string): string {
  return `${publicUrl}/scim/v2`;
}

export function scimInvalidValue(detail: string) {
  return new AppError("invalid_request", PLAIN_DETAIL, { detail }, { scimType: "invalidValue" });
}

export function scimConflict(detail: string, scimType: "uniqueness" | "mutability") {
  return new AppError("scim_conflict", PLAIN_DETAIL, { detail }, { scimType });
}

export function scimStringValue(value: unknown, attribute: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw scimInvalidValue(`${attribute} needs a text value`);
  }
  return value.trim();
}

export function parseScimFilter(filter: string) {
  const parsed = filter.match(FILTER_PATTERN);
  return { attribute: parsed?.[1]?.toLowerCase(), value: (parsed?.[2] ?? "").replace(/\\(.)/g, "$1") };
}

export function scimPage(query: { startIndex?: number | undefined; count?: number | undefined }) {
  return {
    startIndex: Math.max(query.startIndex ?? 1, 1),
    pageSize: Math.min(Math.max(query.count ?? SCIM_MAX_PAGE, 0), SCIM_MAX_PAGE),
  };
}

function invalidToken() {
  return new AppError("unauthenticated", defineMessage("send a valid SCIM bearer token"));
}

async function findValidToken(db: BaseDeps["db"], now: Date, match: SQL) {
  const [row] = await db
    .select({
      id: scimTokens.id,
      vendorId: scimTokens.vendorId,
      ssoConnectionId: scimTokens.ssoConnectionId,
      createdBy: scimTokens.createdBy,
      lastUsedAt: scimTokens.lastUsedAt,
    })
    .from(scimTokens)
    .where(and(match, isNull(scimTokens.revokedAt), or(isNull(scimTokens.expiresAt), gt(scimTokens.expiresAt, now))));
  return row ?? null;
}

async function creatorIsOwner(db: BaseDeps["db"], token: { vendorId: string; createdBy: string }) {
  const [creator] = await db
    .select({ id: memberships.userId })
    .from(memberships)
    .innerJoin(users, and(eq(users.id, memberships.userId), isNull(users.deactivatedAt)))
    .innerJoin(vendors, and(eq(vendors.id, memberships.vendorId), isNotDeletedVendor))
    .where(
      and(
        eq(memberships.vendorId, token.vendorId),
        eq(memberships.userId, token.createdBy),
        eq(memberships.role, "owner"),
      ),
    );
  return creator !== undefined;
}

async function revokeStaleToken(
  deps: Deps,
  token: { id: string; ssoConnectionId: string; vendorId: string },
  at: Date,
) {
  await deps.db.transaction(async (tx) => {
    const revoked = await tx
      .update(scimTokens)
      .set({ revokedAt: at })
      .where(and(eq(scimTokens.id, token.id), isNull(scimTokens.revokedAt)))
      .returning({ prefix: scimTokens.tokenPrefix });
    if (revoked.length > 0) {
      await recordEvent(
        tx,
        { type: "system" },
        {
          action: "scim.token_revoked",
          vendorId: token.vendorId,
          at,
          data: { tokenId: token.id, ssoConnectionId: token.ssoConnectionId, reason: "creator_not_owner" },
        },
      );
    }
  });
}

export async function authenticateScimToken(
  deps: Deps,
  authorization: string | undefined,
  request: { method: string },
): Promise<{ principal: ScimPrincipal; deps: Deps }> {
  const token = authorization?.match(/^bearer\s+(\S+)$/i)?.[1];
  if (!token?.startsWith(TOKEN_PREFIX)) {
    throw invalidToken();
  }
  const now = deps.now();
  const row = await findValidToken(deps.db, now, eq(scimTokens.tokenHash, hashSecret(token)));
  if (!row) {
    throw invalidToken();
  }
  const bound = await withVendor(deps, row.vendorId);
  if (!(await creatorIsOwner(bound.db, row))) {
    await revokeStaleToken(bound, row, now);
    throw invalidToken();
  }
  const perMinute = await instanceSetting(bound.db, "scim.requestsPerMinute");
  await enforceRateLimit(bound.db, `scim:token:${row.id}`, { max: perMinute, seconds: 60 }, now);
  const resolution = (await instanceSetting(bound.db, "scim.lastUsedMinutes")) * 60_000;
  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() >= resolution) {
    await bound.db
      .update(scimTokens)
      .set({ lastUsedAt: now })
      .where(
        and(
          eq(scimTokens.id, row.id),
          or(isNull(scimTokens.lastUsedAt), lt(scimTokens.lastUsedAt, new Date(now.getTime() - resolution))),
        ),
      );
  }
  if (request.method !== "GET") {
    await assertVendorStanding(bound.db, {
      vendorId: row.vendorId,
      method: request.method,
      isWrite: true,
      actsInLive: true,
      permission: "scim:manage",
      isApiKey: false,
      isOwner: true,
    });
  }
  return { principal: { id: row.id, vendorId: row.vendorId, ssoConnectionId: row.ssoConnectionId }, deps: bound };
}

export async function lockScimScope(tx: Tx, deps: Pick<Deps, "now">, principal: ScimPrincipal) {
  await tx
    .select({ id: ssoConnections.id })
    .from(ssoConnections)
    .where(and(eq(ssoConnections.vendorId, principal.vendorId), eq(ssoConnections.id, principal.ssoConnectionId)))
    .for("update");
  const token = await findValidToken(tx, deps.now(), eq(scimTokens.id, principal.id));
  if (!token || !(await creatorIsOwner(tx, token))) {
    throw invalidToken();
  }
  const verified = await tx
    .select({ hostname: domains.hostname })
    .from(ssoConnectionDomains)
    .innerJoin(domains, eq(domains.id, ssoConnectionDomains.domainId))
    .where(and(eq(ssoConnectionDomains.ssoConnectionId, principal.ssoConnectionId), isNotNull(domains.verifiedAt)));
  return {
    isInDomains: (email: string) => verified.some((domain) => emailBelongsToDomain(email, domain.hostname)),
  };
}

export type ScimScope = Awaited<ReturnType<typeof lockScimScope>>;

export function assertScimLicensed(deps: Pick<Deps, "db" | "now" | "config">, vendorId: string) {
  return assertCapabilityEnabled(deps as Deps, "auth.sso", vendorId);
}

function tokenView(
  row: {
    id: string;
    tokenPrefix: string;
    ssoConnectionId: string;
    connectionName: string;
    createdBy: string;
    creatorEmail: string;
    creatorRole: string | null;
    creatorDeactivatedAt: Date | null;
    createdAt: Date;
    lastUsedAt: Date | null;
    expiresAt: Date | null;
    revokedAt: Date | null;
  },
  now: Date,
) {
  const isExpired = row.expiresAt !== null && row.expiresAt.getTime() <= now.getTime();
  let status: (typeof SCIM_TOKEN_STATUSES)[number] = "active";
  if (row.creatorRole !== "owner" || row.creatorDeactivatedAt) {
    status = "creator_not_owner";
  }
  if (isExpired) {
    status = "expired";
  }
  if (row.revokedAt) {
    status = "revoked";
  }
  return {
    id: row.id,
    prefix: row.tokenPrefix,
    connection: { id: row.ssoConnectionId, name: row.connectionName },
    createdBy: { id: row.createdBy, email: row.creatorEmail },
    status,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

async function tokenRows(deps: BaseDeps, vendorId: string, id?: string) {
  return deps.db
    .select({
      id: scimTokens.id,
      tokenPrefix: scimTokens.tokenPrefix,
      ssoConnectionId: scimTokens.ssoConnectionId,
      connectionName: ssoConnections.name,
      createdBy: scimTokens.createdBy,
      creatorEmail: users.email,
      creatorRole: memberships.role,
      creatorDeactivatedAt: users.deactivatedAt,
      createdAt: scimTokens.createdAt,
      lastUsedAt: scimTokens.lastUsedAt,
      expiresAt: scimTokens.expiresAt,
      revokedAt: scimTokens.revokedAt,
    })
    .from(scimTokens)
    .innerJoin(
      ssoConnections,
      and(eq(ssoConnections.vendorId, scimTokens.vendorId), eq(ssoConnections.id, scimTokens.ssoConnectionId)),
    )
    .innerJoin(users, eq(users.id, scimTokens.createdBy))
    .leftJoin(
      memberships,
      and(eq(memberships.vendorId, scimTokens.vendorId), eq(memberships.userId, scimTokens.createdBy)),
    )
    .where(and(eq(scimTokens.vendorId, vendorId), id === undefined ? undefined : eq(scimTokens.id, id)))
    .orderBy(desc(scimTokens.createdAt), desc(scimTokens.id));
}

export async function listScimTokens(deps: BaseDeps, principal: Principal) {
  const rows = await tokenRows(deps, principal.vendorId);
  return {
    baseUrl: scimBaseUrl(deps.config.MARQUEKEY_PUBLIC_URL),
    items: rows.map((row) => tokenView(row, deps.now())),
  };
}

export async function createScimToken(
  deps: Deps,
  principal: Principal,
  input: { ssoConnectionId: string; expiresInDays: number | null },
) {
  await assertOwnerProof(deps, principal);
  const now = deps.now();
  const maxDays = await instanceSetting(deps.db, "scim.tokenMaxDays");
  if (input.expiresInDays !== null && input.expiresInDays > maxDays) {
    throw new AppError(
      "invalid_request",
      defineMessage("expiresInDays: a SCIM token lasts at most {maxDays} days"),
      {
        maxDays,
      },
      { setting: "expiresInDays" },
    );
  }
  const token = generateSecret(TOKEN_PREFIX);
  const id = newId("scim_", now);
  await deps.db.transaction(async (tx) => {
    await assertScimLicensed({ ...deps, db: tx }, principal.vendorId);
    const [connection] = await tx
      .select({ id: ssoConnections.id })
      .from(ssoConnections)
      .where(and(eq(ssoConnections.vendorId, principal.vendorId), eq(ssoConnections.id, input.ssoConnectionId)))
      .for("share");
    if (!connection) {
      throw new AppError("not_found", defineMessage("SSO connection not found"));
    }
    await tx.insert(scimTokens).values({
      id,
      vendorId: principal.vendorId,
      ssoConnectionId: connection.id,
      tokenHash: hashSecret(token),
      tokenPrefix: token.slice(0, SHOWN_PREFIX_LENGTH),
      createdBy: principal.userId,
      expiresAt: input.expiresInDays === null ? null : addDays(now, input.expiresInDays),
      createdAt: now,
    });
    await recordEvent(
      tx,
      { type: "user", id: principal.userId },
      {
        action: "scim.token_created",
        vendorId: principal.vendorId,
        at: now,
        data: { tokenId: id, ssoConnectionId: connection.id, prefix: token.slice(0, SHOWN_PREFIX_LENGTH) },
      },
    );
  });
  const [created] = await tokenRows(deps, principal.vendorId, id);
  if (!created) {
    throw new Error(`the SCIM token ${id} was not found after creating it`);
  }
  return { token, baseUrl: scimBaseUrl(deps.config.MARQUEKEY_PUBLIC_URL), scimToken: tokenView(created, now) };
}

export async function revokeScimToken(deps: Deps, principal: Principal, id: string) {
  await assertOwnerProof(deps, principal);
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    const [token] = await tx
      .select({
        revokedAt: scimTokens.revokedAt,
        ssoConnectionId: scimTokens.ssoConnectionId,
        tokenPrefix: scimTokens.tokenPrefix,
      })
      .from(scimTokens)
      .where(and(eq(scimTokens.vendorId, principal.vendorId), eq(scimTokens.id, id)))
      .for("update");
    if (!token) {
      throw new AppError("not_found", defineMessage("SCIM token not found"));
    }
    if (token.revokedAt) {
      return;
    }
    await tx.update(scimTokens).set({ revokedAt: now }).where(eq(scimTokens.id, id));
    await recordEvent(
      tx,
      { type: "user", id: principal.userId },
      {
        action: "scim.token_revoked",
        vendorId: principal.vendorId,
        at: now,
        data: { tokenId: id, ssoConnectionId: token.ssoConnectionId, prefix: token.tokenPrefix },
      },
    );
  });
  return { status: true as const };
}
