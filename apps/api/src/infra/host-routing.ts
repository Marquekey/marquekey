import { type LiveOrTest, liveOrTestSchema } from "@marquekey/contracts/primitives";
import type { Db } from "@marquekey/db";
import { brandDomains } from "@marquekey/db/brands";
import { vendorSuspensions } from "@marquekey/db/cloud-vendors";
import { productHosts } from "@marquekey/db/product-hosts";
import { resellers } from "@marquekey/db/resellers";
import { vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, gt, inArray, isNotNull, ne, or, type SQL, sql } from "drizzle-orm";
import type { Context } from "hono";
import { getPath } from "hono/utils/url";
import type { AppEnv, BaseDeps, Tx } from "./context.ts";
import { withVendor } from "./db.ts";
import { AppError } from "./errors.ts";
import { resellerMatches } from "./scope.ts";
import { instanceSetting } from "./settings.ts";

export type SitePurpose = "store" | "portal";

export interface ServedSite {
  vendorId: string;
  resellerId: string | null;
  productId: string | null;
  mode: LiveOrTest | null;
  brandId: string | null;
  servesStore: boolean;
  portalPath: "" | "/portal" | null;
  publicSlug?: string;
  storePath?: typeof STORE_PATH;
}

export const PORTAL_PATH = "/portal";
export const STORE_PATH = "/store";
export const STORE_MODE_HEADER = "x-store-mode";
export const STORE_SURFACE_HEADER = "x-store-surface";
export const TEST_PATH = "/test";
export const PUBLIC_STORE_PATH = "/s";
export const PUBLIC_PORTAL_PATH = "/p";

const PUBLIC_SITE = /^(\/test)?\/([sp])\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?=\/|$)/;
const TEST_API = /^\/test(?=\/v1\/store\/auth\/|\/brand\/)/;
const API_PATH = /^\/(v1|brand)\//;
const SITE_HOST_SEPARATOR = "/";
const VENDOR_HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export interface SiteRoot {
  root: string;
  mode: LiveOrTest;
  vendorSlug: string | null;
  app: "store" | "portal" | null;
  rest: string;
}

export function siteRootAt(pathname: string, onPublicHost: boolean): SiteRoot | null {
  const site = onPublicHost ? PUBLIC_SITE.exec(pathname) : null;
  if (site) {
    return {
      root: site[0],
      mode: site[1] === undefined ? "live" : "test",
      vendorSlug: site[3] ?? null,
      app: site[2] === "s" ? "store" : "portal",
      rest: pathname.slice(site[0].length),
    };
  }
  const test = TEST_API.exec(pathname);
  if (test) {
    return { root: test[0], mode: "test", vendorSlug: null, app: null, rest: pathname.slice(test[0].length) };
  }
  return null;
}

export function apiSiteAt(pathname: string, onPublicHost: boolean): SiteRoot | null {
  const site = siteRootAt(pathname, onPublicHost);
  return site && API_PATH.test(site.rest) ? site : null;
}

export function isPublicHost(c: Context<AppEnv>, hostname = new URL(c.req.url).hostname): boolean {
  return hostname === new URL(c.var.deps.config.MARQUEKEY_PUBLIC_URL).hostname;
}

export function apiSiteOf(c: Context<AppEnv>): SiteRoot | null {
  return apiSiteAt(getPath(c.req.raw), isPublicHost(c));
}

export function siteRootOf(c: Context<AppEnv>): string {
  return apiSiteOf(c)?.root ?? "";
}

export function publicSiteHost(hostname: string, vendorSlug: string): string {
  return `${hostname}${SITE_HOST_SEPARATOR}${vendorSlug}`;
}

export function siteHostOf(c: Context<AppEnv>): string {
  const hostname = new URL(c.req.url).hostname;
  const vendorSlug = apiSiteOf(c)?.vendorSlug ?? null;
  return vendorSlug === null ? hostname : publicSiteHost(hostname, vendorSlug);
}

export function isPortalSurface(c: Context<AppEnv>): boolean {
  return apiSiteOf(c)?.app === "portal" || c.req.header(STORE_SURFACE_HEADER) === "portal";
}

export function requestedModeOf(c: Context<AppEnv>, requested?: LiveOrTest): LiveOrTest | undefined {
  return apiSiteOf(c)?.mode ?? requested ?? requestedStoreMode(c.req.header(STORE_MODE_HEADER));
}

export function publicSiteRoots(mode: LiveOrTest, vendorSlug: string): string[] {
  const prefix = mode === "test" ? TEST_PATH : "";
  return [PUBLIC_STORE_PATH, PUBLIC_PORTAL_PATH].map((path) => `${prefix}${path}/${vendorSlug}`);
}

const WEB_PURPOSES = ["store", "portal"] as const;

export function brandDomainServes(now: Date): SQL {
  return or(
    eq(brandDomains.status, "verified"),
    and(eq(brandDomains.status, "failing"), gt(brandDomains.graceUntil, now)),
  ) as SQL;
}

