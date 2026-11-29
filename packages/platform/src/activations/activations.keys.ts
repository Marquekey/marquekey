import { defineKeyPrefixes } from "../entries.ts";

export const KEY_PREFIXES = defineKeyPrefixes("F", {
  qrRequest: { prefix: "MKQ1:", secret: false },
  bundle: { prefix: "mkb1~", secret: false },
});
