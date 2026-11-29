import type { Interval } from "@marquekey/db/store-settings";

const PERIODS_PER_YEAR: Record<Interval, number> = { P1M: 12, P3M: 4, P6M: 2, P1Y: 1 };

export interface RecurringTerms {
  term: string;
  interval: Interval | null;
  priceAmount: number | null;
  supportAmount: number;
}

export function annualAmountOf(terms: RecurringTerms): number {
  const perPeriod = (terms.term === "subscription" ? (terms.priceAmount ?? 0) : 0) + terms.supportAmount;
  const isPerpetualSupport = terms.term === "perpetual" && terms.interval === null && terms.supportAmount > 0;
  if (isPerpetualSupport) {
    return terms.supportAmount;
  }
  return terms.interval === null ? 0 : perPeriod * PERIODS_PER_YEAR[terms.interval];
}
