import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Activation links");

export const SETTINGS = {
  "activationLinks.ttlMinutes": defineSetting("03", "vendor", intRange(5, 1_440), 15, {
    label: defineMessage("Lifetime of an activation link"),
    group: GROUP,
  }),
  "activationLinks.maxAttemptsPerIpPerHour": defineSetting("03", "instance", intRange(5, 200), 20, {
    label: defineMessage("Activation codes tried per address and hour"),
    group: GROUP,
  }),
} as const;
