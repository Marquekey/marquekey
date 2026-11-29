import { z } from "@hono/zod-openapi";
import { BRAND_ASSET_KINDS } from "@marquekey/db/brands";
import { SITE_TEXT_KEYS } from "../text-overrides/text-overrides.keys.ts";
import { COLOR_SCHEMES, DEFAULT_COLORS } from "./brand.palette.ts";
import { BRAND_FONTS } from "./brand.service.ts";

const HEX = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const HTTPS_URL = z.url({ protocol: /^https$/ }).max(2048);
const EMAIL = z.string().max(254).email();
const NO_CONTROL = /^[^\p{Cc}\u2028\u2029]*$/u;

const SchemeColors = z.strictObject({ primary: HEX, accent: HEX, background: HEX, foreground: HEX });

const BrandColorsSchema = z.strictObject({ light: SchemeColors, dark: SchemeColors }).openapi("BrandColors");

const fields = {
  name: z.string().trim().min(1).max(80).regex(NO_CONTROL),
  colors: BrandColorsSchema,
  font: z.enum(BRAND_FONTS).nullable(),
  radius: z.number().int().min(0).max(24),
  supportEmail: EMAIL.nullable(),
  supportUrl: HTTPS_URL.nullable(),
  termsUrl: HTTPS_URL.nullable(),
  privacyUrl: HTTPS_URL.nullable(),
  legalName: z.string().trim().min(1).max(120).regex(NO_CONTROL).nullable(),
};

export const BrandInput = z
  .strictObject({
    name: fields.name,
    colors: fields.colors,
    font: fields.font.default(null),
    radius: fields.radius.default(8),
    supportEmail: fields.supportEmail.default(null),
    supportUrl: fields.supportUrl.default(null),
    termsUrl: fields.termsUrl.default(null),
    privacyUrl: fields.privacyUrl.default(null),
    legalName: fields.legalName.default(null),
  })
  .openapi("BrandInput", { example: { name: "Acme", colors: DEFAULT_COLORS } });

export const BrandPatch = z
  .strictObject({
    name: fields.name.optional(),
    colors: fields.colors.optional(),
    font: fields.font.optional(),
    radius: fields.radius.optional(),
    supportEmail: fields.supportEmail.optional(),
    supportUrl: fields.supportUrl.optional(),
    termsUrl: fields.termsUrl.optional(),
    privacyUrl: fields.privacyUrl.optional(),
    legalName: fields.legalName.optional(),
  })
  .openapi("BrandPatch");

export const BrandPreviewInput = z
  .strictObject({ colors: fields.colors, radius: fields.radius.default(8) })
  .openapi("BrandPreviewInput", { example: { colors: DEFAULT_COLORS } });

export const AssetKind = z.enum(BRAND_ASSET_KINDS);

const PIXEL_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";

export const AssetUpload = z
  .strictObject({ data: z.string().min(1).max(2_800_000) })
  .openapi("BrandAssetUpload", { example: { data: PIXEL_PNG } });

const Palette = z.record(z.string(), z.string());

const AssetMeta = z.object({ contentType: z.string(), sha256: z.string(), size: z.number().int() }).nullable();

export const BrandSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    colors: BrandColorsSchema,
    font: z.enum(BRAND_FONTS).nullable(),
    radius: z.number().int(),
    supportEmail: z.string().nullable(),
    supportUrl: z.string().nullable(),
    termsUrl: z.string().nullable(),
    privacyUrl: z.string().nullable(),
    legalName: z.string().nullable(),
    default: z.boolean(),
    palettes: z.object({ light: Palette, dark: Palette }),
    assets: z.object(Object.fromEntries(BRAND_ASSET_KINDS.map((kind) => [kind, AssetMeta]))),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("Brand");

const Contrast = z.object({
  foreground: z.string(),
  background: z.string(),
  ratio: z.number(),
  minimum: z.number(),
});

export const BrandPreviewSchema = z
  .object({
    palettes: z.object({ light: Palette, dark: Palette }),
    failures: z.array(
      z.object({
        scheme: z.enum(COLOR_SCHEMES),
        foreground: z.string(),
        background: z.string(),
        ratio: z.number(),
        minimum: z.number(),
        criterion: z.string(),
        suggestion: z.string(),
      }),
    ),
    contrasts: z.object({ light: z.array(Contrast), dark: z.array(Contrast) }),
  })
  .openapi("BrandPreview");

export const PublicBrandSchema = z
  .object({
    configured: z.boolean(),
    name: z.string(),
    colors: BrandColorsSchema,
    palettes: z.object({ light: Palette, dark: Palette }),
    font: z.enum(BRAND_FONTS),
    radius: z.number().int(),
    supportEmail: z.string().nullable(),
    supportUrl: z.string().nullable(),
    termsUrl: z.string().nullable(),
    privacyUrl: z.string().nullable(),
    legalName: z.string().nullable(),
    assets: z.object({
      logoLight: z.string().nullable(),
      logoDark: z.string().nullable(),
      favicon: z.string().nullable(),
      font: z.string().nullable(),
    }),
    texts: z.record(z.enum(SITE_TEXT_KEYS), z.string()),
    poweredBy: z.object({ label: z.string(), url: z.string() }).nullable(),
  })
  .openapi("PublicBrand");
