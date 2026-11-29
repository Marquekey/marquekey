import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Distribution brands");

export const SETTINGS = {
  "distribution.certificateDays": defineSetting("07", "vendor", intRange(365, 3_650), 1_095, {
    label: defineMessage("Life of a distribution issuer certificate"),
    group: GROUP,
  }),
  "distribution.brandAssetMaxBytes": defineSetting("07", "vendor", intRange(16_384, 1_048_576), 524_288, {
    label: defineMessage("Largest image asset of a distribution brand"),
    group: GROUP,
  }),
  "distribution.fontMaxBytes": defineSetting("07", "vendor", intRange(16_384, 2_097_152), 921_600, {
    label: defineMessage("Largest font of a distribution brand"),
    group: GROUP,
  }),
  "distribution.schemaMaxBytes": defineSetting("07", "vendor", intRange(4_096, 131_072), 32_768, {
    label: defineMessage("Largest brand schema of a product"),
    group: GROUP,
  }),
} as const;
