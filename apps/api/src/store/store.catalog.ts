import { z } from "@hono/zod-openapi";
import type { LiveOrTest } from "@marquekey/contracts/primitives";
import type { Db } from "@marquekey/db";
import { productFeatures, productLimits } from "@marquekey/db/catalog";
import { plans } from "@marquekey/db/plans";
import { products } from "@marquekey/db/products";
import { addons, planStoreTerms, storePlans, supportLevels } from "@marquekey/db/store-pricing";
import { INTERVAL_MONTHS, INTERVALS, storeSettings } from "@marquekey/db/store-settings";
import { defineMessage } from "@marquekey/i18n";
import { currencyStep } from "@marquekey/platform/money";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { activeCatalog } from "../catalog/catalog.terms.ts";
import { canSellFloating, floatingPlanIds } from "../enterprise/floating-pool/floating-pool.service.ts";
import { canSellResellerPlans } from "../enterprise/resellers/resellers.plans.ts";
import type { BaseDeps, Deps } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { servedSite, siteMode } from "../infra/host-routing.ts";
import { planTermsOf, planWithEntitlements } from "../plans/plans.service.ts";
import { enabledFeatures } from "../plans/plans.terms.ts";
import { type StoreScope, storeConfig } from "../prices/prices.scope.ts";
import { type BuyOption, buyOptionsByPlan } from "../provider-purchases/provider-purchases.service.ts";
import { hiddenReasonOf, instancesCeiling, livePrices } from "../store-plans/store-plans.service.ts";
import { discounted } from "./store.pricing.ts";
import { storeScopeOfHost } from "./store.quote.ts";

const AMOUNT = z.number().int().min(0);

export const StoreCatalogSchema = z
  .object({
    product: z.object({ slug: z.string(), name: z.string() }),
    mode: z.enum(["test", "live"]),
    currency: z.string(),
    models: z.array(z.enum(["plans", "calculator"])),
    checkoutEnabled: z.boolean(),
    providerCheckoutEnabled: z.boolean(),
    contactSalesEnabled: z.boolean(),
    trialsEnabled: z.boolean(),
    portalEnabled: z.boolean(),
    instancesMax: z.number().int(),
    intervals: z.array(
      z.object({ interval: z.enum(INTERVALS), months: z.number().int(), discountPercent: z.number().int() }),
    ),
    plans: z.array(
      z.object({
        id: z.string(),
        slug: z.string(),
        name: z.string(),
        description: z.string(),
        contactSalesOnly: z.boolean(),
        isCalculatorPreset: z.boolean(),
        features: z.array(z.object({ code: z.string(), label: z.string() })),
        limits: z.array(
          z.object({ code: z.string(), label: z.string(), unit: z.string().nullable(), value: z.number() }),
        ),
        prices: z.record(z.enum(INTERVALS), AMOUNT),
        perpetualAmount: AMOUNT.nullable(),
        perpetualIncludedInstances: z.number().int().nullable(),
        defaultInterval: z.enum(INTERVALS).nullable(),
        defaultInstances: z.number().int(),
        allowsOffline: z.boolean(),
        offlineMinInterval: z.enum(INTERVALS).nullable(),
        includedSupportLevel: z.string().nullable(),
        providerOptions: z.array(
          z.object({
            mappingId: z.string(),
            interval: z.enum(INTERVALS).nullable(),
            perpetual: z.boolean(),
            instances: z.number().int(),
          }),
        ),
      }),
    ),
    calculator: z
      .object({
        features: z.array(z.object({ code: z.string(), label: z.string(), monthlyAmount: AMOUNT })),
        allFeaturesMonthly: AMOUNT.nullable(),
      })
      .nullable(),
    addons: z.array(
      z.object({
        id: z.string(),
        kind: z.enum(["limit", "instances"]),
        limitKey: z.string().nullable(),
        label: z.string(),
        unitMonthly: AMOUNT.nullable(),
        unitOnce: AMOUNT.nullable(),
        maxUnits: z.number().int(),
        requiresFeature: z.string().nullable(),
      }),
    ),
    supportLevels: z.array(
      z.object({
        slug: z.string(),
        rank: z.number().int(),
        name: z.string(),
        channels: z.string().nullable(),
        monthlyAmount: AMOUNT,
      }),
    ),
  })
  .openapi("StoreCatalog");

export const StoreProductsSchema = z
  .object({ data: z.array(z.object({ slug: z.string(), name: z.string() })) })
  .openapi("StoreProducts");

type Labels = Record<string, string>;

function labelOf(labels: Labels, locale: string, fallback: string): string {
  return labels[locale] ?? labels[locale.split("-")[0] ?? ""] ?? labels.en ?? Object.values(labels)[0] ?? fallback;
}

