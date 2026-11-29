import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Plans and licenses");

export const SETTINGS = {
  "plans.maxPerProduct": defineSetting("01", "instance", intRange(1, 5_000), 200, {
    label: defineMessage("Plans per product and mode"),
    group: GROUP,
  }),
  "plans.maxActivationsCeiling": defineSetting("01", "instance", intRange(1, 1_000_000), 1_000, {
    label: defineMessage("Most activations a plan or a license can allow"),
    group: GROUP,
  }),
} as const;
