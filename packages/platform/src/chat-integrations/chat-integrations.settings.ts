import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange, SECONDS } from "../entries.ts";

const GROUP = defineMessage("Chat integrations");

export const SETTINGS = {
  "chat.maxPerMode": defineSetting("03", "vendor", intRange(1, 50), 10, {
    label: defineMessage("Chat integrations allowed per mode"),
    group: GROUP,
  }),
  "chat.messageRetentionDays": defineSetting("03", "vendor", intRange(1, 365), 30, {
    label: defineMessage("Keep chat message records for"),
    group: GROUP,
  }),
  "chat.timeoutSeconds": defineSetting("03", "instance", intRange(1, 60), 5, {
    label: defineMessage("Time a chat message may take"),
    group: GROUP,
  }),
  "chat.lockSeconds": defineSetting("03", "instance", intRange(10, 600), 60, {
    label: defineMessage("Extra time a chat message stays claimed after its timeout"),
    group: GROUP,
  }),
  "chat.batchSize": defineSetting("03", "instance", intRange(1, 200), 20, {
    label: defineMessage("Chat messages sent per sweep"),
    group: GROUP,
  }),
  "chat.maxAttempts": defineSetting("03", "instance", intRange(1, 20), 5, {
    label: defineMessage("Attempts before a chat message is given up"),
    group: GROUP,
  }),
  "chat.backoffBaseSeconds": defineSetting("03", "instance", intRange(5, SECONDS.hour), 30, {
    label: defineMessage("First wait before retrying a chat message"),
    group: GROUP,
  }),
  "chat.backoffMaxSeconds": defineSetting("03", "instance", intRange(60, SECONDS.day), SECONDS.hour, {
    label: defineMessage("Longest wait between chat retries"),
    group: GROUP,
  }),
  "chat.messageMaxAgeSeconds": defineSetting("03", "instance", intRange(SECONDS.hour, 7 * SECONDS.day), SECONDS.day, {
    label: defineMessage("Drop a chat message that could not be sent after"),
    group: GROUP,
  }),
  "chat.purgeBatchSize": defineSetting("03", "instance", intRange(100, 10_000), 1_000, {
    label: defineMessage("Chat messages removed per batch by the retention job"),
    group: GROUP,
  }),
} as const;
