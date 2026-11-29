import { defineKeyPrefixes } from "../entries.ts";

export const KEY_PREFIXES = defineKeyPrefixes("01", {
  cliSession: { prefix: "mk_cs_" },
  cliLoginCode: { prefix: "mk_cld_" },
});
