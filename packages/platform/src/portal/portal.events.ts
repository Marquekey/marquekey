import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("03", {
  webhook: ["portal.offline_uploaded"],
  internal: [],
});
