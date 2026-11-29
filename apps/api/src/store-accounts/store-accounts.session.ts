import { createHmac } from "node:crypto";
import type { LiveOrTest } from "@marquekey/contracts/primitives";
import { products } from "@marquekey/db/products";
import { storeSettings } from "@marquekey/db/store-settings";
import { storeCustomers, storeSessions } from "@marquekey/db/store-users";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { hashSecret } from "@marquekey/platform/secrets";
import { addDays } from "@marquekey/platform/time";
import { and, eq, gt, isNull } from "drizzle-orm";
import type { Context } from "hono";
import { rateLimitAddress, truncatedIp } from "../infra/client-ip.ts";
import type { Actor, AppEnv, BaseDeps, Deps, Tx } from "../infra/context.ts";
import { timingSafeEqual } from "../infra/encoding.ts";
import { AppError } from "../infra/errors.ts";
import { apiSiteOf, isPortalSurface, requestedModeOf, servedSite, siteMode, TEST_PATH } from "../infra/host-routing.ts";
import { enforceRateLimit } from "../infra/rate-limit.ts";
import { instanceSetting, vendorSetting } from "../infra/settings.ts";

export interface StoreHost {
  vendorId: string;
  productId: string | null;
  mode: LiveOrTest;
  resellerId: string | null;
  origin: string;
  prefix: string;
  landing: string;
  isPortal: boolean;
  hasPortal: boolean;
}

export interface StoreAccess {
  authority?: string | undefined;
  mode?: LiveOrTest | undefined;
  root?: string | undefined;
  isPortal?: boolean | undefined;
}

export function storeAccessOf(c: Context<AppEnv>): StoreAccess {
  return {
    authority: new URL(c.req.url).host,
    mode: requestedModeOf(c),
    root: apiSiteOf(c)?.root,
    isPortal: isPortalSurface(c),
  };
}

export interface RequestMeta {
  ip: string;
  userAgent: string | null;
}

export type StoreCustomerRow = typeof storeCustomers.$inferSelect;

export const customerActor = (row: Pick<StoreCustomerRow, "id">): Actor => ({ type: "store_customer", id: row.id });

const SESSION_LABEL = "marquekey:store-session:";
const SESSION_TOKEN_BYTES = 32;
const USER_AGENT_MAX = 512;

export function sessionCookieName(mode: LiveOrTest): string {
  return mode === "test" ? "mk_store_test" : "mk_store";
}

export function storeNotFound() {
  return new AppError("not_found", defineMessage("store not found"));
}

export function invalidToken() {
  return new AppError("invalid_token", defineMessage("the link or the session is not valid or has expired"));
}

export async function storeHostOf(deps: BaseDeps, hostname: string, access: StoreAccess = {}): Promise<StoreHost> {
  const host = await servedSite(deps, hostname);
  if (!host) {
    throw storeNotFound();
  }
  const mode = siteMode(host, access.mode);
  const rows = await deps.db
    .select({
      storeEnabled: storeSettings.storeEnabled,
      portalEnabled: storeSettings.portalEnabled,
      paymentLinksEnabled: storeSettings.paymentLinksEnabled,
    })
    .from(products)
    .leftJoin(
      storeSettings,
      and(
        eq(storeSettings.vendorId, products.vendorId),
        eq(storeSettings.productId, products.id),
        eq(storeSettings.mode, mode),
      ),
    )
    .where(
      and(
        eq(products.vendorId, host.vendorId),
        host.productId === null ? undefined : eq(products.id, host.productId),
        isNull(products.archivedAt),
      ),
    );
  if (rows.length === 0) {
    throw storeNotFound();
  }
  if (!rows.some((row) => row.storeEnabled || row.portalEnabled || row.paymentLinksEnabled)) {
    throw new AppError("store_disabled", defineMessage("the store is not available"));
  }
  const protocol = new URL(deps.config.MARQUEKEY_PUBLIC_URL).protocol;
  const prefix = access.root ?? (access.mode === "test" ? TEST_PATH : "");
  const onSiteRoot = access.root !== undefined && access.root !== TEST_PATH;
  const isPortal = !host.servesStore || access.isPortal === true;
  return {
    vendorId: host.vendorId,
    productId: host.productId,
    mode,
    resellerId: host.resellerId,
    origin: `${protocol}//${access.authority ?? hostname}`,
    prefix,
    landing: onSiteRoot ? prefix : `${prefix}${(isPortal ? host.portalPath : host.storePath) ?? ""}`,
    isPortal,
    hasPortal: rows.some((row) => row.portalEnabled === true),
  };
}

