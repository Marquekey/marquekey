import { z } from "zod";
import { displayNameSchema, displayTextSchema, languageTagSchema, publicUrlSchema } from "./common.ts";
import { publicLinksV1Schema } from "./links.ts";

export const BRANDING_V1 = "branding.v1";

const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);

const brandPaletteSchema = z.object({
  primary: hexColorSchema,
  accent: hexColorSchema,
  background: hexColorSchema,
  foreground: hexColorSchema,
});

export const brandingV1Schema = z.object({
  schema: z.literal(BRANDING_V1),
  locale: languageTagSchema,
  name: displayNameSchema,
  colors: z.object({ light: brandPaletteSchema, dark: brandPaletteSchema }),
  logos: z.object({
    light: publicUrlSchema.nullable(),
    dark: publicUrlSchema.nullable(),
    favicon: publicUrlSchema.nullable(),
  }),
  links: publicLinksV1Schema.pick({ storeUrl: true, portalUrl: true, supportUrl: true, salesContactUrl: true }),
  texts: z.object({
    "sdk.expired": displayTextSchema,
    "sdk.grace": displayTextSchema,
    "sdk.featureNotLicensed": displayTextSchema,
    "sdk.instanceLimitReached": displayTextSchema,
    "sdk.unlicensed": displayTextSchema,
  }),
});
export type BrandingV1 = z.infer<typeof brandingV1Schema>;
