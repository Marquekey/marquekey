import { drizzle } from "drizzle-orm/postgres-js";
import {
  distributionBrandAssets,
  distributionBrandSchemas,
  distributionBrands,
  distributionBrandVersions,
  distributionIssuers,
} from "../enterprise/distribution/distribution.schema.ts";
import { type FixtureContext, fixtureId } from "./fixtures.ts";

type IssuerRow = typeof distributionIssuers.$inferInsert;
type SchemaRow = typeof distributionBrandSchemas.$inferInsert;
type BrandRow = typeof distributionBrands.$inferInsert;
type VersionRow = typeof distributionBrandVersions.$inferInsert;
type AssetRow = typeof distributionBrandAssets.$inferInsert;

function tenantOf(ctx: FixtureContext) {
  return { vendorId: ctx.tenant.vendorId, productId: ctx.tenant.productId, mode: ctx.tenant.mode };
}

export async function makeDistributionIssuer(
  ctx: FixtureContext,
  row: Pick<IssuerRow, "kid" | "publicKey"> & Partial<IssuerRow>,
) {
  await drizzle(ctx.sql)
    .insert(distributionIssuers)
    .values({ ...tenantOf(ctx), custody: "server", status: "pending", ...row });
}

export async function makeDistributionSchema(ctx: FixtureContext, row: Partial<SchemaRow> = {}) {
  await drizzle(ctx.sql)
    .insert(distributionBrandSchemas)
    .values({
      vendorId: ctx.tenant.vendorId,
      productId: ctx.tenant.productId,
      version: 1,
      schema: { type: "object" },
      assetSlots: {},
      ...row,
    })
    .onConflictDoNothing();
}

export async function makeDistributionBrand(ctx: FixtureContext, row: Partial<BrandRow> = {}) {
  const brand: BrandRow = {
    ...tenantOf(ctx),
    id: fixtureId(ctx.random, "dbr_"),
    name: "Fixture distribution brand",
    currentVersion: 1,
    ...row,
  };
  await drizzle(ctx.sql).insert(distributionBrands).values(brand);
  return brand;
}

export async function makeDistributionBrandVersion(
  ctx: FixtureContext,
  row: Pick<VersionRow, "distributionBrandId"> & Partial<VersionRow>,
) {
  await drizzle(ctx.sql)
    .insert(distributionBrandVersions)
    .values({ ...tenantOf(ctx), version: 1, schemaVersion: 1, brand: {}, assets: {}, ...row });
}

export async function makeDistributionBrandAsset(
  ctx: FixtureContext,
  row: Pick<AssetRow, "distributionBrandId" | "sha256" | "bytes" | "size" | "contentType">,
) {
  await drizzle(ctx.sql)
    .insert(distributionBrandAssets)
    .values({ ...tenantOf(ctx), ...row });
}
