import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("03", {
  webhook: [],
  internal: [
    "store_customer.created",
    "store_customer.linked",
    "store_social_provider.updated",
    "store_social_provider.removed",
  ],
});
