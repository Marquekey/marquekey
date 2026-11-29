import { definePrefixes } from "../entries.ts";

export const ID_PREFIXES = definePrefixes("01", {
  event: "evt_",
  settingChange: "setc_",
  emailOutbox: "out_",
});
