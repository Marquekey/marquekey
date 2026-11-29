import { msg } from "@lingui/core/macro";
import type { Billing } from "./types.ts";

export const BILLING_LABELS = {
  P1M: msg`Monthly`,
  P3M: msg`Every 3 months`,
  P6M: msg`Every 6 months`,
  P1Y: msg`Yearly`,
  perpetual: msg`One-time`,
} satisfies Record<Billing, ReturnType<typeof msg>>;
