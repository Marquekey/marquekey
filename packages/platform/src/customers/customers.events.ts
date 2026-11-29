import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("01", {
  webhook: [
    "customer.created",
    "customer.updated",
    "customer.archived",
    "customer.unarchived",
    "customer.deleted",
    "contact.created",
    "contact.deleted",
  ],
  internal: [],
});
