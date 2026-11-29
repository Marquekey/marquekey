import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("07", { webhook: [], internal: ["audit.exported", "audit.chain_broken"] });
