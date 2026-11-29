import type { LiveOrTest } from "@marquekey/contracts/primitives";
import type { Db, Tx } from "@marquekey/db";
import { products } from "@marquekey/db/products";
import { addons, planStoreTerms, storePlans, supportLevels } from "@marquekey/db/store-pricing";
import { type Interval, storeSettings } from "@marquekey/db/store-settings";
import { defineMessage } from "@marquekey/i18n";
import { currencyStep } from "@marquekey/platform/money";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { activeCatalog } from "../catalog/catalog.terms.ts";
import type { BaseDeps, Principal } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { servedSite, siteMode } from "../infra/host-routing.ts";
import { ownedProduct } from "../infra/products.ts";
import { planTermsOf, planWithEntitlements } from "../plans/plans.service.ts";
import { assertWithinCeilings, enabledFeatures } from "../plans/plans.terms.ts";
import { type StoreScope, storeConfig } from "../prices/prices.scope.ts";
import { hiddenReasonOf, instancesCeiling, livePrices } from "../store-plans/store-plans.service.ts";
import {
  type LimitAddonLine,
  type PricingSettings,
  pricePerpetual,
  priceSubscription,
  priceSupportYearly,
  type SubscriptionBase,
} from "./store.pricing.ts";

export interface QuoteInput {
  storePlanId?: string | undefined;
  features?: string[] | undefined;
  interval: Interval | "perpetual";
  instances: number;
  addons: { addonId: string; units: number }[];
  supportLevel?: string | undefined;
  offline: boolean;
}

const notSold = () => new AppError("not_sold_in_store", defineMessage("this plan or feature is not sold in the store"));

export async function storeScopeOfHost(
  deps: BaseDeps,
  hostname: string,
  slug: string,
  requested?: LiveOrTest,
): Promise<StoreScope> {
  const host = await servedSite(deps, hostname, "store");
  if (!host) {
    throw new AppError("not_found", defineMessage("store not found"));
  }
  const [product] = await deps.db
    .select({ id: products.id, archivedAt: products.archivedAt })
    .from(products)
    .where(
      and(
        eq(products.vendorId, host.vendorId),
        eq(products.slug, slug),
        host.productId === null ? undefined : eq(products.id, host.productId),
      ),
    );
  if (!product || product.archivedAt !== null) {
    throw new AppError("not_found", defineMessage("store not found"));
  }
  const scope = {
    vendorId: host.vendorId,
    productId: product.id,
    mode: siteMode(host, requested),
    resellerId: host.resellerId,
  };
  const [settings] = await deps.db
    .select({ storeEnabled: storeSettings.storeEnabled })
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.vendorId, scope.vendorId),
        eq(storeSettings.productId, scope.productId),
        eq(storeSettings.mode, scope.mode),
      ),
    );
  if (!settings?.storeEnabled) {
    throw new AppError("store_disabled", defineMessage("the store is not available"));
  }
  return scope;
}

export async function storeScopeOfPrincipal(
  deps: BaseDeps,
  principal: Principal,
  productId: string,
): Promise<StoreScope> {
  const product = await ownedProduct(deps.db, principal, productId);
  return { vendorId: product.vendorId, productId: product.id, mode: principal.mode };
}

