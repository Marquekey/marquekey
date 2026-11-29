import { modeSchema } from "@marquekey/contracts/primitives";
import { defineMessage } from "@marquekey/i18n";
import { isEnvironmentMode } from "@marquekey/platform/modes";
import type { Access, Permission } from "@marquekey/platform/roles";
import type { Context, MiddlewareHandler } from "hono";
import { authenticateApiKey, isApiKeyToken } from "../api-keys/api-keys.service.ts";
import { assertCapabilityEnabled } from "../capabilities/capabilities.service.ts";
import { assertVendorStanding } from "../cloud-vendors/cloud-vendors.service.ts";
import { assertEnvironmentExists, assertEnvironmentWritable } from "../enterprise/environments/environments.access.ts";
import { resellerAccessOf } from "../enterprise/resellers/resellers.access.ts";
import { productGrantsOf, productIdsOfReach } from "../enterprise/roles/roles.grants.ts";
import { sessionMembershipsOf, vendorAccessOf } from "../members/members.service.ts";
import {
  credentialReach,
  type ProductReach,
  productAccess,
  reachIncludes,
  vendorRoleAllows,
} from "../permissions/permissions.service.ts";
import { authenticatePlatformToken } from "../platform-tokens/platform-tokens.service.ts";
import {
  assertSecondFactorWhenEnrolled,
  EXPIRED_SESSION_COOKIE,
  hasRepeatedSessionCookie,
  isCliToken,
  isSecondFactorDeferred,
  resolveCliSession,
  resolveCookieSession,
  secondFactorRequired,
} from "../sessions/sessions.better-auth.ts";
import type { AuthzRow } from "./authz.registry.ts";
import { bearerTokenOf, hasBearerToken } from "./client-ip.ts";
import type { AppEnv, Principal, Session } from "./context.ts";
import { withVendor } from "./db.ts";
import { AppError, type ErrorCode } from "./errors.ts";
import { identityExtensions } from "./identity.ts";

const MODE_HEADER = "marquekey-mode";

export type PolicyScope = "public" | "user" | "vendor" | "instance" | "signed";

