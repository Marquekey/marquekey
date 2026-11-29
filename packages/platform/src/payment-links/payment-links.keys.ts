import { defineKeyPrefixes } from "../entries.ts";

export const KEY_PREFIXES = defineKeyPrefixes("03", {
  paymentLinkToken: { prefix: "mk_pay_" },
});
