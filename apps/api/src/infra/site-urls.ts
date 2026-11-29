import type { LiveOrTest } from "@marquekey/contracts/primitives";
import type { Db } from "@marquekey/db";
import { productHosts } from "@marquekey/db/product-hosts";
import { storeSettings } from "@marquekey/db/store-settings";
import { vendors } from "@marquekey/db/vendors";
import { and, asc, eq, isNotNull, isNull, ne, or } from "drizzle-orm";
import type { BaseDeps, Tx } from "./context.ts";
import {
  PORTAL_PATH,
  PUBLIC_PORTAL_PATH,
  PUBLIC_STORE_PATH,
  STORE_PATH,
  servingDomainOf,
  vendorHostDomain,
} from "./host-routing.ts";
import { resellerMatches } from "./scope.ts";

export interface SiteBases {
  store: string;
  portal: string;
}

export interface SiteOwner {
  vendorId: string;
  resellerId: string | null;
  brandId: string | null;
  productId: string | null;
  mode: LiveOrTest | null;
}

export function publicSiteBases(deps: Pick<BaseDeps, "config">, vendorSlug: string): SiteBases {
  const origin = new URL(deps.config.MARQUEKEY_PUBLIC_URL).origin;
  const slug = encodeURIComponent(vendorSlug);
  return { store: `${origin}${PUBLIC_STORE_PATH}/${slug}`, portal: `${origin}${PUBLIC_PORTAL_PATH}/${slug}` };
}

export async function productHostOf(db: Db | Tx, owner: SiteOwner): Promise<string | null> {
  if (owner.productId === null) {
    return null;
  }
  const [row] = await db
    .select({ host: productHosts.host })
    .from(productHosts)
    .where(
      and(
        eq(productHosts.vendorId, owner.vendorId),
        eq(productHosts.productId, owner.productId),
        resellerMatches(productHosts.resellerId, owner),
        ne(productHosts.source, "external"),
        isNotNull(productHosts.verifiedAt),
        owner.mode === null
          ? isNull(productHosts.mode)
          : or(isNull(productHosts.mode), eq(productHosts.mode, owner.mode)),
      ),
    )
    .orderBy(asc(productHosts.host))
    .limit(1);
  return row?.host ?? null;
}

async function vendorSlugOf(db: Db | Tx, vendorId: string): Promise<string> {
  const [vendor] = await db.select({ slug: vendors.slug }).from(vendors).where(eq(vendors.id, vendorId));
  if (!vendor) {
    throw new Error("the vendor of the site does not exist");
  }
  return vendor.slug;
}

export async function defaultSiteBases(
  deps: Pick<BaseDeps, "config" | "now">,
  db: Db | Tx,
  owner: SiteOwner,
): Promise<SiteBases> {
  const protocol = new URL(deps.config.MARQUEKEY_PUBLIC_URL).protocol;
  const now = deps.now();
  const storeHost = (await servingDomainOf(db, owner, "store", now)) ?? (await productHostOf(db, owner));
  const portalHost = await servingDomainOf(db, owner, "portal", now);
  if (storeHost !== null && portalHost !== null) {
    return { store: `${protocol}//${storeHost}`, portal: `${protocol}//${portalHost}` };
  }
  if (storeHost !== null) {
    return { store: `${protocol}//${storeHost}`, portal: `${protocol}//${storeHost}${PORTAL_PATH}` };
  }
  const vendorSlug = await vendorSlugOf(db, owner.vendorId);
  const domain = await vendorHostDomain(db);
  const vendorHost = `${protocol}//${vendorSlug}.${domain}`;
  const fallback =
    domain === null
      ? publicSiteBases(deps, vendorSlug)
      : { store: `${vendorHost}${STORE_PATH}`, portal: `${vendorHost}${PORTAL_PATH}` };
  return { store: fallback.store, portal: portalHost === null ? fallback.portal : `${protocol}//${portalHost}` };
}

export async function portalEnabled(db: Db | Tx, owner: SiteOwner & { productId: string; mode: LiveOrTest }) {
  const [row] = await db
    .select({ portalEnabled: storeSettings.portalEnabled })
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.vendorId, owner.vendorId),
        eq(storeSettings.productId, owner.productId),
        eq(storeSettings.mode, owner.mode),
      ),
    );
  return row?.portalEnabled ?? false;
}
