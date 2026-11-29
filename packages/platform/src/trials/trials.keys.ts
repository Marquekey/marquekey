import { defineKeyPrefixes } from "../entries.ts";

export const KEY_PREFIXES = defineKeyPrefixes("03", {
  trialRequestId: { prefix: "trq_" },
});
