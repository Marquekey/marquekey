import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Key management");

export const SETTINGS = {
  "kms.publicKeyCacheSeconds": defineSetting("07", "instance", intRange(0, 3_600), 300, {
    label: defineMessage("How long the public key of a key management service key is cached"),
    group: GROUP,
  }),
  "kms.failureBackoffSeconds": defineSetting("07", "instance", intRange(0, 600), 30, {
    label: defineMessage("Wait before trying a failing key management service key again"),
    group: GROUP,
  }),
  "kms.allowPrivateAddresses": defineSetting("07", "instance", z.boolean(), false, {
    label: defineMessage("Reach key management services on private addresses"),
    group: GROUP,
  }),
} as const;
