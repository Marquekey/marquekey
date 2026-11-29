import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { defineSetting, intRange } from "../entries.ts";

const GROUP = defineMessage("Sign-in and access");

export const SETTINGS = {
  "auth.passkeysEnabled": defineSetting("01", "instance", z.boolean(), true, {
    label: defineMessage("Sign in with passkeys"),
    group: GROUP,
  }),
  "auth.passkeyPerIpPerMinute": defineSetting("01", "instance", intRange(5, 600), 30, {
    label: defineMessage("Passkey attempts per IP each minute"),
    group: GROUP,
  }),
  "auth.passkeyChallengeSeconds": defineSetting("01", "instance", intRange(60, 900), 300, {
    label: defineMessage("A passkey challenge works for"),
    group: GROUP,
  }),
} as const;
