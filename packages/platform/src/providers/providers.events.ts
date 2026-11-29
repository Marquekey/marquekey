import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("08", {
  webhook: ["provider.connected", "provider.disconnected", "provider.error", "provider.event_mismatch"],
  internal: ["provider.updated", "provider_mapping.created", "provider_mapping.updated", "provider_mapping.deleted"],
});
