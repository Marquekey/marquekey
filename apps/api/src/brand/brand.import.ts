import { createHash } from "node:crypto";
import type { Tx } from "@marquekey/db";
import { BRAND_ASSET_KINDS, type BrandAssetKind, brandPaletteTokens, brands } from "@marquekey/db/brands";
import { and, eq, notExists } from "drizzle-orm";
import type { BaseDeps } from "../infra/context.ts";
import { checkBrandAsset } from "./brand.assets.ts";
import { type BrandColors, contrastFailures, deriveBrandPalettes } from "./brand.palette.ts";
import { BrandInput } from "./brand.schemas.ts";
import { assetLimits, paletteRows } from "./brand.service.ts";

type Row = Record<string, unknown>;

const HEX_BYTEA = /^\\x([0-9a-f]{2})*$/i;

export function importedBrandCheck() {
  return (row: Row): string | null => {
    const parsed = BrandInput.safeParse({
      name: row.name,
      colors: row.colors,
      font: row.font,
      radius: row.radius,
      supportEmail: row.support_email,
      supportUrl: row.support_url,
      termsUrl: row.terms_url,
      privacyUrl: row.privacy_url,
      legalName: row.legal_name,
    });
    if (!parsed.success) {
      return "invalid_brand";
    }
    return contrastFailures(parsed.data.colors).length > 0 ? "brand_contrast_insufficient" : null;
  };
}

export async function importedBrandAssetCheck(db: BaseDeps["db"]) {
  const limits = await assetLimits(db);
  return (row: Row): string | null => {
    const kind = row.kind;
    if (
      !BRAND_ASSET_KINDS.includes(kind as BrandAssetKind) ||
      typeof row.bytes !== "string" ||
      !HEX_BYTEA.test(row.bytes)
    ) {
      return "invalid_asset";
    }
    const bytes = new Uint8Array(Buffer.from(row.bytes.slice(2), "hex"));
    const checked = checkBrandAsset(kind as BrandAssetKind, bytes, limits);
    if (!checked.ok) {
      return checked.problem;
    }
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    return checked.contentType === row.content_type && sha256 === row.sha256 ? null : "invalid_asset";
  };
}

export async function deriveImportedPalettes(tx: Tx, vendorId: string) {
  const bare = await tx
    .select({ id: brands.id, colors: brands.colors })
    .from(brands)
    .where(
      and(
        eq(brands.vendorId, vendorId),
        notExists(
          tx
            .select({ brandId: brandPaletteTokens.brandId })
            .from(brandPaletteTokens)
            .where(and(eq(brandPaletteTokens.vendorId, vendorId), eq(brandPaletteTokens.brandId, brands.id))),
        ),
      ),
    );
  for (const brand of bare) {
    await tx
      .insert(brandPaletteTokens)
      .values(paletteRows(vendorId, brand.id, deriveBrandPalettes(brand.colors as BrandColors)));
  }
}
