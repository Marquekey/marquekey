import { defineMessage } from "@marquekey/i18n";
import { defineSetting, intRange } from "../entries.ts";

export const SETTINGS = {
  "scim.requestsPerMinute": defineSetting("07", "instance", intRange(10, 6000), 600, {
    label: defineMessage("SCIM requests per token per minute"),
    group: defineMessage("SCIM"),
  }),
  "scim.lastUsedMinutes": defineSetting("07", "instance", intRange(1, 60), 1, {
    label: defineMessage("Minutes between the updates of the last use of a SCIM token"),
    group: defineMessage("SCIM"),
  }),
  "scim.tokenMaxDays": defineSetting("07", "instance", intRange(30, 3650), 730, {
    label: defineMessage("Days a SCIM token can last at most"),
    group: defineMessage("SCIM"),
  }),
} as const;
