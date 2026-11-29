import type { Billing, CatalogAddon, CatalogPlan, StoreCatalog } from "../infra/types.ts";

export const CUSTOM = "custom";

export interface SelectionState {
  planSlug: string | null;
  billing: Billing | null;
  instances: number | null;
  features: string[];
  units: Record<string, number>;
  support: string | null;
  offline: boolean;
}

const BILLINGS: readonly Billing[] = ["P1M", "P3M", "P6M", "P1Y", "perpetual"];

export function parseBilling(value: string | null): Billing | null {
  return BILLINGS.find((entry) => entry === value) ?? null;
}

function planOf(catalog: StoreCatalog, slug: string | null): CatalogPlan | null {
  if (slug === CUSTOM) {
    return null;
  }
  return catalog.plans.find((entry) => entry.slug === slug) ?? catalog.plans[0] ?? null;
}

function billingsOf(catalog: StoreCatalog, plan: CatalogPlan | null, state: SelectionState): Billing[] {
  const intervals = catalog.intervals.filter((entry) => plan === null || plan.prices[entry.interval] !== undefined);
  const minMonths =
    plan?.allowsOffline && state.offline
      ? (catalog.intervals.find((entry) => entry.interval === plan.offlineMinInterval)?.months ?? 0)
      : 0;
  const allowed: Billing[] = intervals.filter((entry) => entry.months >= minMonths).map((entry) => entry.interval);
  return plan?.perpetualAmount == null ? allowed : [...allowed, "perpetual"];
}

function pickBilling(allowed: Billing[], chosen: Billing | null, plan: CatalogPlan | null): Billing | null {
  if (chosen && allowed.includes(chosen)) {
    return chosen;
  }
  if (plan?.defaultInterval && allowed.includes(plan.defaultInterval)) {
    return plan.defaultInterval;
  }
  return allowed[allowed.length - 1] ?? null;
}

function addonsOf(
  catalog: StoreCatalog,
  plan: CatalogPlan | null,
  billing: Billing | null,
  enabled: Set<string>,
): CatalogAddon[] {
  const limits = new Set(plan?.limits.map((limit) => limit.code) ?? []);
  return catalog.addons.filter((addon) => {
    const price = billing === "perpetual" ? addon.unitOnce : addon.unitMonthly;
    const fits = plan === null || (addon.limitKey !== null && limits.has(addon.limitKey));
    const hasFeature = addon.requiresFeature === null || enabled.has(addon.requiresFeature);
    return addon.kind === "limit" && price !== null && fits && hasFeature;
  });
}

export function resolveSelection(catalog: StoreCatalog, state: SelectionState) {
  const plan = planOf(catalog, state.planSlug);
  const isCustom = plan === null && catalog.calculator !== null;
  const allowedBillings = billingsOf(catalog, plan, state);
  const billing = pickBilling(allowedBillings, state.billing, plan);
  const isResale = plan?.kind === "reseller";
  const instances = isResale ? 1 : Math.min(state.instances ?? plan?.defaultInstances ?? 1, catalog.instancesMax);
  const enabled = new Set(isCustom ? state.features : (plan?.features.map((feature) => feature.code) ?? []));
  const addons = isResale ? [] : addonsOf(catalog, plan, billing, enabled);
  const supportLevels = billing === "perpetual" || isResale ? [] : catalog.supportLevels;
  const included = plan?.includedSupportLevel ?? catalog.supportLevels[0]?.slug ?? null;
  const support = state.support ?? included;
  const ready = billing !== null && (plan !== null || state.features.length > 0);
  const body = ready
    ? {
        ...(plan ? { storePlanId: plan.id } : { features: state.features }),
        interval: billing,
        instances,
        addons: addons
          .filter((addon) => (state.units[addon.id] ?? 0) > 0)
          .map((addon) => ({ addonId: addon.id, units: state.units[addon.id] as number })),
        ...(support && billing !== "perpetual" && !isResale ? { supportLevel: support } : {}),
        offline: !isResale && state.offline && (plan?.allowsOffline ?? false),
      }
    : null;
  return { plan, isCustom, allowedBillings, billing, instances, addons, supportLevels, included, support, body };
}