async function labelsOf(db: Db, scope: StoreScope) {
  const [features, limits] = await Promise.all([
    db
      .select({ key: productFeatures.key, labels: productFeatures.labels, sellable: productFeatures.sellable })
      .from(productFeatures)
      .where(
        and(
          eq(productFeatures.vendorId, scope.vendorId),
          eq(productFeatures.productId, scope.productId),
          isNull(productFeatures.archivedAt),
        ),
      ),
    db
      .select({ key: productLimits.key, labels: productLimits.labels, unit: productLimits.unit })
      .from(productLimits)
      .where(
        and(
          eq(productLimits.vendorId, scope.vendorId),
          eq(productLimits.productId, scope.productId),
          isNull(productLimits.archivedAt),
        ),
      ),
  ]);
  return {
    features: new Map(features.map((row) => [row.key, row])),
    limits: new Map(limits.map((row) => [row.key, row])),
  };
}

type Labelled = Awaited<ReturnType<typeof labelsOf>>;
type Live = Awaited<ReturnType<typeof livePrices>>;
type Config = Awaited<ReturnType<typeof storeConfig>>;
type Catalog = Awaited<ReturnType<typeof activeCatalog>>;
type StorePlanRow = typeof storePlans.$inferSelect;
type TermsRow = typeof planStoreTerms.$inferSelect;
type Interval = (typeof INTERVALS)[number];

interface Context {
  db: Db;
  scope: StoreScope;
  locale: string;
  config: Config;
  live: Live;
  catalog: Catalog;
  labels: Labelled;
  buy: Map<string, BuyOption[]>;
  salesOnlyPlanIds: ReadonlySet<string>;
  sellsResellerPlans: boolean;
}

const featureLabel = (ctx: Context, key: string) =>
  labelOf(ctx.labels.features.get(key)?.labels ?? {}, ctx.locale, key);

async function presetContent(ctx: Context, row: StorePlanRow) {
  if (row.features !== null) {
    const sum = row.features.reduce((total, key) => total + (ctx.live.feature.get(key) ?? 0), 0);
    const cap = ctx.config.allFeaturesMonthly;
    return { monthly: cap === null ? sum : Math.min(sum, cap), featureKeys: row.features, limitValues: {} };
  }
  const entitlements = (await planWithEntitlements(ctx.db, ctx.scope, row.planId))?.entitlements ?? [];
  const terms = planTermsOf(entitlements);
  return {
    monthly: ctx.live.plan.get(row.planId)?.monthlyAmount ?? 0,
    featureKeys: [...enabledFeatures(ctx.catalog, terms)].sort(),
    limitValues: terms.limits as Record<string, number>,
  };
}

async function presetView(
  ctx: Context,
  row: StorePlanRow,
  plan: { slug: string; kind: string },
  terms: TermsRow | undefined,
  intervals: { interval: Interval; discountPercent: number }[],
) {
  const isCalculatorPreset = row.features !== null;
  const { monthly, featureKeys, limitValues } = await presetContent(ctx, row);
  const hasPrices = isCalculatorPreset || row.defaultInterval !== null;
  return {
    id: row.id,
    slug: plan.slug,
    kind: plan.kind,
    name: labelOf(row.nameLabels, ctx.locale, plan.slug),
    description: labelOf(row.descriptionLabels, ctx.locale, ""),
    contactSalesOnly: row.contactSalesOnly || ctx.salesOnlyPlanIds.has(row.planId),
    isCalculatorPreset,
    features: featureKeys.map((code) => ({ code, label: featureLabel(ctx, code) })),
    limits: Object.entries(limitValues).map(([code, value]) => ({
      code,
      label: labelOf(ctx.labels.limits.get(code)?.labels ?? {}, ctx.locale, code),
      unit: ctx.labels.limits.get(code)?.unit ?? null,
      value,
    })),
    prices: Object.fromEntries(
      hasPrices
        ? intervals.map((entry) => [
            entry.interval,
            discounted(monthly, entry.discountPercent, currencyStep(ctx.config.currency)),
          ])
        : [],
    ) as Record<Interval, number>,
    perpetualAmount: isCalculatorPreset ? null : (ctx.live.plan.get(row.planId)?.onceAmount ?? null),
    perpetualIncludedInstances: terms?.perpetualIncludedInstances ?? 1,
    defaultInterval: row.defaultInterval,
    defaultInstances: row.defaultInstances,
    allowsOffline: terms?.allowsOffline ?? false,
    offlineMinInterval: terms?.offlineMinInterval ?? null,
    includedSupportLevel: ctx.scope.resellerId ? null : (terms?.includedSupportLevel ?? null),
    providerOptions: (ctx.buy.get(row.planId) ?? []).map(({ mappingId, interval, perpetual, instances }) => ({
      mappingId,
      interval,
      perpetual,
      instances,
    })),
  };
}

