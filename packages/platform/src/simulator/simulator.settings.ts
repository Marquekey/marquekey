import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange, SECONDS } from "../entries.ts";

const GROUP = defineMessage("Developers");

export const SETTINGS = {
  "simulator.maxInstances": defineSetting("02", "vendor", intRange(1, 1_000), 100, {
    label: defineMessage("Instances a simulator run can simulate"),
    group: GROUP,
  }),
  "simulator.maxMinutes": defineSetting("02", "vendor", intRange(1, 10), 5, {
    label: defineMessage("Minutes a simulator run can last"),
    group: GROUP,
  }),
  "simulator.roundSeconds": defineSetting("02", "instance", intRange(SECONDS.minute, 600), SECONDS.minute, {
    label: defineMessage("Time between rounds of a steady simulator run (seconds)"),
    group: GROUP,
  }),
  "simulator.concurrency": defineSetting("02", "instance", intRange(1, 200), 25, {
    label: defineMessage("Simulated instances that call the server at the same time"),
    group: GROUP,
  }),
  "simulator.rateLimitMax": defineSetting("02", "instance", intRange(100, 100_000), 10_000, {
    label: defineMessage("Calls per rate limit window of a simulator run, which has its own bucket"),
    group: GROUP,
  }),
  "simulator.staleGraceSeconds": defineSetting("02", "instance", intRange(SECONDS.minute, SECONDS.hour), 300, {
    label: defineMessage("Time after its limit before a stuck simulator run is closed (seconds)"),
    group: GROUP,
  }),
} as const;
