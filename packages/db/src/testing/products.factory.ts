import { LIVE_OR_TEST_MODES } from "@marquekey/contracts/primitives";
import { drizzle } from "drizzle-orm/postgres-js";
import { productFeatures, productLimits, productMetadataSchemas } from "../catalog/catalog.schema.ts";
import { productHosts } from "../product-hosts/product-hosts.schema.ts";
import { productModes, products } from "../products/products.schema.ts";
import { storeSettings } from "../store-settings/store-settings.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import { fixtureSlug } from "./values.ts";

export type ProductRow = typeof products.$inferInsert;

export const makeProduct = defineFactory<ProductRow>({
  build: (ctx, overrides) => ({
    id: ctx.tenant.productId,
    vendorId: ctx.tenant.vendorId,
    slug: fixtureSlug(ctx.random, "product"),
    name: "Fixture Product",
    defaultLocale: "en",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    const db = drizzle(ctx.sql);
    await db.insert(products).values(row);
    const modes = [...new Set([...LIVE_OR_TEST_MODES, ctx.tenant.mode])];
    await db
      .insert(productModes)
      .values(modes.map((mode) => ({ vendorId: row.vendorId, productId: row.id, mode })))
      .onConflictDoNothing();
    await db
      .insert(storeSettings)
      .values(modes.map((mode) => ({ vendorId: row.vendorId, productId: row.id, mode })))
      .onConflictDoNothing();
  },
});

export type ProductFeatureRow = typeof productFeatures.$inferInsert;

export const makeProductFeature = defineFactory<ProductFeatureRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "feat_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    key: `feature_${ctx.random.bytes(4).toString("hex")}`,
    labels: { en: "Fixture feature" },
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(productFeatures).values(row);
  },
});

export type ProductLimitRow = typeof productLimits.$inferInsert;

export const makeProductLimit = defineFactory<ProductLimitRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "lim_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    key: `limit_${ctx.random.bytes(4).toString("hex")}`,
    unit: "items",
    labels: { en: "Fixture limit" },
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(productLimits).values(row);
  },
});

export type ProductMetadataSchemaRow = typeof productMetadataSchemas.$inferInsert;

export const makeProductMetadataSchema = defineFactory<ProductMetadataSchemaRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "msch_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    version: 1,
    schema: { type: "object", properties: {} },
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(productMetadataSchemas).values(row);
  },
});

export type ProductHostRow = typeof productHosts.$inferInsert;

export const makeProductHost = defineFactory<ProductHostRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "host_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    resellerId: ctx.tenant.resellerId,
    host: `h${ctx.random.bytes(6).toString("hex")}.example.test`,
    source: "txt",
    verificationToken: `marquekey-verify=${ctx.random.bytes(18).toString("base64url")}`,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(productHosts).values(row);
  },
});
