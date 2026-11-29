import { INTERVAL_MONTHS, type Interval } from "@marquekey/db/store-settings";
import { defineMessage } from "@marquekey/i18n";
import { AppError } from "../infra/errors.ts";

interface SupportOffer {
  key: string;
  rank: number;
  monthlyAmount: number | null;
}

export interface PricingSettings {
  allFeaturesMonthly: number | null;
  discountPercent: Partial<Record<Interval, number>>;
  instancesMax: number;
  step?: number;
  support: readonly SupportOffer[];
}

export interface LimitAddonLine {
  unitMonthly: number | null;
  unitOnce: number | null;
  maxUnits: number;
  units: number;
  eligible: boolean;
}

interface InstancesAddon {
  unitOnce: number | null;
  maxUnits: number;
}

export type SubscriptionBase = { model: "plans"; monthlyAmount: number } | { model: "calculator"; features: string[] };

export interface SubscriptionSelection {
  base: SubscriptionBase;
  featurePrices: ReadonlyMap<string, number>;
  interval: Interval;
  instances: number;
  addons: readonly LimitAddonLine[];
  supportLevel: string | null;
  includedSupportLevel: string | null;
  offline: { minInterval: Interval | null } | null;
}

export interface PerpetualSelection {
  onceAmount: number;
  instances: number;
  includedInstances: number;
  instancesAddon: InstancesAddon | null;
  addons: readonly LimitAddonLine[];
}

export function discounted(amount: number, percent: number, step = 1) {
  const stepped = BigInt(step);
  const cents = (BigInt(amount) * BigInt(100 - percent) * 2n + 100n) / 200n;
  return safe(Number(((cents * 2n + stepped) / (stepped * 2n)) * stepped));
}

function safe(value: number) {
  if (!Number.isSafeInteger(value)) {
    throw new AppError("invalid_quantity", defineMessage("the total is too large to charge"));
  }
  return value;
}

function assertInstances(instances: number, min: number, max: number) {
  if (!Number.isInteger(instances) || instances < min || instances > max) {
    throw new AppError("invalid_quantity", defineMessage("instances go from {min} to {max}"), { min, max });
  }
}

function assertUnits(line: LimitAddonLine, price: number | null) {
  if (!line.eligible || price === null) {
    throw new AppError("invalid_addon", defineMessage("this add-on is not offered for this selection"));
  }
  if (!Number.isInteger(line.units) || line.units < 1 || line.units > line.maxUnits) {
    throw new AppError("invalid_addon", defineMessage("add-on units go from 1 to {maxUnits}"), {
      maxUnits: line.maxUnits,
    });
  }
  return price;
}

function levelOf(settings: PricingSettings, key: string) {
  const level = settings.support.find((offer) => offer.key === key);
  if (!level) {
    throw new AppError("invalid_addon", defineMessage("the {level} support level is not offered"), { level: key });
  }
  return level;
}

function supportDifference(
  settings: PricingSettings,
  chosen: string | null,
  included: string | null,
): { monthlyDifference: number; level: string | null } {
  const floor = settings.support.reduce<SupportOffer | undefined>(
    (lowest, offer) => (lowest === undefined || offer.rank < lowest.rank ? offer : lowest),
    undefined,
  );
  const includedOffer = included === null ? floor : levelOf(settings, included);
  const chosenOffer = chosen === null ? (includedOffer ?? floor) : levelOf(settings, chosen);
  if (chosenOffer === undefined) {
    return { monthlyDifference: 0, level: null };
  }
  if (includedOffer !== undefined && chosenOffer.key === includedOffer.key) {
    return { monthlyDifference: 0, level: chosenOffer.key };
  }
  if (includedOffer !== undefined && chosenOffer.rank < includedOffer.rank) {
    throw new AppError("invalid_addon", defineMessage("the {level} support level is not offered"), {
      level: chosenOffer.key,
    });
  }
  const chosenPrice = chosenOffer.rank === 0 ? 0 : chosenOffer.monthlyAmount;
  if (chosenPrice === null) {
    throw new AppError("invalid_addon", defineMessage("the {level} support level is not offered"), {
      level: chosenOffer.key,
    });
  }
  const includedPrice =
    includedOffer === undefined || includedOffer.rank === 0 ? 0 : (includedOffer.monthlyAmount ?? 0);
  return { monthlyDifference: Math.max(0, chosenPrice - includedPrice), level: chosenOffer.key };
}