export interface Policy {
  name: string;
  scope: PolicyScope;
  middleware: MiddlewareHandler<AppEnv>;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function accessOf(method: string, row: AuthzRow): Access {
  return row.access ?? (SAFE_METHODS.has(method) ? "read" : "write");
}

function panelSessionRequired() {
  return new AppError(
    "panel_session_required",
    defineMessage("this action needs a signed-in dashboard session; API keys and CLI sessions cannot do it"),
  );
}

function signIn() {
  return new AppError("unauthenticated", defineMessage("sign in to continue"));
}

interface Missing {
  permission?: string;
  scope?: string;
}

function forbidden(missing: Missing = {}) {
  return new AppError(
    "forbidden",
    defineMessage("your role or scopes do not allow this action"),
    {},
    Object.keys(missing).length > 0 ? { ...missing } : undefined,
  );
}

function liveRequired(code: ErrorCode) {
  return new AppError(code, defineMessage("this change affects live mode; use a credential with live access"));
}

function assertSameOrigin(c: Context<AppEnv>) {
  if (SAFE_METHODS.has(c.req.method)) {
    return;
  }
  const expected = new URL(c.var.deps.config.MARQUEKEY_PUBLIC_URL).origin;
  if (c.req.header("origin") !== expected) {
    throw new AppError("forbidden", defineMessage("this request must come from the dashboard"));
  }
}

function expireRepeatedSessionCookie(c: Context<AppEnv>) {
  if (hasRepeatedSessionCookie(c.req.header("cookie") ?? "")) {
    c.header("set-cookie", EXPIRED_SESSION_COOKIE, { append: true });
  }
}

async function signedInSession(c: Context<AppEnv>, acceptsCli: boolean): Promise<Session> {
  expireRepeatedSessionCookie(c);
  const token = bearerTokenOf(c.req.raw.headers);
  if (hasBearerToken(c.req.raw.headers) && !isCliToken(token)) {
    throw acceptsCli ? signIn() : panelSessionRequired();
  }
  if (isCliToken(token) && !acceptsCli) {
    throw panelSessionRequired();
  }
  const session = isCliToken(token)
    ? await resolveCliSession(c.var.deps, c.req.raw.headers)
    : await resolveCookieSession(c.var.deps, c.req.raw.headers);
  if (!session) {
    throw signIn();
  }
  if (session.kind === "web") {
    assertSameOrigin(c);
  }
  c.set("session", session);
  return session;
}

function requestedMode(c: Context<AppEnv>) {
  const header = c.req.header(MODE_HEADER);
  if (header === undefined) {
    return null;
  }
  const parsed = modeSchema.safeParse(header);
  if (!parsed.success) {
    throw new AppError("invalid_request", defineMessage("Marquekey-Mode: must be test, live or an environment"));
  }
  return parsed.data;
}

function assertSecondFactor(session: Session) {
  if (!session.secondFactorAt) {
    throw secondFactorRequired({ totp: session.user.twoFactorEnabled, passkey: session.user.hasPasskey });
  }
}

async function sessionPrincipal(c: Context<AppEnv>, session: Session): Promise<Principal> {
  const mode = requestedMode(c) ?? "test";
  const mayDefer = mode === "test" && !session.secondFactorAt;
  if (!mayDefer) {
    assertSecondFactor(session);
  }
  if (session.kind === "cli" && mode === "live" && session.modeMax !== "live") {
    throw new AppError("forbidden", defineMessage("this CLI session only works in test mode; sign in again for live"));
  }
  const memberships = await sessionMembershipsOf(c.var.deps.db, session.userId);
  const reseller = await resellerAccessOf(c.var.deps, session, mode, memberships);
  if (reseller) {
    assertSecondFactor(session);
    for (const extension of await identityExtensions()) {
      await extension.assertSessionAccess(c.var.deps, session, {
        vendorId: reseller.vendorId,
        role: null,
        ssoRequired: reseller.ssoRequired,
      });
    }
    return {
      vendorId: reseller.vendorId,
      mode,
      resellerId: reseller.resellerId,
      credentialKind: session.kind === "cli" ? "cli" : "cookie",
      userId: session.userId,
      role: reseller.role,
      breakGlass: null,
      apiKey: null,
      session,
      productIds: null,
      grants: null,
    };
  }
  const access = await vendorAccessOf(c.var.deps, session, memberships);
  if (mayDefer && !(await isSecondFactorDeferred(c.var.deps, session, access.breakGlass ? null : access))) {
    assertSecondFactor(session);
  }
  return {
    vendorId: access.vendorId,
    mode,
    resellerId: null,
    credentialKind: session.kind === "cli" ? "cli" : "cookie",
    userId: session.userId,
    role: access.role,
    breakGlass: access.breakGlass,
    apiKey: null,
    session,
    productIds: null,
    grants: null,
  };
}

async function apiKeyPrincipal(c: Context<AppEnv>): Promise<Principal> {
  const principal = await authenticateApiKey(c.var.deps, bearerTokenOf(c.req.raw.headers));
  const mode = requestedMode(c);
  if (mode !== null && mode !== principal.mode) {
    throw new AppError("mode_mismatch", defineMessage("the API key is of {keyMode} mode"), {
      keyMode: principal.mode,
    });
  }
  return principal;
}

function assertLiveSecondFactor(principal: Principal) {
  if (principal.session && !principal.session.secondFactorAt) {
    assertSecondFactor(principal.session);
  }
}

function canActInLive(principal: Principal): boolean {
  if (principal.apiKey) {
    return principal.mode === "live";
  }
  return principal.session?.kind !== "cli" || principal.session.modeMax === "live";
}

export function mayActInLive(principal: Principal): boolean {
  const hasSecondFactor = !principal.session || principal.session.secondFactorAt !== null;
  return hasSecondFactor && canActInLive(principal);
}

interface Allowed {
  needsResellerLicense: boolean;
  writesModeData: boolean;
  access: Access;
  actsInLive: boolean;
  permission: string | undefined;
  reach: ProductReach;
}

function evaluate(principal: Principal, permission: Permission | undefined, access: Access, mode: Principal["mode"]) {
  return permission === undefined
    ? { allowed: false, reach: credentialReach(principal) }
    : productAccess(principal, permission, access, mode);
}

function assertAllowed(c: Context<AppEnv>, principal: Principal): Allowed {
  const row = Object.hasOwn(c.var.authz, c.var.operationId) ? c.var.authz[c.var.operationId] : undefined;
  if (!row || (principal.resellerId !== null && row.reseller !== true && row.reseller !== "licensed")) {
    throw forbidden();
  }
  const access = accessOf(c.req.method, row);
  const actsInLive = access === "write" && row.writes !== "mode";
  const permission = (
    principal.resellerId !== null && row.resellerPermission !== undefined ? row.resellerPermission : row.permission
  ) as Permission | undefined;
  const canRead = permission !== undefined && productAccess(principal, permission, "read", principal.mode).allowed;
  const scopeAllowsIt = principal.apiKey ? row.scope !== undefined && principal.apiKey.scopes.has(row.scope) : true;
  const missing = (): Missing => {
    if (!scopeAllowsIt) {
      return row.scope === undefined ? {} : { scope: row.scope };
    }
    return permission === undefined ? {} : { permission };
  };
  const denied = () => {
    const canSeeIt = principal.apiKey ? scopeAllowsIt : canRead;
    return row.liveDenied && actsInLive && canSeeIt ? liveRequired(row.liveDenied) : forbidden(missing());
  };
  if (actsInLive) {
    assertLiveSecondFactor(principal);
  }
  if (actsInLive && !canActInLive(principal)) {
    throw denied();
  }
  const evaluated = evaluate(principal, permission, access, actsInLive ? "live" : principal.mode);
  const roleAllowsIt = evaluated.allowed;
  const allowed = {
    needsResellerLicense: principal.resellerId !== null && row.reseller === "licensed" && access === "write",
    writesModeData: access === "write" && row.writes === "mode",
    access,
    actsInLive: actsInLive || principal.mode === "live",
    permission,
    reach: evaluated.reach,
  };
  if (principal.apiKey) {
    if (!scopeAllowsIt || (permission !== undefined && !roleAllowsIt)) {
      throw denied();
    }
    return allowed;
  }
  if (!roleAllowsIt || (principal.breakGlass?.level === "read" && access === "write")) {
    throw denied();
  }
  return allowed;
}

export function assertLiveWrite(principal: Principal, permission: Permission, code: ErrorCode, productId?: string) {
  assertLiveSecondFactor(principal);
  const evaluated = productAccess(principal, permission, "write", "live");
  const roleAllowsIt =
    productId === undefined
      ? vendorRoleAllows(principal, permission, "write", "live")
      : evaluated.allowed && reachIncludes(evaluated.reach, productId);
  if (!canActInLive(principal) || !roleAllowsIt) {
    throw liveRequired(code);
  }
}

export function assertProductWrite(principal: Principal, permission: Permission, productId: string) {
  const evaluated = productAccess(principal, permission, "write", principal.mode);
  if (!evaluated.allowed || !reachIncludes(evaluated.reach, productId)) {
    throw forbidden({ permission });
  }
}

async function credentialPrincipal(c: Context<AppEnv>, acceptsKeys: boolean): Promise<Principal> {
  const token = bearerTokenOf(c.req.raw.headers);
  if (!acceptsKeys && hasBearerToken(c.req.raw.headers)) {
    throw panelSessionRequired();
  }
  const principal = isApiKeyToken(token)
    ? await apiKeyPrincipal(c)
    : await sessionPrincipal(c, await signedInSession(c, acceptsKeys));
  c.set("deps", await withVendor(c.var.deps, principal.vendorId));
  if (isEnvironmentMode(principal.mode)) {
    await assertEnvironmentExists(c.var.deps, principal);
  }
  const grants = await productGrantsOf(c.var.deps.db, principal);
  const reach = grants ? credentialReach({ ...principal, grants }) : null;
  const withGrants = grants
    ? { ...principal, grants, productIds: reach && "only" in reach ? [...reach.only] : principal.productIds }
    : principal;
  c.set("principal", withGrants);
  return withGrants;
}

async function assertWritableEnvironment(c: Context<AppEnv>, principal: Principal) {
  const archivedProductIds = await assertEnvironmentWritable(c.var.deps, principal);
  if (archivedProductIds.length > 0) {
    c.set("principal", { ...principal, archivedProductIds });
  }
}

function vendorPolicy(name: string, acceptsKeys: boolean): Policy {
  return {
    name,
    scope: "vendor",
    middleware: async (c, next) => {
      const principal = await credentialPrincipal(c, acceptsKeys);
      const allowed = assertAllowed(c, principal);
      const productIds = await productIdsOfReach(c.var.deps.db, principal.vendorId, allowed.reach);
      if (productIds !== principal.productIds) {
        c.set("principal", { ...principal, productIds });
      }
      if (allowed.needsResellerLicense) {
        await assertCapabilityEnabled(c.var.deps, "resellers.issuers", principal.vendorId);
      }
      if (allowed.writesModeData && isEnvironmentMode(principal.mode)) {
        await assertWritableEnvironment(c, c.var.principal);
      }
      await assertVendorStanding(c.var.deps.db, {
        vendorId: principal.vendorId,
        method: c.req.method,
        isWrite: allowed.access === "write",
        actsInLive: allowed.actsInLive,
        permission: allowed.permission,
        isApiKey: principal.apiKey !== null,
        isOwner: principal.role === "owner",
      });
      await next();
    },
  };
}

export const PUBLIC: Policy = {
  name: "public",
  scope: "public",
  middleware: async (_c, next) => {
    await next();
  },
};

export const optionalSession: Policy = {
  name: "optionalSession",
  scope: "public",
  middleware: async (c, next) => {
    expireRepeatedSessionCookie(c);
    const session = hasBearerToken(c.req.raw.headers)
      ? null
      : await resolveCookieSession(c.var.deps, c.req.raw.headers);
    if (session) {
      assertSameOrigin(c);
      assertSecondFactorWhenEnrolled(session);
      c.set("session", session);
    }
    await next();
  },
};

export const requireSession: Policy = {
  name: "requireSession",
  scope: "user",
  middleware: async (c, next) => {
    const session = await signedInSession(c, true);
    assertSecondFactorWhenEnrolled(session);
    await next();
  },
};

export const requireWebSession: Policy = {
  name: "requireWebSession",
  scope: "user",
  middleware: async (c, next) => {
    const session = await signedInSession(c, false);
    assertSecondFactorWhenEnrolled(session);
    await next();
  },
};

export const requirePendingSession: Policy = {
  name: "requirePendingSession",
  scope: "user",
  middleware: async (c, next) => {
    await signedInSession(c, true);
    await next();
  },
};

export const requireCredential = vendorPolicy("requireCredential", true);

export const requireCookieSession = vendorPolicy("requireCookieSession", false);

export const requireAnyCredential: Policy = {
  name: "requireAnyCredential",
  scope: "user",
  middleware: async (c, next) => {
    await credentialPrincipal(c, true);
    await next();
  },
};

export const requireOperator: Policy = {
  name: "requireOperator",
  scope: "instance",
  middleware: async (c, next) => {
    if (hasBearerToken(c.req.raw.headers)) {
      throw panelSessionRequired();
    }
    const session = await signedInSession(c, false);
    assertSecondFactor(session);
    if (!session.user.isInstanceOperator) {
      throw new AppError("forbidden", defineMessage("this action needs the operator of the instance"));
    }
    await next();
  },
};

export const requireOperatorOrToken: Policy = {
  name: "requireOperatorOrToken",
  scope: "instance",
  middleware: async (c, next) => {
    if (!hasBearerToken(c.req.raw.headers)) {
      return requireOperator.middleware(c, next);
    }
    if (c.req.method !== "GET") {
      throw panelSessionRequired();
    }
    await authenticatePlatformToken(c.var.deps, bearerTokenOf(c.req.raw.headers));
    await next();
  },
};

export const POLICIES = [
  PUBLIC,
  optionalSession,
  requireSession,
  requireWebSession,
  requirePendingSession,
  requireCredential,
  requireCookieSession,
  requireAnyCredential,
  requireOperator,
  requireOperatorOrToken,
] as const;

export function currentSession(c: Context<AppEnv>): Session {
  const session = c.var.session;
  if (!session) {
    throw signIn();
  }
  return session;
}

export function currentPrincipal(c: Context<AppEnv>): Principal {
  const principal = c.var.principal;
  if (!principal) {
    throw signIn();
  }
  return principal;
}
