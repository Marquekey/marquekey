import { defineKeyPrefixes } from "../entries.ts";

export const KEY_PREFIXES = defineKeyPrefixes("01", {
  apiKeyTest: { prefix: "mk_sk_test_", mode: "test" },
  apiKeyLive: { prefix: "mk_sk_live_", mode: "live" },
});
