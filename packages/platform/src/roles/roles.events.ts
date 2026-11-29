import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("07", {
  webhook: [],
  internal: ["role.created", "role.updated", "product_grant.created", "product_grant.deleted"],
});