export function assertStoreOrigin(host: StoreHost, origin: string | undefined) {
  if (origin !== host.origin) {
    throw new AppError("forbidden", defineMessage("this request must come from the store"));
  }
}

export async function limitSignIn(deps: BaseDeps, ip: string) {
  const max = await instanceSetting(deps.db, "store.signInPerIpPerHour");
  await enforceRateLimit(deps.db, `store:sign-in:${rateLimitAddress(ip)}`, { max, seconds: 3600 }, deps.now());
}

function signature(deps: Pick<BaseDeps, "config">, host: Pick<StoreHost, "vendorId" | "mode">, token: string) {
  return createHmac("sha256", deps.config.MARQUEKEY_STORE_SECRET)
    .update(`${SESSION_LABEL}${host.vendorId}:${host.mode}:${token}`)
    .digest("base64url");
}

export function storeSessionCookie(
  deps: Pick<BaseDeps, "config">,
  host: Pick<StoreHost, "vendorId" | "mode">,
  token: string,
): string {
  return `${token}.${signature(deps, host, token)}`;
}

export async function createStoreSession(
  deps: Deps,
  tx: Tx,
  host: StoreHost,
  customerId: string,
  meta: RequestMeta,
): Promise<{ cookie: string; maxAge: number }> {
  const now = deps.now();
  const days = await vendorSetting(tx, host.vendorId, "store.sessionTtlDays");
  const token = deps.randomBytes(SESSION_TOKEN_BYTES).toString("base64url");
  await tx.insert(storeSessions).values({
    id: newId("sse_", now),
    vendorId: host.vendorId,
    mode: host.mode,
    storeCustomerId: customerId,
    tokenHash: hashSecret(token),
    expiresAt: addDays(now, days),
    ipTruncated: truncatedIp(meta.ip),
    userAgent: meta.userAgent?.slice(0, USER_AGENT_MAX) ?? null,
    createdAt: now,
  });
  return { cookie: storeSessionCookie(deps, host, token), maxAge: days * 86_400 };
}

function tokenOf(deps: Pick<BaseDeps, "config">, host: StoreHost, cookie: string | undefined): string | null {
  const [token = "", signed = "", ...rest] = (cookie ?? "").split(".");
  if (rest.length > 0 || token === "" || !timingSafeEqual(signed, signature(deps, host, token))) {
    return null;
  }
  return token;
}

export async function storeCustomerOf(
  deps: BaseDeps,
  host: StoreHost,
  cookie: string | undefined,
): Promise<StoreCustomerRow | null> {
  const token = tokenOf(deps, host, cookie);
  if (token === null) {
    return null;
  }
  const [row] = await deps.db
    .select({ customer: storeCustomers })
    .from(storeSessions)
    .innerJoin(
      storeCustomers,
      and(
        eq(storeCustomers.vendorId, storeSessions.vendorId),
        eq(storeCustomers.mode, storeSessions.mode),
        eq(storeCustomers.id, storeSessions.storeCustomerId),
      ),
    )
    .where(
      and(
        eq(storeSessions.tokenHash, hashSecret(token)),
        eq(storeSessions.vendorId, host.vendorId),
        eq(storeSessions.mode, host.mode),
        gt(storeSessions.expiresAt, deps.now()),
        isNull(storeCustomers.deletedAt),
      ),
    );
  return row?.customer ?? null;
}

export async function requireStoreCustomer(
  deps: BaseDeps,
  host: StoreHost,
  cookie: string | undefined,
): Promise<StoreCustomerRow> {
  const customer = await storeCustomerOf(deps, host, cookie);
  if (!customer) {
    throw invalidToken();
  }
  return customer;
}

export async function endStoreSession(deps: BaseDeps, host: StoreHost, cookie: string | undefined) {
  const token = tokenOf(deps, host, cookie);
  if (token === null) {
    return;
  }
  await deps.db
    .delete(storeSessions)
    .where(
      and(
        eq(storeSessions.tokenHash, hashSecret(token)),
        eq(storeSessions.vendorId, host.vendorId),
        eq(storeSessions.mode, host.mode),
      ),
    );
}
