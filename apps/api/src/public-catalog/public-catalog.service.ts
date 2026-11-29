import type { LiveOrTest } from "@marquekey/contracts/primitives";
import { CATALOG_V1, type CatalogV1, catalogV1Schema, storeUrls } from "@marquekey/contracts/public";
import { defineMessage, type Locale } from "@marquekey/i18n";
import type { Deps } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { servedSite } from "../infra/host-routing.ts";
import { translate } from "../infra/i18n.ts";
import { siteBases } from "../links/links.urls.ts";
import { storeCatalog } from "../store/store.catalog.ts";

type Store = Awaited<ReturnType<typeof storeCatalog>>;

const INSTANCES_LABEL = defineMessage("Extra instances");

function plansOf(store: Store, buyUrl: (plan: string) => string): CatalogV1["plans"] {
  return store.plans.map((plan) => {
    const hidesPrice = plan.contactSalesOnly;
    const isPriced = Object.keys(plan.prices).length > 0 || plan.perpetualAmount !== null;
    return {
      slug: plan.slug,
      name: plan.name,
      description: plan.description === "" ? null : plan.description,
      features: plan.features.map((feature) => ({ key: feature.code, label: feature.label })),
      limits: plan.limits.map((limit) => ({ key: limit.code, label: limit.label, value: limit.value })),
      prices: Object.fromEntries(
        store.intervals.map((entry) => [entry.interval, hidesPrice ? null : (plan.prices[entry.interval] ?? null)]),
      ),
      oncePrice: hidesPrice ? null : plan.perpetualAmount,
      includedSupportLevel: plan.includedSupportLevel,
      contactSalesOnly: plan.contactSalesOnly,
      buyUrl: store.checkoutEnabled && !hidesPrice && isPriced ? buyUrl(plan.slug) : null,
    };
  });
}

export async function publicCatalog(
  deps: Deps,
  host: string,
  hostname: string,
  slug: string,
  requested: LiveOrTest | undefined,
  locale: Locale,
): Promise<CatalogV1> {
  const store = await storeCatalog(deps, hostname, slug, requested, locale);
  const site = await servedSite(deps, hostname, "store");
  if (!site) {
    throw new AppError("not_found", defineMessage("store not found"));
  }
  const bases = await siteBases(deps, site, host);
  const urls = storeUrls(bases.store, store.product.slug, store.mode);
  return catalogV1Schema.parse({
    schema: CATALOG_V1,
    product: store.product,
    currency: store.currency,
    intervals: store.intervals.map((entry) => ({
      key: entry.interval,
      months: entry.months,
      discountPercent: entry.discountPercent,
    })),
    plans: plansOf(store, (plan) => urls.buy({ plan })),
    addons: store.addons.map((addon) => ({
      id: addon.id,
      kind: addon.kind,
      label: addon.label === "" ? translate(locale, INSTANCES_LABEL) : addon.label,
      limitKey: addon.limitKey,
      unitMonthly: addon.unitMonthly,
      unitOnce: addon.unitOnce,
      maxUnits: addon.maxUnits,
      requiresFeature: addon.requiresFeature,
    })),
    supportLevels: store.supportLevels.map((level) => ({
      key: level.slug,
      rank: level.rank,
      name: level.name,
      channels: level.channels === null ? [] : [level.channels],
      responseTime: null,
      includes: [],
      monthlyAmount: level.rank === 0 ? 0 : level.monthlyAmount,
    })),
  });
}
