import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange, SECONDS } from "../entries.ts";

const GROUP = defineMessage("Activations");

export const SETTINGS = {
  "heartbeat.intervalSeconds": defineSetting("01", "vendor", intRange(SECONDS.hour, 7 * SECONDS.day), SECONDS.day, {
    label: defineMessage("Heartbeat interval"),
    group: GROUP,
  }),
  "activations.takeoverMaxPer24h": defineSetting("01", "vendor", intRange(1, 20), 3, {
    label: defineMessage("Takeovers allowed per activation in 24 hours"),
    group: GROUP,
  }),
  "activations.ipRetentionDays": defineSetting("01", "vendor", intRange(0, 90), 30, {
    label: defineMessage("Keep the last IP of an activation for"),
    group: GROUP,
  }),
  "offline.requestMaxAgeSeconds": defineSetting(
    "01",
    "vendor",
    intRange(SECONDS.hour, 7 * SECONDS.day),
    7 * SECONDS.day,
    { label: defineMessage("Oldest offline request accepted"), group: GROUP },
  ),
  "activations.inFlightPerProcess": defineSetting("01", "instance", intRange(1, 9), 6, {
    label: defineMessage("Activations signed at the same time by each server process"),
    group: GROUP,
  }),
  "instanceChannel.inFlightPerProcess": defineSetting("01", "instance", intRange(1, 1_000), 32, {
    label: defineMessage("Instance channel requests served at the same time by each server process"),
    group: GROUP,
  }),
  "instanceChannel.queueMilliseconds": defineSetting("01", "instance", intRange(0, 10_000), 1_000, {
    label: defineMessage("Longest wait of an instance channel request for its turn"),
    group: GROUP,
  }),
  "rateLimit.activatePerIpPerMinute": defineSetting("01", "instance", intRange(5, 600), 20, {
    label: defineMessage("Activations per IP each minute"),
    group: GROUP,
  }),
  "rateLimit.refreshPerActivationPerMinute": defineSetting("01", "instance", intRange(1, 10), 1, {
    label: defineMessage("Refreshes per activation each minute"),
    group: GROUP,
  }),
  "rateLimit.instancePerIpPerMinute": defineSetting("01", "instance", intRange(60, 6_000), 600, {
    label: defineMessage("Signed instance requests per IP each minute"),
    group: GROUP,
  }),
  "rateLimit.challengePerIpPerMinute": defineSetting("01", "instance", intRange(10, 600), 60, {
    label: defineMessage("Challenges per IP each minute"),
    group: GROUP,
  }),
} as const;