export function priceSubscription(settings: PricingSettings, selection: SubscriptionSelection) {
  const discount = settings.discountPercent[selection.interval];
  if (discount === undefined) {
    throw new AppError("interval_unavailable", defineMessage("the {interval} period is not offered"), {
      interval: selection.interval,
    });
  }
  const months = INTERVAL_MONTHS[selection.interval];
  if (selection.offline !== null) {
    const minimum = selection.offline.minInterval;
    if (minimum !== null && months < INTERVAL_MONTHS[minimum]) {
      throw new AppError("interval_unavailable", defineMessage("an offline instance needs {interval} or longer"), {
        interval: minimum,
      });
    }
  }
  assertInstances(selection.instances, 1, settings.instancesMax);
  let base: number;
  if (selection.base.model === "plans") {
    base = selection.base.monthlyAmount;
  } else {
    const features = selection.base.features;
    const missing = features.find((feature) => !selection.featurePrices.has(feature));
    if (features.length === 0 || new Set(features).size !== features.length) {
      throw new AppError("invalid_terms", defineMessage("choose each feature once, at least one"));
    }
    if (missing !== undefined) {
      throw new AppError("invalid_terms", defineMessage("feature {feature} is not offered"), { feature: missing });
    }
    const sum = features.reduce((total, feature) => total + (selection.featurePrices.get(feature) ?? 0), 0);
    base = settings.allFeaturesMonthly === null ? sum : Math.min(sum, settings.allFeaturesMonthly);
  }
  const addonsBase = selection.addons.reduce(
    (total, line) => total + assertUnits(line, line.unitMonthly) * line.units,
    0,
  );
  const support = supportDifference(settings, selection.supportLevel, selection.includedSupportLevel);
  const perInstance = discounted(safe(base + addonsBase), discount, settings.step);
  const supportPerMonth = discounted(support.monthlyDifference, discount, settings.step);
  const perMonth = safe(perInstance * selection.instances + supportPerMonth);
  return {
    kind: "subscription" as const,
    months,
    discountPercent: discount,
    base,
    addonsBase,
    perInstance,
    supportLevel: support.level,
    supportPerMonth,
    perMonth,
    unitAmount: safe(perInstance * months),
    supportAmount: safe(supportPerMonth * months),
    amount: safe(perMonth * months),
  };
}

export function priceSupportYearly(
  settings: PricingSettings,
  selection: { supportLevel: string; includedSupportLevel: string | null },
) {
  const support = supportDifference(settings, selection.supportLevel, selection.includedSupportLevel);
  if (support.monthlyDifference === 0 || support.level === null) {
    throw new AppError("invalid_addon", defineMessage("the {level} support level is not offered"), {
      level: selection.supportLevel,
    });
  }
  const discount = settings.discountPercent.P1Y ?? 0;
  const perMonth = discounted(support.monthlyDifference, discount, settings.step);
  const months = INTERVAL_MONTHS.P1Y;
  return {
    kind: "subscription" as const,
    months,
    discountPercent: discount,
    base: 0,
    addonsBase: 0,
    perInstance: 0,
    supportLevel: support.level,
    supportPerMonth: perMonth,
    perMonth,
    unitAmount: 0,
    supportAmount: safe(perMonth * months),
    amount: safe(perMonth * months),
  };
}

export function pricePerpetual(settings: PricingSettings, selection: PerpetualSelection) {
  const extraInstances = selection.instances - selection.includedInstances;
  const maxExtra = selection.instancesAddon?.maxUnits ?? 0;
  assertInstances(
    selection.instances,
    selection.includedInstances,
    Math.min(settings.instancesMax, selection.includedInstances + maxExtra),
  );
  if (extraInstances > 0 && selection.instancesAddon?.unitOnce == null) {
    throw new AppError("invalid_quantity", defineMessage("extra instances are not offered for a perpetual license"));
  }
  const instancesAmount = extraInstances * (selection.instancesAddon?.unitOnce ?? 0);
  const addonsAmount = selection.addons.reduce(
    (total, line) => total + assertUnits(line, line.unitOnce) * line.units * selection.instances,
    0,
  );
  return {
    kind: "perpetual" as const,
    onceAmount: selection.onceAmount,
    extraInstances,
    instancesAmount: safe(instancesAmount),
    addonsAmount: safe(addonsAmount),
    amount: safe(selection.onceAmount + instancesAmount + addonsAmount),
  };
}
