import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("07", {
  webhook: [],
  internal: [
    "scim.token_created",
    "scim.token_revoked",
    "scim.user_provisioned",
    "scim.user_deprovisioned",
    "scim.group_synced",
    "scim.mapping_created",
    "scim.mapping_deleted",
  ],
});
