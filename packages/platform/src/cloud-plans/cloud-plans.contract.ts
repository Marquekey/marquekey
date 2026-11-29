import { daysBefore } from "../time.ts";

export interface PlanTerms {
  maxActiveLicenses: number;
  maxProducts: number;
  maxUsers: number;
  maxDomains: number;
  capabilities: readonly string[];
  limits: Readonly<Record<string, number>>;
  quotas: Readonly<Record<string, number>>;
  poweredBy: boolean;
  customDomains: boolean;
}

export interface DatedPlanTerms extends PlanTerms {
  applies: "immediate" | "next_period";
  effectiveFrom: Date;
}

const LONGEST_BILLING_PERIOD_DAYS = 366;

const MAXIMA_KEYS = ["maxActiveLicenses", "maxProducts", "maxUsers", "maxDomains"] as const;

export function versionsStillInForce<T extends DatedPlanTerms>(newestFirst: readonly T[], now: Date): T[] {
  const everyPeriodRestarted = daysBefore(now, LONGEST_BILLING_PERIOD_DAYS).getTime();
  const inForce: T[] = [];
  for (const version of newestFirst) {
    if (version.effectiveFrom.getTime() > now.getTime()) {
      continue;
    }
    inForce.push(version);
    if (version.applies === "immediate" || version.effectiveFrom.getTime() <= everyPeriodRestarted) {
      break;
    }
  }
  return inForce;
}

export function lowersTerms(previous: PlanTerms, next: PlanTerms): boolean {
  return (
    MAXIMA_KEYS.some((key) => next[key] < previous[key]) ||
    Object.entries(next.quotas).some(([key, value]) => value < (previous.quotas[key] ?? 0)) ||
    previous.capabilities.some((capability) => !next.capabilities.includes(capability)) ||
    Object.entries(next.limits).some(([key, value]) => {
      const before = previous.limits[key];
      return before === undefined || value < before;
    }) ||
    (next.poweredBy && !previous.poweredBy) ||
    (!next.customDomains && previous.customDomains)
  );
}

export function lowersAnyInForce(inForce: readonly PlanTerms[], next: PlanTerms): boolean {
  return inForce.some((previous) => lowersTerms(previous, next));
}
