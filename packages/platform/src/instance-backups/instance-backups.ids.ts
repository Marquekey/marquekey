import { definePrefixes } from "../entries.ts";

export const ID_PREFIXES = definePrefixes("01", {
  instanceBackup: "bkp_",
  recoveryKey: "rck_",
  instanceRestore: "rst_",
});
