import { defineEvents } from "../entries.ts";

export const EVENTS = defineEvents("03", {
  webhook: ["trial.started", "trial.claimed", "trial.extended", "trial.converted", "trial.ending", "trial.expired"],
  internal: [],
});
