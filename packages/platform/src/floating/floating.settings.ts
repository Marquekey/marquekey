import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Floating licenses");

export const SETTINGS = {
  "floating.leaseSeconds": defineSetting("07", "vendor", intRange(300, 86_400), 3_600, {
    label: defineMessage("Life of a floating lease"),
    group: GROUP,
  }),
  "floating.renewFraction": defineSetting("07", "vendor", z.number().min(0.2).max(0.8), 0.5, {
    label: defineMessage("Share of the lease after which the instance renews it"),
    group: GROUP,
  }),
  "floating.borrowMaxSeconds": defineSetting("07", "vendor", intRange(3_600, 2_592_000), 604_800, {
    label: defineMessage("Longest borrow of a floating seat"),
    group: GROUP,
  }),
} as const;