async function presetViews(ctx: Context, intervals: { interval: Interval; discountPercent: number }[]) {
  const { db, scope } = ctx;
  const rows = await db
    .select()
    .from(storePlans)
    .where(
      and(
        eq(storePlans.vendorId, scope.vendorId),
        eq(storePlans.productId, scope.productId),
        eq(storePlans.mode, scope.mode),
        eq(storePlans.isPublished, true),
      ),
    )
    .orderBy(asc(storePlans.sortOrder), asc(storePlans.createdAt), asc(storePlans.id));
  if (rows.length === 0) {
    return [];
  }
  const termRows = await db
    .select()
    .from(planStoreTerms)
    .where(
      and(
        eq(planStoreTerms.vendorId, scope.vendorId),
        eq(planStoreTerms.productId, scope.productId),
        eq(planStoreTerms.mode, scope.mode),
      ),
    );
  const planRows = await db
    .select({ id: plans.id, slug: plans.slug, kind: plans.kind, archivedAt: plans.archivedAt })
    .from(plans)
    .where(
      and(
        eq(plans.vendorId, scope.vendorId),
        eq(plans.productId, scope.productId),
        eq(plans.mode, scope.mode),
        scope.resellerId ? eq(plans.resellerId, scope.resellerId) : isNull(plans.resellerId),
        inArray(plans.id, [...new Set(rows.map((row) => row.planId))]),
      ),
    );
  const termsOf = new Map(termRows.map((row) => [row.planId, row]));
  const planOf = new Map(planRows.map((row) => [row.id, row]));
  const shown = [];
  for (const row of rows) {
    const plan = planOf.get(row.planId);
    const isShown =
      plan !== undefined &&
      (plan.kind !== "reseller" || ctx.sellsResellerPlans) &&
      hiddenReasonOf(row, plan.archivedAt !== null, ctx.config, ctx.live) === null;
    if (isShown) {
      shown.push(await presetView(ctx, row, plan, termsOf.get(row.planId), intervals));
    }
  }
  return shown;
}

async function addonViews(ctx: Pick<Context, "db" | "scope" | "locale" | "labels">) {
  const { scope } = ctx;
  if (scope.resellerId) {
    return [];
  }
  const rows = await ctx.db
    .select()
    .from(addons)
    .where(
      and(
        eq(addons.vendorId, scope.vendorId),
        eq(addons.productId, scope.productId),
        eq(addons.mode, scope.mode),
        isNull(addons.archivedAt),
        inArray(addons.kind, ["limit", "instances"]),
      ),
    )
    .orderBy(asc(addons.createdAt), asc(addons.id));
  return rows.flatMap((row) =>
    row.kind === "limit" || row.kind === "instances"
      ? [
          {
            id: row.id,
            kind: row.kind,
            limitKey: row.limitKey,
            label:
              row.limitKey === null
                ? ""
                : labelOf(ctx.labels.limits.get(row.limitKey)?.labels ?? {}, ctx.locale, row.limitKey),
            unitMonthly: row.unitMonthly,
            unitOnce: row.unitOnce,
            maxUnits: row.maxUnits,
            requiresFeature: row.requiresFeature,
          },
        ]
      : [],
  );
}

function channelsOf(content: Record<string, unknown>, locale: string) {
  const text = content[locale] ?? content.en;
  const channels = typeof text === "object" && text !== null ? (text as { channels?: unknown }).channels : null;
  return typeof channels === "string" ? channels : null;
}

async function supportViews(ctx: Pick<Context, "db" | "scope" | "locale">) {
  const { scope } = ctx;
  const rows = await ctx.db
    .select()
    .from(supportLevels)
    .where(
      and(
        eq(supportLevels.vendorId, scope.vendorId),
        eq(supportLevels.productId, scope.productId),
        eq(supportLevels.mode, scope.mode),
        isNull(supportLevels.archivedAt),
      ),
    )
    .orderBy(asc(supportLevels.rank));
  return rows
    .filter((row) => row.rank === 0 || (row.monthlyAmount !== null && !scope.resellerId))
    .map((row) => ({
      slug: row.key,
      rank: row.rank,
      name: labelOf(row.labels, ctx.locale, row.key),
      channels: channelsOf(row.content, ctx.locale),
      monthlyAmount: row.rank === 0 ? 0 : (row.monthlyAmount as number),
    }));
}

