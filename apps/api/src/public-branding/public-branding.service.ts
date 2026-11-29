import type { LiveOrTest } from "@marquekey/contracts/primitives";
import { BRANDING_V1, type BrandingV1, brandingV1Schema } from "@marquekey/contracts/public";
import { brandRowFor, brandSelector, resolveBrand } from "../brand/brand.service.ts";
import type { Deps } from "../infra/context.ts";
import { linksOfScope, publicScopeOf } from "../links/links.service.ts";
import { SDK_TEXT_KEYS } from "../text-overrides/text-overrides.keys.ts";
import { resolveTexts } from "../text-overrides/text-overrides.resolve.ts";

export async function publicBranding(
  deps: Deps,
  origin: string,
  hostname: string,
  slug: string,
  requested: LiveOrTest | undefined,
  locale: string | undefined,
): Promise<BrandingV1> {
  const scope = await publicScopeOf(deps, hostname, slug, requested, { byProductId: true });
  const { site, product } = scope;
  const chosen = locale ?? product.defaultLocale;
  const selector = await brandSelector(deps, site.vendorId, {
    resellerId: site.resellerId,
    brandId: site.brandId,
    productId: product.id,
    locale: chosen,
  });
  const [brand, links, texts, base] = await Promise.all([
    resolveBrand(scope.deps.db, site.vendorId, selector),
    linksOfScope(new URL(origin).host, scope),
    resolveTexts(
      scope.deps.db,
      { vendorId: site.vendorId, productId: product.id, locale: chosen, defaultLocale: product.defaultLocale },
      SDK_TEXT_KEYS,
    ),
    selector.multiple && site.resellerId === null
      ? brandRowFor(scope.deps.db, site.vendorId, { multiple: false })
      : null,
  ]);
  const choice = base && brand.id !== null && base.id !== brand.id ? `?brand=${brand.id}` : "";
  const asset = (kind: keyof typeof brand.assets, path: string) =>
    brand.assets[kind] ? `${origin}/brand/assets/${path}${choice}` : null;
  const logoLight = asset("logo_light", "logo-light");
  const palette = (scheme: "light" | "dark") => brand.colors[scheme];
  return brandingV1Schema.parse({
    schema: BRANDING_V1,
    locale: chosen,
    name: brand.name || product.name,
    colors: { light: palette("light"), dark: palette("dark") },
    logos: {
      light: logoLight,
      dark: asset("logo_dark", "logo-dark") ?? logoLight,
      favicon: asset("favicon", "favicon"),
    },
    links: {
      storeUrl: links.storeUrl,
      portalUrl: links.portalUrl,
      supportUrl: links.supportUrl,
      salesContactUrl: links.salesContactUrl,
    },
    texts,
  });
}
