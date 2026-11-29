import { z } from "zod";
import { BRANDING_V1, brandingV1Schema } from "./branding.ts";
import { CATALOG_V1, catalogV1Schema } from "./catalog.ts";
import { CLOUD_PLANS_V1, cloudPlansV1Schema } from "./cloud-plans.ts";
import { PUBLIC_LINKS_V1, publicLinksV1Schema } from "./links.ts";
import { PRODUCT_PACKAGE_V1, productPackageV1Schema } from "./product-package.ts";

export const PUBLIC_CONTRACTS = {
  [PUBLIC_LINKS_V1]: publicLinksV1Schema,
  [CATALOG_V1]: catalogV1Schema,
  [BRANDING_V1]: brandingV1Schema,
  [CLOUD_PLANS_V1]: cloudPlansV1Schema,
  [PRODUCT_PACKAGE_V1]: productPackageV1Schema,
} as const;
export type PublicContractName = keyof typeof PUBLIC_CONTRACTS;

export function publicContractJsonSchema(name: PublicContractName) {
  return z.toJSONSchema(PUBLIC_CONTRACTS[name], { io: "input" });
}
