import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("01", { webhook: ["usage.reported", "usage.limit_reached"], internal: [] });
