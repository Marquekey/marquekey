import { z } from "zod";
import { BASE64URL_COMPOSITE_SIGNATURE, DECIMAL, INSTANCE_TARGET_ANCHOR, METHOD } from "../grammar.ts";
import { idSchema, nonceSchema, safeIntegerSchema, sha256HexSchema, thumbprintSchema } from "./types.ts";

const decimalSchema = z.string().regex(DECIMAL).transform(Number).pipe(safeIntegerSchema);

export const instanceSignatureSchema = z.object({
  key: thumbprintSchema,
  license: idSchema,
  timestamp: decimalSchema,
  nonce: nonceSchema,
  signature: z.string().regex(BASE64URL_COMPOSITE_SIGNATURE),
  epoch: decimalSchema,
});
export type InstanceSignature = z.infer<typeof instanceSignatureSchema>;

export const instanceRequestCanonSchema = z.object({
  method: z.string().regex(METHOD),
  target: z.string().startsWith(INSTANCE_TARGET_ANCHOR),
  license: idSchema,
  jkt: thumbprintSchema,
  epoch: safeIntegerSchema,
  timestamp: safeIntegerSchema,
  nonce: nonceSchema,
  bodySha256: sha256HexSchema,
});
export type InstanceRequestCanon = z.infer<typeof instanceRequestCanonSchema>;
