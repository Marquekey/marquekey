import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("07", { webhook: ["airgap.batch_processed", "relay.registered"], internal: [] });