export async function servingBrandDomain(db: Db | Tx, hostname: string, now: Date) {
  const [row] = await db
    .select()
    .from(brandDomains)
    .where(and(eq(brandDomains.host, hostname), inArray(brandDomains.purpose, WEB_PURPOSES), brandDomainServes(now)));
  return row ?? null;
}

type DomainScope = { vendorId: string; resellerId: string | null; brandId: string | null };

export async function servingDomainOf(db: Db | Tx, scope: DomainScope, purpose: SitePurpose, now: Date) {
  const [row] = await db
    .select({ host: brandDomains.host })
    .from(brandDomains)
    .where(
      and(
        eq(brandDomains.vendorId, scope.vendorId),
        scope.brandId === null
          ? resellerMatches(brandDomains.resellerId, scope)
          : eq(brandDomains.brandId, scope.brandId),
        eq(brandDomains.purpose, purpose),
        brandDomainServes(now),
      ),
    )
    .orderBy(brandDomains.host)
    .limit(1);
  return row?.host ?? null;
}

async function hasServingPortal(db: Db | Tx, scope: DomainScope, now: Date) {
  return (await servingDomainOf(db, scope, "portal", now)) !== null;
}

async function productHostSite(db: Db | Tx, hostname: string, now: Date): Promise<ServedSite | null> {
  const [row] = await db
    .select()
    .from(productHosts)
    .where(
      and(
        eq(productHosts.host, hostname),
        ne(productHosts.source, "external"),
        or(isNotNull(productHosts.verifiedAt), gt(productHosts.aliasUntil, now)),
      ),
    );
  if (!row) {
    return null;
  }
  const mode = row.mode === null ? null : liveOrTestSchema.safeParse(row.mode);
  if (mode?.success === false) {
    return null;
  }
  const scope = { vendorId: row.vendorId, resellerId: row.resellerId, brandId: null };
  return {
    ...scope,
    productId: row.productId,
    mode: mode?.data ?? null,
    servesStore: true,
    portalPath: (await hasServingPortal(db, scope, now)) ? null : PORTAL_PATH,
  };
}

async function brandDomainSite(deps: BaseDeps, hostname: string, now: Date): Promise<ServedSite | null> {
  const db = deps.db;
  const row = await servingBrandDomain(db, hostname, now);
  if (!row) {
    return null;
  }
  let fixed: { productId: string | null; mode: LiveOrTest | null } = { productId: null, mode: null };
  if (row.resellerId !== null) {
    const [reseller] = await (await withVendor(deps, row.vendorId)).db
      .select({ productId: resellers.productId, mode: resellers.mode })
      .from(resellers)
      .where(and(eq(resellers.vendorId, row.vendorId), eq(resellers.id, row.resellerId)));
    const mode = liveOrTestSchema.safeParse(reseller?.mode);
    if (!reseller || !mode.success) {
      return null;
    }
    fixed = { productId: reseller.productId, mode: mode.data };
  }
  const scope = { vendorId: row.vendorId, resellerId: row.resellerId, brandId: row.brandId };
  if (row.purpose === "portal") {
    return { ...scope, ...fixed, servesStore: false, portalPath: "" };
  }
  return {
    ...scope,
    ...fixed,
    servesStore: true,
    portalPath: (await hasServingPortal(db, scope, now)) ? null : PORTAL_PATH,
  };
}

async function serves(db: Db | Tx, site: ServedSite, purpose: SitePurpose | undefined) {
  if (purpose === "store") {
    return site.servesStore && !(await isClosedSiteVendor(db, site.vendorId));
  }
  if (purpose === "portal") {
    return site.portalPath !== null && !(await isClosedSiteVendor(db, site.vendorId));
  }
  return true;
}

export async function isClosedSiteVendor(db: Db | Tx, vendorId: string): Promise<boolean> {
  const [vendor] = await db
    .select({ status: vendors.status, blockInstances: vendorSuspensions.blockInstances })
    .from(vendors)
    .leftJoin(vendorSuspensions, eq(vendorSuspensions.vendorId, vendors.id))
    .where(eq(vendors.id, vendorId));
  if (vendor?.status === "deleting") {
    return true;
  }
  return vendor?.blockInstances === true && (await instanceSetting(db, "instance.profile")) === "cloud";
}

async function vendorOfSlug(db: Db | Tx, vendorSlug: string, now: Date): Promise<string | null> {
  const [vendor] = await db
    .select({ id: vendors.id })
    .from(vendors)
    .where(
      and(
        or(eq(vendors.slug, vendorSlug), and(eq(vendors.previousSlug, vendorSlug), gt(vendors.slugAliasUntil, now))),
        ne(vendors.status, "deleted"),
      ),
    )
    .orderBy(sql`${vendors.slug} = ${vendorSlug} desc`)
    .limit(1);
  return vendor?.id ?? null;
}

