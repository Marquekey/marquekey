import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("07", {
  webhook: [],
  internal: [
    "sso.connection_created",
    "sso.connection_updated",
    "sso.connection_activated",
    "sso.connection_disabled",
    "sso.connection_deleted",
    "sso.identities_cleared",
    "sso.identity_linked",
    "sso.identity_relinked",
    "sso.member_added",
    "sso.user_provisioned",
    "sso.login",
  ],
});
