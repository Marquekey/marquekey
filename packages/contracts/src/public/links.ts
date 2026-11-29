import { z } from "zod";
import { positiveIntegerSchema } from "../instance/common.ts";
import { featureKeySchema } from "../primitives.ts";
import { publicUrlSchema } from "./common.ts";

export const PUBLIC_LINKS_V1 = "publicLinks.v1";

export const publicLinksV1Schema = z.object({
  schema: z.literal(PUBLIC_LINKS_V1),
  storeUrl: publicUrlSchema.nullable(),
  portalUrl: publicUrlSchema.nullable(),
  buyUrl: publicUrlSchema.nullable(),
  trialUrl: publicUrlSchema.nullable(),
  salesContactUrl: publicUrlSchema.nullable(),
  supportUrl: publicUrlSchema.nullable(),
  trialDays: positiveIntegerSchema.nullable(),
  upgradeUrls: z.record(featureKeySchema, publicUrlSchema),
});
export type PublicLinksV1 = z.infer<typeof publicLinksV1Schema>;