async function resolveBase(db: Db | Tx, scope: StoreScope, input: QuoteInput) {
  const config = await storeConfig(db, scope);
  const isPerpetual = input.interval === "perpetual";
  if ((input.storePlanId === undefined) === (input.features === undefined)) {
    throw new AppError("invalid_terms", defineMessage("choose a store plan or a list of features"));
  }
  const live = await livePrices(db, scope);
  if (input.storePlanId === undefined) {
    if (!config.pricingModels.includes("calculator") || scope.resellerId) {
      throw notSold();
    }
    if (isPerpetual) {
      throw new AppError("invalid_terms", defineMessage("a perpetual license is sold as a store plan"));
    }
    const features = input.features as string[];
    const catalog = await activeCatalog(db, scope);
    const unsold = features.find((feature) => !catalog.features.get(feature)?.sellable);
    if (unsold !== undefined) {
      throw new AppError("invalid_terms", defineMessage("feature {feature} is not offered"), { feature: unsold });
    }
    return {
      config,
      live,
      planId: null,
      base: { model: "calculator", features } satisfies SubscriptionBase,
      features: new Set(features),
      limits: {} as Record<string, number>,
      onceAmount: null,
    };
  }
  const [row] = await db
    .select()
    .from(storePlans)
    .where(
      and(
        eq(storePlans.vendorId, scope.vendorId),
        eq(storePlans.productId, scope.productId),
        eq(storePlans.mode, scope.mode),
        eq(storePlans.id, input.storePlanId),
      ),
    );
  const plan = row ? await planWithEntitlements(db, scope, row.planId) : null;
  if (!row || !plan || (scope.resellerId !== undefined && plan.plan.resellerId !== scope.resellerId)) {
    throw new AppError("not_found", defineMessage("store plan not found"));
  }
  if (row.contactSalesOnly || hiddenReasonOf(row, plan.plan.archivedAt !== null, config, live) !== null) {
    throw notSold();
  }
  if (row.features !== null) {
    if (isPerpetual) {
      throw new AppError("invalid_terms", defineMessage("this plan is not offered as a perpetual license"));
    }
    return {
      config,
      live,
      planId: row.planId,
      base: { model: "calculator", features: row.features } satisfies SubscriptionBase,
      features: new Set(row.features),
      limits: {} as Record<string, number>,
      onceAmount: null,
    };
  }
  const price = live.plan.get(row.planId);
  const terms = planTermsOf(plan.entitlements);
  const catalog = await activeCatalog(db, scope);
  if (isPerpetual && price?.onceAmount == null) {
    throw new AppError("invalid_terms", defineMessage("this plan is not offered as a perpetual license"));
  }
  return {
    config,
    live,
    planId: row.planId,
    base: { model: "plans", monthlyAmount: price?.monthlyAmount ?? 0 } satisfies SubscriptionBase,
    features: enabledFeatures(catalog, terms),
    limits: terms.limits,
    onceAmount: price?.onceAmount ?? null,
  };
}

async function pricingSettingsOf(
  db: Db | Tx,
  scope: StoreScope,
  config: Awaited<ReturnType<typeof storeConfig>>,
): Promise<PricingSettings> {
  const levels = await db
    .select()
    .from(supportLevels)
    .where(
      and(
        eq(supportLevels.vendorId, scope.vendorId),
        eq(supportLevels.productId, scope.productId),
        eq(supportLevels.mode, scope.mode),
        isNull(supportLevels.archivedAt),
      ),
    );
  const offered = scope.resellerId ? levels.filter((level) => level.rank === 0) : levels;
  return {
    allFeaturesMonthly: config.allFeaturesMonthly,
    discountPercent: Object.fromEntries(
      config.intervals.filter((entry) => entry.enabled).map((entry) => [entry.interval, entry.discountPercent]),
    ),
    instancesMax: await instancesCeiling(db, scope.vendorId, config),
    step: currencyStep(config.currency),
    support: offered.map((level) => ({ key: level.key, rank: level.rank, monthlyAmount: level.monthlyAmount })),
  };
}

export async function quoteSupport(db: Db | Tx, scope: StoreScope, planId: string, supportLevel: string) {
  const config = await storeConfig(db, scope);
  const [terms] = await db
    .select({ includedSupportLevel: planStoreTerms.includedSupportLevel })
    .from(planStoreTerms)
    .where(
      and(
        eq(planStoreTerms.vendorId, scope.vendorId),
        eq(planStoreTerms.productId, scope.productId),
        eq(planStoreTerms.mode, scope.mode),
        eq(planStoreTerms.planId, planId),
      ),
    );
  const priced = priceSupportYearly(await pricingSettingsOf(db, scope, config), {
    supportLevel,
    includedSupportLevel: scope.resellerId ? null : (terms?.includedSupportLevel ?? null),
  });
  return { currency: config.currency, model: "plans" as const, storePlanId: null, interval: "P1Y" as const, ...priced };
}

export async function supportRanks(db: Db | Tx, scope: StoreScope): Promise<Map<string, number>> {
  const rows = await db
    .select({ key: supportLevels.key, rank: supportLevels.rank })
    .from(supportLevels)
    .where(
      and(
        eq(supportLevels.vendorId, scope.vendorId),
        eq(supportLevels.productId, scope.productId),
        eq(supportLevels.mode, scope.mode),
      ),
    );
  return new Map(rows.map((row) => [row.key, row.rank]));
}

function assertAddonsOffered(scope: StoreScope, ids: string[]) {
  if (scope.resellerId && ids.length > 0) {
    throw new AppError("invalid_addon", defineMessage("this add-on is not offered for this selection"));
  }
}