function calculatorView(ctx: Context) {
  if (!ctx.config.pricingModels.includes("calculator") || ctx.scope.resellerId) {
    return null;
  }
  const features = [...ctx.catalog.features]
    .filter(([key, feature]) => feature.sellable && ctx.live.feature.has(key))
    .map(([code]) => ({
      code,
      label: featureLabel(ctx, code),
      monthlyAmount: ctx.live.feature.get(code) as number,
    }));
  return { features, allFeaturesMonthly: ctx.config.allFeaturesMonthly };
}

async function salesOnlyPlanIds(deps: Deps, scope: StoreScope): Promise<ReadonlySet<string>> {
  const floating = await floatingPlanIds(deps.db, scope);
  return floating.size > 0 && !(await canSellFloating(deps, scope.vendorId)) ? floating : new Set();
}

export async function storeCatalog(
  deps: Deps,
  hostname: string,
  slug: string,
  requested: LiveOrTest | undefined,
  locale: string,
) {
  const scope = await storeScopeOfHost(deps, hostname, slug, requested);
  const { db } = deps;
  const [product] = await db
    .select({ slug: products.slug, name: products.name })
    .from(products)
    .where(and(eq(products.vendorId, scope.vendorId), eq(products.id, scope.productId)));
  const [switches] = await db
    .select()
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.vendorId, scope.vendorId),
        eq(storeSettings.productId, scope.productId),
        eq(storeSettings.mode, scope.mode),
      ),
    );
  if (!product || !switches) {
    throw new AppError("not_found", defineMessage("store not found"));
  }
  const ctx: Context = {
    db,
    scope,
    locale,
    config: await storeConfig(db, scope),
    live: await livePrices(db, scope),
    catalog: await activeCatalog(db, scope),
    labels: await labelsOf(db, scope),
    buy: switches.checkoutEnabled ? new Map() : await buyOptionsByPlan(db, scope),
    salesOnlyPlanIds: await salesOnlyPlanIds(deps, scope),
    sellsResellerPlans: !scope.resellerId && (await canSellResellerPlans(deps, scope.vendorId)),
  };
  const intervals = ctx.config.intervals.filter((entry) => entry.enabled);
  const shownPlans = await presetViews(ctx, intervals);
  return {
    product,
    mode: scope.mode as LiveOrTest,
    currency: ctx.config.currency,
    models: ctx.config.pricingModels.filter((model) => !scope.resellerId || model !== "calculator"),
    checkoutEnabled: switches.checkoutEnabled,
    providerCheckoutEnabled: shownPlans.some((plan) => plan.providerOptions.length > 0),
    contactSalesEnabled: switches.contactSalesEnabled,
    trialsEnabled: switches.trialsEnabled && !scope.resellerId,
    portalEnabled: switches.portalEnabled,
    instancesMax: ctx.config.instancesMax ?? 1000,
    intervals: intervals.map((entry) => ({
      interval: entry.interval,
      months: INTERVAL_MONTHS[entry.interval],
      discountPercent: entry.discountPercent,
    })),
    plans: shownPlans,
    calculator: calculatorView(ctx),
    addons: await addonViews(ctx),
    supportLevels: await supportViews(ctx),
  };
}

export async function limitAddonViews(db: Db, scope: StoreScope, locale: string) {
  const views = await addonViews({ db, scope, locale, labels: await labelsOf(db, scope) });
  return views.filter((view) => view.kind === "limit");
}

export async function storeChangeOptions(db: Db, scope: StoreScope, locale: string) {
  const config = await storeConfig(db, scope);
  return {
    currency: config.currency,
    instancesMax: await instancesCeiling(db, scope.vendorId, config),
    intervals: config.intervals
      .filter((entry) => entry.enabled)
      .map((entry) => ({
        interval: entry.interval,
        months: INTERVAL_MONTHS[entry.interval],
        discountPercent: entry.discountPercent,
      })),
    supportLevels: await supportViews({ db, scope, locale }),
  };
}

export async function storeProducts(deps: BaseDeps, hostname: string, requested: LiveOrTest | undefined) {
  const host = await servedSite(deps, hostname, "store");
  if (!host) {
    throw new AppError("not_found", defineMessage("store not found"));
  }
  const mode = siteMode(host, requested);
  const rows = await deps.db
    .select({ slug: products.slug, name: products.name })
    .from(products)
    .innerJoin(
      storeSettings,
      and(
        eq(storeSettings.vendorId, products.vendorId),
        eq(storeSettings.productId, products.id),
        eq(storeSettings.mode, mode),
        eq(storeSettings.storeEnabled, true),
      ),
    )
    .where(
      and(
        eq(products.vendorId, host.vendorId),
        host.productId === null ? undefined : eq(products.id, host.productId),
        isNull(products.archivedAt),
      ),
    )
    .orderBy(asc(products.name), asc(products.id));
  return { data: rows };
}
