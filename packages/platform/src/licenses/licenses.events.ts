import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("01", {
  webhook: [
    "license.created",
    "license.updated",
    "license.suspended",
    "license.resumed",
    "license.revoked",
    "license.key_rotated",
    "license.key_sent",
    "license.expiring",
    "license.expired",
    "license.limit_clamped",
    "license.deleted",
    "license.bulk_applied",
  ],
  internal: ["license.document_issued", "license.document_rejected"],
});
