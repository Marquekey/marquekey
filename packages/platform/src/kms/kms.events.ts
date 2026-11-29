import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("07", { webhook: [], internal: ["kms_key.added", "kms_key.failed"] });
