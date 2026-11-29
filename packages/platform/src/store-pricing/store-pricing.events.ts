import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("03", {
  webhook: [],
  internal: [
    "price.created",
    "price.updated",
    "price.archived",
    "addon.created",
    "addon.updated",
    "addon.archived",
    "support_level.created",
    "support_level.updated",
    "support_level.archived",
    "store_plan.created",
    "store_plan.updated",
    "store_plan.deleted",
    "plan_store_terms.updated",
  ],
});
