import { defineMessage } from "@marquekey/i18n";
import { AppError } from "../infra/errors.ts";

export const PERIOD_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface Period {
  label: string;
  from: Date;
  to: Date;
}

export function periodOf(now: Date, label: string | undefined): Period {
  const chosen = label ?? now.toISOString().slice(0, 7);
  if (!PERIOD_PATTERN.test(chosen)) {
    throw new AppError("invalid_request", defineMessage("the period must be a month as YYYY-MM"));
  }
  const year = Number(chosen.slice(0, 4));
  const month = Number(chosen.slice(5, 7));
  return { label: chosen, from: new Date(Date.UTC(year, month - 1, 1)), to: new Date(Date.UTC(year, month, 1)) };
}
