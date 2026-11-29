import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("07", {
  webhook: ["distribution.issuer_created", "distribution.brand_signed", "distribution.brand_restored"],
  internal: [
    "distribution.issuer_revoked",
    "distribution.issuer_renewed",
    "distribution.schema_created",
    "distribution.brand_created",
    "distribution.brand_updated",
  ],
});
