import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Brand and domains");

export const SETTINGS = {
  "domains.recheckHours": defineSetting("03", "instance", intRange(1, 168), 24, {
    label: defineMessage("Hours between checks of a store or portal domain"),
    group: GROUP,
  }),
  "domains.graceDays": defineSetting("03", "instance", intRange(1, 30), 7, {
    label: defineMessage("Days a store or portal domain keeps serving after its TXT record is gone"),
    group: GROUP,
  }),
  "domains.pendingDays": defineSetting("03", "instance", intRange(1, 90), 7, {
    label: defineMessage("Days an unverified store or portal domain is kept"),
    group: GROUP,
  }),
  "domains.recheckBatchSize": defineSetting("03", "instance", intRange(10, 1_000), 100, {
    label: defineMessage("Store and portal domains checked per run"),
    group: GROUP,
  }),
  "brand.maxLogoKb": defineSetting("03", "instance", intRange(16, 2048), 512, {
    label: defineMessage("Largest logo of a brand, in KB"),
    group: GROUP,
  }),
  "brand.maxFaviconKb": defineSetting("03", "instance", intRange(4, 512), 64, {
    label: defineMessage("Largest favicon of a brand, in KB"),
    group: GROUP,
  }),
  "brand.maxFontKb": defineSetting("03", "instance", intRange(16, 2048), 256, {
    label: defineMessage("Largest font of a brand, in KB"),
    group: GROUP,
  }),
} as const;
