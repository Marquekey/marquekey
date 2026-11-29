import { definePrefixes } from "../entries.ts";

export const ID_PREFIXES = definePrefixes("08", {
  paymentProvider: "ppv_",
  providerMapping: "ppm_",
  providerEvent: "ppe_",
  providerSubscription: "pps_",
});
