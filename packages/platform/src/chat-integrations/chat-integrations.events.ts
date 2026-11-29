import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("03", {
  webhook: [],
  internal: [
    "chat_integration.created",
    "chat_integration.updated",
    "chat_integration.deleted",
    "chat_integration.tested",
  ],
});
