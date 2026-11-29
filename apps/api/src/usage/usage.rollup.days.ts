import type { usagePeriods } from "@marquekey/db/usage";
import { addDays, startOfUtcDay } from "@marquekey/platform/time";

type PeriodRow = typeof usagePeriods.$inferSelect;

export interface DayValue {
  max: number;
  last: number;
}

export type ReportedDays = Map<string, Map<string, DayValue>>;

export interface PeriodFacts {
  computed: Map<string, number>;
  hasReports: boolean;
  hasOfflineActivation: boolean;
  lastMeasured: number;
}

export interface PeriodValues {
  daily: Record<string, number>;
  observedMax: number;
  estimated: boolean;
  included: number;
  overageUnits: number;
}

const DAY_MS = 86_400_000;

export const dayKey = (at: Date) => at.toISOString().slice(0, 10);
export const dayDate = (key: string) => new Date(`${key}T00:00:00.000Z`);

export function periodDays(period: Pick<PeriodRow, "startsAt" | "endsAt">, now: Date): string[] {
  const last = Math.min(period.endsAt.getTime() - 1, now.getTime());
  const days: string[] = [];
  for (let at = startOfUtcDay(period.startsAt).getTime(); at <= last; at += DAY_MS) {
    days.push(dayKey(new Date(at)));
  }
  return days;
}

export function wantedDays(all: readonly string[], days: readonly string[] | null): string[] {
  return days === null ? [...all] : all.filter((day) => days.includes(day));
}

export function reportWindow(days: readonly string[], staleDays: number): { from: Date; to: Date } | null {
  const first = days[0];
  const last = days.at(-1);
  if (first === undefined || last === undefined) {
    return null;
  }
  return { from: addDays(dayDate(first), -staleDays), to: addDays(dayDate(last), 1) };
}

function valueOn(days: Map<string, DayValue>, day: string, staleDays: number): number {
  const own = days.get(day);
  if (own) {
    return own.max;
  }
  for (let back = 1; back <= staleDays; back += 1) {
    const prior = days.get(dayKey(addDays(dayDate(day), -back)));
    if (prior) {
      return prior.last;
    }
  }
  return 0;
}

export function dailyTotals(
  days: readonly string[],
  reported: ReportedDays,
  cutoffs: ReadonlyMap<string, string>,
  staleDays: number,
): Map<string, number> {
  const totals = new Map<string, number>();
  for (const day of days) {
    let total = 0;
    for (const [activationId, values] of reported) {
      const cutoff = cutoffs.get(activationId);
      if (cutoff !== undefined && day >= cutoff) {
        continue;
      }
      total += valueOn(values, day, staleDays);
    }
    totals.set(day, total);
  }
  return totals;
}

export function periodValues(
  period: PeriodRow,
  input: { all: readonly string[]; included: number | null; facts: PeriodFacts },
): PeriodValues {
  const { all, facts } = input;
  const daily = Object.fromEntries(
    all.flatMap((day) => {
      const value = facts.computed.get(day) ?? period.daily[day];
      return value === undefined ? [] : [[day, value]];
    }),
  );
  const estimated = !facts.hasReports && facts.hasOfflineActivation;
  const observedMax = estimated ? facts.lastMeasured : Math.max(0, ...Object.values(daily));
  const included = Math.max(period.included, input.included ?? 0);
  const value = period.overrideValue ?? observedMax;
  return {
    daily,
    observedMax,
    estimated,
    included,
    overageUnits: Math.max(0, value - included - period.prepaidQuantity),
  };
}

export const isLive = (period: Pick<PeriodRow, "status" | "endsAt">, graceEnd: Date) =>
  period.status === "open" || (period.status === "closing" && period.endsAt > graceEnd);
