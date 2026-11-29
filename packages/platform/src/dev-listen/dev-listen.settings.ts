import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange, SECONDS } from "../entries.ts";

const GROUP = defineMessage("Developers");

export const SETTINGS = {
  "devListen.idleTimeoutSeconds": defineSetting("02", "vendor", intRange(300, SECONDS.day), SECONDS.hour, {
    label: defineMessage("End a marquekey listen session after it is disconnected for (seconds)"),
    group: GROUP,
  }),
  "devListen.maxSessionsPerCredential": defineSetting("02", "vendor", intRange(1, 10), 3, {
    label: defineMessage("marquekey listen sessions open at once per CLI session or API key"),
    group: GROUP,
  }),
  "devListen.keepAliveSeconds": defineSetting("02", "instance", intRange(5, 120), 15, {
    label: defineMessage("Time between keep-alive messages of a marquekey listen stream (seconds)"),
    group: GROUP,
  }),
} as const;
