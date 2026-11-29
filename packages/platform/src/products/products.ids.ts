import { definePrefixes } from "../entries.ts";

export const ID_PREFIXES = definePrefixes("01", {
  product: "prod_",
  feature: "feat_",
  limit: "lim_",
  metadataSchema: "msch_",
  productHost: "host_",
  testDataPurge: "tdp_",
});
