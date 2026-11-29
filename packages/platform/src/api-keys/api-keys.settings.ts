import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Sign-in and access");

export const SETTINGS = {
  "apiKeys.maxDays": defineSetting("01", "instance", intRange(1, 1_095), 365, {
    label: defineMessage("Longest life of an API key"),
    group: GROUP,
  }),
  "rateLimit.apiKeyPerMinute": defineSetting("01", "instance", intRange(60, 6_000), 600, {
    label: defineMessage("Requests per API key each minute"),
    group: GROUP,
  }),
} as const;
