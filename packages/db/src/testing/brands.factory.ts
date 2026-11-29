import { createHash } from "node:crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import { brandAssets, brandDomains, brandPaletteTokens, brands } from "../brands/brands.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";

export type BrandRow = typeof brands.$inferInsert;
export type BrandAssetRow = typeof brandAssets.$inferInsert;
export type BrandPaletteTokenRow = typeof brandPaletteTokens.$inferInsert;
export type BrandDomainRow = typeof brandDomains.$inferInsert;

export const makeBrand = defineFactory<BrandRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "brd_"),
    vendorId: ctx.tenant.vendorId,
    resellerId: ctx.tenant.resellerId,
    name: "Fixture Brand",
    isDefault: ctx.tenant.resellerId === null,
    colors: {
      light: { primary: "#1d4ed8", accent: "#0f766e", background: "#ffffff", foreground: "#111827" },
      dark: { primary: "#93c5fd", accent: "#5eead4", background: "#0b1120", foreground: "#f9fafb" },
    },
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(brands).values(row);
  },
});

const PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64",
);

export const makeBrandAsset = defineFactory<BrandAssetRow, { brand: BrandRow } & Partial<BrandAssetRow>>({
  build: (ctx, { brand, ...overrides }) => {
    const bytes = Buffer.from(PIXEL_PNG);
    return {
      id: fixtureId(ctx.random, "bra_"),
      vendorId: ctx.tenant.vendorId,
      brandId: brand.id,
      kind: "logo_light",
      contentType: "image/png",
      bytes,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      size: bytes.length,
      ...overrides,
    };
  },
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(brandAssets).values(row);
  },
});

export const makeBrandPaletteToken = defineFactory<
  BrandPaletteTokenRow,
  { brand: BrandRow } & Partial<BrandPaletteTokenRow>
>({
  build: (ctx, { brand, ...overrides }) => ({
    vendorId: ctx.tenant.vendorId,
    brandId: brand.id,
    scheme: "light",
    token: "primary",
    value: "#1d4ed8",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(brandPaletteTokens).values(row);
  },
});

export const makeBrandDomain = defineFactory<BrandDomainRow, { brand: BrandRow } & Partial<BrandDomainRow>>({
  build: (ctx, { brand, ...overrides }) => ({
    id: fixtureId(ctx.random, "bdom_"),
    vendorId: ctx.tenant.vendorId,
    brandId: brand.id,
    resellerId: ctx.tenant.resellerId,
    host: `s${ctx.random.bytes(6).toString("hex")}.example.test`,
    purpose: "store",
    source: "dns",
    verificationToken: `marquekey-verify=${ctx.random.bytes(18).toString("base64url")}`,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(brandDomains).values(row);
  },
});
