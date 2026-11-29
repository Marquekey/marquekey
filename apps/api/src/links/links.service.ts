import type { LiveOrTest } from "@marquekey/contracts/primitives";
import { PUBLIC_LINKS_V1, type PublicLinksV1, publicLinksV1Schema, storeUrls } from "@marquekey/contracts/public";
import { products } from "@marquekey/db/products";
import { storeSettings } from "@marquekey/db/store-settings";
import { vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, isNull, ne } from "drizzle-orm";
import { brandSelector, resolveBrand } from "../brand/brand.service.ts";
import { activeCatalog, sellableCodes } from "../catalog/catalog.terms.ts";
import type { BaseDeps, Deps } from "../infra/context.ts";
import { withVendor } from "../infra/db.ts";
import { AppError } from "../infra/errors.ts";
import { type ServedSite, servedSite, siteMode } from "../infra/host-routing.ts";
import { productOfSite, vendorOfProduct } from "../infra/products.ts";
import { providerBuyUrl } from "../provider-purchases/provider-purchases.service.ts";
import { livePrices } from "../store-plans/store-plans.service.ts";
import { siteBases } from "./links.urls.ts";

async function siteOfProductId(deps: BaseDeps, hostname: string, ref: string | undefined): Promise<ServedSite | null> {
  if (ref === undefined || hostname !== new URL(deps.config.MARQUEKEY_PUBLIC_URL).hostname) {
    return null;
  }
  const vendorId = await vendorOfProduct(deps.db, ref);
  if (vendorId === null) {
    return null;
  }
  const [row] = await (await withVendor(deps, vendorId)).db
    .select({ vendorId: products.vendorId, productId: products.id, vendorSlug: vendors.slug })
    .from(products)
    .innerJoin(vendors, eq(vendors.id, products.vendorId))
    .where(and(eq(products.id, ref), isNull(products.archivedAt), ne(vendors.status, "deleted")));
  if (!row) {
    return null;
  }
  return {
    vendorId: row.vendorId,
    resellerId: null,
    productId: row.productId,
    mode: null,
    brandId: null,
    servesStore: true,
    portalPath: null,
    publicSlug: row.vendorSlug,
  };
}

export async function publicScopeOf<D extends BaseDeps>(
  deps: D,
  hostname: string,
  ref: string | undefined,
  requested: LiveOrTest | undefined,
  options: { byProductId?: boolean } = {},
) {
  const site =
    (await servedSite(deps, hostname)) ??
    (options.byProductId === true ? await siteOfProductId(deps, hostname, ref) : null);
  if (!site) {
    throw new AppError("not_found", defineMessage("store not found"));
  }
  const scoped = await withVendor(deps, site.vendorId);
  const product = await productOfSite(scoped.db, site, ref);
  const mode = siteMode(site, requested);
  const [settings] = await scoped.db
    .select()
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.vendorId, site.vendorId),
        eq(storeSettings.productId, product.id),
        eq(storeSettings.mode, mode),
      ),
    );
  if (!settings) {
    throw new AppError("not_found", defineMessage("store not found"));
  }
  return { deps: scoped, site, product, mode, settings };
}

export async function publicLinks(
  deps: Deps,
  host: string,
  hostname: string,
  ref: string | undefined,
  requested: LiveOrTest | undefined,
): Promise<PublicLinksV1> {
  return linksOfScope(host, await publicScopeOf(deps, hostname, ref, requested, { byProductId: true }));
}

export async function linksOfScope(
  host: string,
  { deps, site, product, mode, settings }: Awaited<ReturnType<typeof publicScopeOf<Deps>>>,
): Promise<PublicLinksV1> {
  const bases = await siteBases(deps, site, host);
  const store = storeUrls(bases.store, product.slug, mode);
  const portal = storeUrls(bases.portal, product.slug, mode);
  const isSold = settings.storeEnabled;
  const canBuy = isSold && settings.checkoutEnabled;
  const isVendorSite = site.resellerId === null;
  const offersTrials = isSold && settings.trialsEnabled && isVendorSite;
  const scope = { vendorId: site.vendorId, productId: product.id, mode };
  const providerUrl = isSold && !settings.checkoutEnabled && isVendorSite ? await providerBuyUrl(deps.db, scope) : null;
  const upgradeUrls: Record<string, string> = {};
  if (canBuy && isVendorSite && settings.pricingModels.includes("calculator")) {
    const [live, catalog] = await Promise.all([livePrices(deps.db, scope), activeCatalog(deps.db, scope)]);
    for (const key of sellableCodes(catalog).sort()) {
      if (live.feature.has(key)) {
        upgradeUrls[key] = store.buy({ feature: key });
      }
    }
  }
  const days = offersTrials ? settings.trial.days : null;
  const brand = await resolveBrand(
    deps.db,
    site.vendorId,
    await brandSelector(deps, site.vendorId, {
      resellerId: site.resellerId,
      brandId: site.brandId,
      productId: product.id,
    }),
  );
  return publicLinksV1Schema.parse({
    schema: PUBLIC_LINKS_V1,
    storeUrl: isSold ? store.plans : null,
    portalUrl: settings.portalEnabled ? portal.plans : null,
    buyUrl: canBuy ? store.buy() : providerUrl,
    trialUrl: offersTrials ? `${store.plans}/trial` : null,
    salesContactUrl: settings.contactSalesEnabled ? `${store.plans}/contact` : null,
    supportUrl: brand.supportUrl,
    trialDays: typeof days === "number" && days > 0 ? days : null,
    upgradeUrls,
  });
}
