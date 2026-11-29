import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("01", {
  webhook: [],
  internal: ["storage_destination.created", "storage_destination.updated", "storage_destination.deleted"],
});
