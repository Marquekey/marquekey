import { defineKeyPrefixes } from "../entries.ts";

export const KEY_PREFIXES = defineKeyPrefixes("01", { webhookSecret: { prefix: "mk_whsec_" } });
