import { z } from "zod";
import {
  documentModeSchema,
  idSchema,
  jsonObjectSchema,
  numericDateSchema,
  positiveIntegerSchema,
  relativePathSchema,
  sha256HexSchema,
} from "./types.ts";

export const brandAssetSchema = z.object({
  kind: idSchema,
  path: relativePathSchema,
  sha256: sha256HexSchema,
});

export const brandClaimsSchema = z.object({
  iss: idSchema,
  aud: idSchema,
  mod: documentModeSchema,
  sub: idSchema,
  ver: positiveIntegerSchema,
  iat: numericDateSchema,
  nbf: numericDateSchema,
  exp: numericDateSchema,
  brand: jsonObjectSchema,
  assets: z.array(brandAssetSchema),
});
export type BrandClaims = z.infer<typeof brandClaimsSchema>;
