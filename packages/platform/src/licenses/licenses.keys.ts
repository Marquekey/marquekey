import { defineKeyPrefixes } from "../entries.ts";

export const KEY_PREFIXES = defineKeyPrefixes("01", {
  licenseKeyTest: { prefix: "mk_lic_test_", mode: "test" },
  licenseKeyLive: { prefix: "mk_lic_live_", mode: "live" },
  licenseKeyDev: { prefix: "mk_lic_dev_", mode: "dev" },
});
