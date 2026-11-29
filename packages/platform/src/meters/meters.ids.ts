import { definePrefixes } from "../entries.ts";

export const ID_PREFIXES = definePrefixes("06", {
  usageMeter: "mtr_",
  usagePeriod: "upd_",
  usageInvoiceItem: "uii_",
  usageAlertRule: "uar_",
});
