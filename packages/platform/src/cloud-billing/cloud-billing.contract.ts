export interface RecurringPrice {
  amount: number;
  interval: string;
}

export type PlanChangeEffect = "charge" | "credit" | "restart" | "same";

export function planChangeEffectOf(current: RecurringPrice | null, next: RecurringPrice): PlanChangeEffect {
  if (!current) {
    return "same";
  }
  if (current.interval !== next.interval) {
    return "restart";
  }
  if (next.amount === current.amount) {
    return "same";
  }
  return next.amount > current.amount ? "charge" : "credit";
}

export function isInvoicedNow(effect: PlanChangeEffect) {
  return effect === "charge" || effect === "restart";
}
