import { defineKeyPrefixes } from "../entries.ts";

export const KEY_PREFIXES = defineKeyPrefixes("05", {
  emailVerification: { prefix: "mk_vfy_" },
});
