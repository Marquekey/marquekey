import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("01", {
  webhook: [
    "product.created",
    "product.updated",
    "product.archived",
    "product.unarchived",
    "catalog.updated",
    "mode.went_live",
  ],
  internal: [
    "test_data.purge_requested",
    "test_data.deleted",
    "test_data.purge_failed",
    "host.added",
    "host.verified",
    "host.verification_lost",
    "host.removed",
    "host.alias_ended",
  ],
});