export async function instancesAddonOf(db: Db | Tx, scope: StoreScope, isPerpetual: boolean) {
  if (!isPerpetual || scope.resellerId) {
    return null;
  }
  const [row] = await db
    .select()
    .from(addons)
    .where(
      and(
        eq(addons.vendorId, scope.vendorId),
        eq(addons.productId, scope.productId),
        eq(addons.mode, scope.mode),
        eq(addons.kind, "instances"),
        isNull(addons.archivedAt),
      ),
    )
    .orderBy(asc(addons.createdAt), asc(addons.id))
    .limit(1);
  return row ?? null;
}

export async function quote(db: Db | Tx, scope: StoreScope, input: QuoteInput) {
  const resolved = await resolveBase(db, scope, input);
  const { config, live } = resolved;
  const isPerpetual = input.interval === "perpetual";
  const [terms] =
    resolved.planId === null
      ? []
      : await db
          .select()
          .from(planStoreTerms)
          .where(
            and(
              eq(planStoreTerms.vendorId, scope.vendorId),
              eq(planStoreTerms.productId, scope.productId),
              eq(planStoreTerms.mode, scope.mode),
              eq(planStoreTerms.planId, resolved.planId),
            ),
          );
  if (input.offline && !terms?.allowsOffline) {
    throw new AppError("invalid_terms", defineMessage("this plan is not sold for instances without network access"));
  }
  const ids = input.addons.map((line) => line.addonId);
  assertAddonsOffered(scope, ids);
  const rows =
    ids.length === 0
      ? []
      : await db
          .select()
          .from(addons)
          .where(
            and(
              eq(addons.vendorId, scope.vendorId),
              eq(addons.productId, scope.productId),
              eq(addons.mode, scope.mode),
              isNull(addons.archivedAt),
              inArray(addons.id, ids),
            ),
          );
  const byId = new Map(rows.map((row) => [row.id, row]));
  if (new Set(ids).size !== ids.length || rows.some((row) => row.kind !== "limit")) {
    throw new AppError("invalid_addon", defineMessage("this add-on is not offered for this selection"));
  }
  const lines = input.addons.map((line): LimitAddonLine & { limitKey: string } => {
    const row = byId.get(line.addonId);
    if (!row) {
      throw new AppError("invalid_addon", defineMessage("this add-on is not offered for this selection"));
    }
    const limitKey = row.limitKey as string;
    const hasLimit = resolved.base.model === "calculator" || limitKey in resolved.limits;
    return {
      limitKey,
      unitMonthly: row.unitMonthly,
      unitOnce: row.unitOnce,
      maxUnits: row.maxUnits,
      units: line.units,
      eligible: hasLimit && (row.requiresFeature === null || resolved.features.has(row.requiresFeature)),
    };
  });
  const instancesAddon = await instancesAddonOf(db, scope, isPerpetual);
  const settings = await pricingSettingsOf(db, scope, config);
  const view = { currency: config.currency, model: resolved.base.model, storePlanId: input.storePlanId ?? null };
  const limits = { ...resolved.limits };
  for (const line of lines) {
    limits[line.limitKey] = (limits[line.limitKey] ?? 0) + line.units;
  }
  let result:
    | ({ interval: Interval } & ReturnType<typeof priceSubscription>)
    | ({ includedInstances: number } & ReturnType<typeof pricePerpetual>);
  if (input.interval === "perpetual") {
    if (input.supportLevel !== undefined) {
      throw new AppError("invalid_addon", defineMessage("support is not sold with a perpetual license"));
    }
    result = {
      includedInstances: terms?.perpetualIncludedInstances ?? 1,
      ...pricePerpetual(settings, {
        onceAmount: resolved.onceAmount as number,
        instances: input.instances,
        includedInstances: terms?.perpetualIncludedInstances ?? 1,
        instancesAddon: instancesAddon && { unitOnce: instancesAddon.unitOnce, maxUnits: instancesAddon.maxUnits },
        addons: lines,
      }),
    };
  } else {
    result = {
      interval: input.interval,
      ...priceSubscription(settings, {
        base: resolved.base,
        featurePrices: live.feature,
        interval: input.interval,
        instances: input.instances,
        addons: lines,
        supportLevel: input.supportLevel ?? null,
        includedSupportLevel: scope.resellerId ? null : (terms?.includedSupportLevel ?? null),
        offline: input.offline ? { minInterval: terms?.offlineMinInterval ?? null } : null,
      }),
    };
  }
  await assertWithinCeilings(db, scope, {
    features: [...resolved.features],
    limits,
    maxActivations: input.instances,
  });
  return { ...view, ...result };
}