async function publicSite(db: Db | Tx, vendorSlug: string, now: Date): Promise<ServedSite | null> {
  const vendorId = await vendorOfSlug(db, vendorSlug, now);
  if (vendorId === null) {
    return null;
  }
  return {
    vendorId,
    resellerId: null,
    productId: null,
    mode: null,
    brandId: null,
    servesStore: true,
    portalPath: null,
    publicSlug: vendorSlug,
  };
}

export async function vendorHostDomain(db: Db | Tx): Promise<string | null> {
  return instanceSetting(db, "cloud.vendorHostDomain");
}

export const SRC_URL_SCHEME = "https://";

export function srcUrlOf(host: string): string {
  return `${SRC_URL_SCHEME}${host}`;
}

export async function vendorSourceUrl(db: Db | Tx, vendorId: string): Promise<string | null> {
  const domain = await vendorHostDomain(db);
  if (domain === null) {
    return null;
  }
  const [vendor] = await db.select({ slug: vendors.slug }).from(vendors).where(eq(vendors.id, vendorId));
  return vendor ? srcUrlOf(`${vendor.slug}.${domain}`) : null;
}

export async function isUnderVendorHostDomain(db: Db | Tx, hostname: string): Promise<boolean> {
  const domain = await vendorHostDomain(db);
  return domain !== null && (hostname === domain || hostname.endsWith(`.${domain}`));
}

async function vendorOfVendorHost(db: Db | Tx, hostname: string, now: Date): Promise<string | null> {
  const domain = await vendorHostDomain(db);
  if (domain === null || !hostname.endsWith(`.${domain}`)) {
    return null;
  }
  const label = hostname.slice(0, -domain.length - 1);
  return VENDOR_HOST_LABEL.test(label) ? vendorOfSlug(db, label, now) : null;
}

export async function vendorOfWebHost(db: Db | Tx, hostname: string, now: Date): Promise<string | null> {
  return (
    (await vendorOfVendorHost(db, hostname, now)) ?? (await servingBrandDomain(db, hostname, now))?.vendorId ?? null
  );
}

async function vendorHostSite(db: Db | Tx, hostname: string, now: Date): Promise<ServedSite | null> {
  const vendorId = await vendorOfVendorHost(db, hostname, now);
  if (vendorId === null) {
    return null;
  }
  return {
    vendorId,
    resellerId: null,
    productId: null,
    mode: null,
    brandId: null,
    servesStore: true,
    portalPath: PORTAL_PATH,
    storePath: STORE_PATH,
  };
}

export async function servedSite(deps: BaseDeps, hostname: string, purpose?: SitePurpose): Promise<ServedSite | null> {
  const { db } = deps;
  const now = deps.now();
  const separator = hostname.indexOf(SITE_HOST_SEPARATOR);
  if (separator !== -1) {
    const site = await publicSite(db, hostname.slice(separator + 1), now);
    return site && (await serves(db, site, purpose)) ? site : null;
  }
  const site =
    (await vendorHostSite(db, hostname, now)) ??
    (await productHostSite(db, hostname, now)) ??
    (await brandDomainSite(deps, hostname, now));
  if (site) {
    return (await serves(db, site, purpose)) ? site : null;
  }
  const [unverified] = await db
    .select({ id: brandDomains.id })
    .from(brandDomains)
    .where(and(eq(brandDomains.host, hostname), inArray(brandDomains.purpose, WEB_PURPOSES)));
  if (unverified) {
    throw new AppError("domain_not_verified", defineMessage("this domain is not verified"));
  }
  return null;
}

function underSegment(path: string, segment: string): boolean {
  return path === segment || path.startsWith(`${segment}/`);
}

export function hostAppAt(site: ServedSite, path: string): { prefix: string } | null {
  const testPrefix = underSegment(path, TEST_PATH) ? TEST_PATH : "";
  const rest = path.slice(testPrefix.length);
  if (site.portalPath === "") {
    return underSegment(rest, PORTAL_PATH) ? { prefix: `${testPrefix}${PORTAL_PATH}` } : { prefix: "" };
  }
  if (site.portalPath === PORTAL_PATH && underSegment(rest, PORTAL_PATH)) {
    return { prefix: `${testPrefix}${PORTAL_PATH}` };
  }
  return null;
}

export function requestedStoreMode(header: string | undefined): LiveOrTest | undefined {
  if (header === undefined) {
    return undefined;
  }
  const parsed = liveOrTestSchema.safeParse(header);
  if (!parsed.success) {
    throw new AppError("invalid_request", defineMessage("{header}: use test or live"), { header: STORE_MODE_HEADER });
  }
  return parsed.data;
}

export function siteMode(site: Pick<ServedSite, "mode">, requested: LiveOrTest | undefined): LiveOrTest {
  if (site.mode !== null && requested !== undefined && requested !== site.mode) {
    throw new AppError("not_found", defineMessage("store not found"));
  }
  return requested ?? site.mode ?? "live";
}
