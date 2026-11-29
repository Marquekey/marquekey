import { z } from "@hono/zod-openapi";
import { languageTexts } from "../infra/text-languages.ts";

const label = z.string().trim().min(1).max(100);
export const Labels = languageTexts(label).openapi("CatalogLabels");
export const ITEM_CODE = z.string().min(1).max(64);

export const SchemaDocument = z.unknown().openapi({
  description: "JSON Schema subset: type, enum, minimum, maximum, maxLength, items, required, properties",
});

export const CatalogFile = z
  .strictObject({
    v: z.number().int(),
    product: z.string().max(100).optional(),
    features: z.array(
      z.strictObject({
        code: ITEM_CODE,
        labels: Labels.optional(),
        sellable: z.boolean().optional(),
        archived: z.boolean().optional(),
      }),
    ),
    limits: z.array(
      z.strictObject({
        code: ITEM_CODE,
        featureCode: ITEM_CODE.nullable().optional(),
        unit: z.string().trim().min(1).max(32).nullable().optional(),
        labels: Labels.optional(),
        archived: z.boolean().optional(),
      }),
    ),
    metadataSchema: SchemaDocument.nullable().optional(),
    msv: z.number().int().positive().nullable().optional(),
  })
  .openapi("CatalogFile", { example: { v: 1, features: [], limits: [] } });
