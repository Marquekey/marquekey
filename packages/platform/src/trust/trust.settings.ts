import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Issuers");
const ROTATION = defineMessage("Root rotation");

export const SETTINGS = {
  "issuer.certificateWarnDays": defineSetting("01", "vendor", intRange(7, 180), 60, {
    label: defineMessage("Warn before an issuer certificate expires"),
    group: GROUP,
  }),
  "issuer.certificateCriticalDays": defineSetting("01", "vendor", intRange(1, 60), 7, {
    label: defineMessage("Days before expiry when the certificate warning becomes critical"),
    group: GROUP,
  }),
  "issuer.certificateDays": defineSetting("01", "vendor", intRange(30, 1_095), 365, {
    label: defineMessage("Life of an issuer certificate"),
    group: GROUP,
  }),
  "issuer.certificateGraceDays": defineSetting("01", "vendor", intRange(0, 90), 30, {
    label: defineMessage("Grace after an issuer certificate expires"),
    group: GROUP,
  }),
  "issuer.maxDocumentDays": defineSetting("01", "vendor", intRange(1, 1_095), 400, {
    label: defineMessage("Longest document an issuer may sign"),
    group: GROUP,
  }),
  "issuer.revocationsCacheSeconds": defineSetting("01", "instance", intRange(0, 3_600), 300, {
    label: defineMessage("How long clients may cache the revocation lists"),
    group: GROUP,
  }),
  "trust.rotation.adoptionTargetPercent": defineSetting("07", "vendor", intRange(50, 100), 95, {
    label: defineMessage("Share of activations on the new root before the old one retires"),
    group: ROTATION,
  }),
  "trust.rotation.adoptionWindowDays": defineSetting("07", "vendor", intRange(1, 180), 30, {
    label: defineMessage("Days of activity that count for the adoption of a new root"),
    group: ROTATION,
  }),
} as const;
