import type { BaseDeps } from "../infra/context.ts";
import { type ServedSite, vendorHostDomain } from "../infra/host-routing.ts";
import { defaultSiteBases, publicSiteBases, type SiteBases } from "../infra/site-urls.ts";

export async function siteBases(deps: BaseDeps, site: ServedSite, requestHost: string): Promise<SiteBases> {
  if (site.publicSlug !== undefined) {
    const hasVendorHosts = (await vendorHostDomain(deps.db)) !== null;
    return hasVendorHosts ? defaultSiteBases(deps, deps.db, site) : publicSiteBases(deps, site.publicSlug);
  }
  const requestBase = `${new URL(deps.config.MARQUEKEY_PUBLIC_URL).protocol}//${requestHost}`;
  const storeHere = `${requestBase}${site.storePath ?? ""}`;
  const portalHere = site.portalPath === null ? null : `${requestBase}${site.portalPath}`;
  if (site.servesStore && portalHere !== null) {
    return { store: storeHere, portal: portalHere };
  }
  const defaults = await defaultSiteBases(deps, deps.db, site);
  return {
    store: site.servesStore ? storeHere : defaults.store,
    portal: portalHere ?? defaults.portal,
  };
}
