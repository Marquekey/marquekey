import { defineKeyPrefixes } from "../entries.ts";

export const KEY_PREFIXES = defineKeyPrefixes("F", {
  publicKeyTest: { prefix: "mk_pub_test_", mode: "test", secret: false },
  publicKeyLive: { prefix: "mk_pub_live_", mode: "live", secret: false },
  publicKeyDev: { prefix: "mk_pub_dev_", mode: "dev", secret: false },
});
