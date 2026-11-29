import { msg } from "@lingui/core/macro";
import type { Interval } from "./types.ts";

export const INTERVAL_LABELS = {
  P1M: msg`Monthly`,
  P3M: msg`Every 3 months`,
  P6M: msg`Every 6 months`,
  P1Y: msg`Yearly`,
} satisfies Record<Interval, ReturnType<typeof msg>>;
