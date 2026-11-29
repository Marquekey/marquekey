import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Developers");

export const SETTINGS = {
  "onboarding.firstVerifyWindowHours": defineSetting("02", "vendor", intRange(1, 720), 72, {
    label: defineMessage("Hours after setup in which the first test activation is measured"),
    group: GROUP,
  }),
  "onboarding.testLicenseDays": defineSetting("02", "vendor", intRange(1, 365), 30, {
    label: defineMessage("Days a test license from the guided setup lasts"),
    group: GROUP,
  }),
  "onboarding.testLicenseMaxActivations": defineSetting("02", "vendor", intRange(1, 100), 3, {
    label: defineMessage("Activations allowed to a test license from the guided setup"),
    group: GROUP,
  }),
  "onboarding.streamKeepAliveSeconds": defineSetting("02", "instance", intRange(5, 120), 15, {
    label: defineMessage("Time between keep-alive messages of the first activation stream (seconds)"),
    group: GROUP,
  }),
} as const;
