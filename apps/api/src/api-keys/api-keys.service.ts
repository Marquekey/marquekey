import { modeSchema } from "@marquekey/contracts/primitives";
import { apiKeys } from "@marquekey/db/api-keys";
import { resellerMembers } from "@marquekey/db/enterprise/resellers";
import { memberships } from "@marquekey/db/members";
import { products } from "@marquekey/db/products";
import { users } from "@marquekey/db/users";
import { type VendorStatus, vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { roleAllows } from "@marquekey/platform/roles";
import { generateSecret, hashSecret, parseKeyMode } from "@marquekey/platform/secrets";
import { ACTIVITY_RESOLUTION_SECONDS, addDays, secondsSince } from "@marquekey/platform/time";
import { and, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { planQuotaSql } from "../cloud-plans/cloud-plans.service.ts";
import type { BaseDeps, Principal, Tx } from "../infra/context.ts";
import { AppError, notFound } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { enforceRateLimit } from "../infra/rate-limit.ts";
import { RESELLER_ROLE_EQUIVALENTS } from "../infra/reseller-roles.ts";
import { resellerMatches } from "../infra/scope.ts";
import { instanceSetting, instanceSettingOf, instanceSettingSql } from "../infra/settings.ts";
import { resellerProductOf } from "../resellers/resellers.service.ts";
import { assertReauthenticated } from "../sessions/sessions.service.ts";
import { SCOPE_PERMISSIONS, type Scope } from "./api-keys.catalog.ts";

const API_KEYS_ORDER: Keyset = { sort: apiKeys.createdAt, id: apiKeys.id, direction: "desc" };

const API_KEY_PREFIX = "mk_sk_";
const VISIBLE_PREFIX_LENGTH = 4;
const KEY_VENDOR_STATUSES: readonly VendorStatus[] = [
  "active",
  "read_only",
  "restricted",
  "suspended",
  "deleting",
  "moving",
];

type ApiKeyRow = typeof apiKeys.$inferSelect;

export function isApiKeyToken(token: string): boolean {
  return token.startsWith(API_KEY_PREFIX);
}

function apiKeyView(row: ApiKeyRow, now: Date) {
  let status: "active" | "expired" | "revoked" = "active";
  if (row.revokedAt) {
    status = "revoked";
  } else if (row.expiresAt && row.expiresAt <= now) {
    status = "expired";
  }
  return {
    id: row.id,
    name: row.name,
    mode: modeSchema.parse(row.mode),
    keyPrefix: row.keyPrefix,
    scopes: row.scopes,
    productIds: row.productIds,
    status,
    createdBy: row.createdBy ?? row.resellerCreatorId,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt?.toISOString() ?? null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

async function failureOf(deps: BaseDeps, keyHash: string): Promise<AppError> {
  const [key] = await deps.db
    .select({ revokedAt: apiKeys.revokedAt, expiresAt: apiKeys.expiresAt })
    .from(apiKeys)
    .where(eq(apiKeys.keyHash, keyHash));
  if (key?.revokedAt) {
    return new AppError("credential_revoked", defineMessage("this API key was revoked; create a new one"));
  }
  if (key?.expiresAt && key.expiresAt <= deps.now()) {
    return new AppError("credential_expired", defineMessage("this API key expired; create a new one"));
  }
  return new AppError("credential_invalid", defineMessage("send a valid API key as Authorization: Bearer mk_sk_..."));
}

export async function authenticateApiKey(deps: BaseDeps, token: string): Promise<Principal> {
  const mode = parseKeyMode(token);
  if (!isApiKeyToken(token) || mode === null || mode === "dev") {
    throw new AppError("credential_invalid", defineMessage("send a valid API key as Authorization: Bearer mk_sk_..."));
  }
  const now = deps.now();
  const keyHash = hashSecret(token);
  const [found] = await deps.db
    .select({
      key: apiKeys,
      role: memberships.role,
      resellerRole: resellerMembers.role,
      perMinute: instanceSettingSql("rateLimit.apiKeyPerMinute"),
      vendorPerMinute: planQuotaSql(apiKeys.vendorId, "quotas.apiRequestsPerMinute", now),
    })
    .from(apiKeys)
    .innerJoin(vendors, and(eq(vendors.id, apiKeys.vendorId), inArray(vendors.status, [...KEY_VENDOR_STATUSES])))
    .leftJoin(memberships, and(eq(memberships.vendorId, apiKeys.vendorId), eq(memberships.userId, apiKeys.createdBy)))
    .leftJoin(
      resellerMembers,
      and(
        eq(resellerMembers.vendorId, apiKeys.vendorId),
        eq(resellerMembers.resellerId, apiKeys.resellerId),
        eq(resellerMembers.userId, apiKeys.resellerCreatorId),
      ),
    )
    .innerJoin(
      users,
      and(eq(users.id, sql`coalesce(${apiKeys.createdBy}, ${apiKeys.resellerCreatorId})`), isNull(users.deactivatedAt)),
    )
    .where(
      and(
        eq(apiKeys.keyHash, keyHash),
        isNull(apiKeys.revokedAt),
        or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, now)),
      ),
    );
  const role = found?.role ?? (found?.resellerRole ? RESELLER_ROLE_EQUIVALENTS[found.resellerRole] : null);
  const userId = found?.key.createdBy ?? found?.key.resellerCreatorId;
  if (!found || !userId || role === null || (found.key.mode === "live") !== (mode === "live")) {
    throw await failureOf(deps, keyHash);
  }
  const { key } = found;
  const perMinute = instanceSettingOf("rateLimit.apiKeyPerMinute", found.perMinute);
  await enforceRateLimit(deps.db, `api-key:${key.id}`, { max: perMinute, seconds: 60 }, now);
  if (found.vendorPerMinute !== null) {
    await enforceRateLimit(deps.db, `api-vendor:${key.vendorId}`, { max: found.vendorPerMinute, seconds: 60 }, now);
  }
  if (!key.lastUsedAt || secondsSince(key.lastUsedAt, now) >= ACTIVITY_RESOLUTION_SECONDS) {
    await deps.db.update(apiKeys).set({ lastUsedAt: now }).where(eq(apiKeys.id, key.id));
  }
  return {
    vendorId: key.vendorId,
    mode: modeSchema.parse(key.mode),
    resellerId: key.resellerId,
    credentialKind: "api_key",
    userId,
    role,
    breakGlass: null,
    apiKey: { id: key.id, scopes: new Set(key.scopes), productIds: key.productIds },
    session: null,
    productIds: key.productIds,
    grants: null,
  };
}

export async function listApiKeys(deps: BaseDeps, principal: Principal, request: PageRequest) {
  const window = await pageWindow(deps.db, request, "key_");
  const rows = await deps.db
    .select()
    .from(apiKeys)
    .where(
      and(
        eq(apiKeys.vendorId, principal.vendorId),
        eq(apiKeys.mode, principal.mode),
        resellerMatches(apiKeys.resellerId, principal),
        afterPosition(window, API_KEYS_ORDER),
      ),
    )
    .orderBy(...orderOf(API_KEYS_ORDER))
    .limit(window.limit + 1);
  const now = deps.now();
  return toPage(
    rows,
    window,
    (row) => ({ key: row.createdAt, id: row.id }),
    (row) => apiKeyView(row, now),
  );
}

export async function apiKeyLimits(deps: Pick<BaseDeps, "db">) {
  return { maxExpiresInDays: await instanceSetting(deps.db, "apiKeys.maxDays") };
}

export async function createApiKey(
  deps: BaseDeps,
  principal: Principal,
  input: { name: string; scopes: Scope[]; productIds?: string[] | undefined; expiresInDays?: number | undefined },
) {
  if (principal.breakGlass) {
    throw new AppError("forbidden", defineMessage("break-glass access does not create API keys"));
  }
  if (principal.mode === "live" && principal.session) {
    await assertReauthenticated(deps, principal.session);
  }
  const role = principal.role;
  const refused = input.scopes.filter((scope) => {
    const rule = SCOPE_PERMISSIONS[scope];
    return role === null || !roleAllows(role, rule.permission, rule.access, principal.mode);
  });
  if (refused.length > 0) {
    throw new AppError(
      "unsupported_scope",
      defineMessage("your role cannot give an API key {scopes} in this mode"),
      {
        scopes: refused.join(", "),
      },
      { setting: "scopes" },
    );
  }
  const maxDays = await instanceSetting(deps.db, "apiKeys.maxDays");
  const days = input.expiresInDays ?? maxDays;
  if (days > maxDays) {
    throw new AppError(
      "invalid_request",
      defineMessage("expiresInDays: an API key lasts at most {maxDays} days"),
      {
        maxDays,
      },
      { setting: "expiresInDays" },
    );
  }
  const resellerProductId = await resellerProductOf(deps.db, principal);
  const requested = input.productIds ? [...new Set(input.productIds)] : null;
  const productIds = resellerProductId ? [resellerProductId] : requested;
  if (resellerProductId && input.productIds?.some((id) => id !== resellerProductId)) {
    throw notFound("product");
  }
  if (productIds && productIds.length > 0) {
    const owned = await deps.db
      .select({ id: products.id })
      .from(products)
      .where(and(eq(products.vendorId, principal.vendorId), inArray(products.id, productIds)));
    if (owned.length !== productIds.length) {
      throw notFound("product");
    }
  }
  const now = deps.now();
  const prefix = principal.mode === "live" ? "mk_sk_live_" : "mk_sk_test_";
  const secret = generateSecret(prefix);
  const row = {
    id: newId("key_", now),
    vendorId: principal.vendorId,
    mode: principal.mode,
    resellerId: principal.resellerId,
    resellerProductId,
    productIds: productIds && productIds.length > 0 ? productIds : null,
    name: input.name,
    keyHash: hashSecret(secret),
    keyPrefix: secret.slice(0, prefix.length + VISIBLE_PREFIX_LENGTH),
    scopes: [...new Set(input.scopes)].sort(),
    expiresAt: addDays(now, days),
    lastUsedAt: null,
    revokedAt: null,
    createdBy: principal.resellerId === null ? principal.userId : null,
    resellerCreatorId: principal.resellerId === null ? null : principal.userId,
    createdAt: now,
  };
  await deps.db.transaction(async (tx) => {
    await tx.insert(apiKeys).values(row);
    await recordEvent(
      tx,
      { type: "user", id: principal.userId },
      {
        action: "api_key.created",
        vendorId: principal.vendorId,
        mode: principal.mode,
        resellerId: principal.resellerId,
        at: now,
        data: { apiKeyId: row.id, scopes: row.scopes },
      },
    );
  });
  return { apiKey: apiKeyView(row, now), secret };
}

export async function revokeApiKey(deps: BaseDeps, principal: Principal, id: string) {
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .update(apiKeys)
      .set({ revokedAt: now })
      .where(
        and(
          eq(apiKeys.vendorId, principal.vendorId),
          eq(apiKeys.mode, principal.mode),
          resellerMatches(apiKeys.resellerId, principal),
          eq(apiKeys.id, id),
          isNull(apiKeys.revokedAt),
        ),
      )
      .returning({ id: apiKeys.id });
    if (!row) {
      throw new AppError("not_found", defineMessage("API key not found"));
    }
    await recordEvent(
      tx,
      { type: "user", id: principal.userId },
      {
        action: "api_key.revoked",
        vendorId: principal.vendorId,
        mode: principal.mode,
        resellerId: principal.resellerId,
        at: now,
        data: { apiKeyId: id },
      },
    );
  });
  return { status: true as const };
}

export async function revokeApiKeysOf(tx: Tx, vendorId: string, userId: string, at: Date) {
  const revoked = await tx
    .update(apiKeys)
    .set({ revokedAt: at })
    .where(and(eq(apiKeys.vendorId, vendorId), eq(apiKeys.createdBy, userId), isNull(apiKeys.revokedAt)))
    .returning({ id: apiKeys.id });
  return revoked.length;
}
