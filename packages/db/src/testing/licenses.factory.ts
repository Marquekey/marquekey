import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { licenseCommercial } from "../license-commercial/license-commercial.schema.ts";
import {
  licenseBulkOperations,
  licenseDocuments,
  licenseKeys,
  licenseOverrides,
  licenses,
} from "../licenses/licenses.schema.ts";
import type { CustomerRow } from "./customers.factory.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import type { PlanRow } from "./plans.factory.ts";
import { fixtureHash } from "./values.ts";

export type LicenseRow = typeof licenses.$inferInsert;
export type LicenseKeyRow = typeof licenseKeys.$inferInsert;
export type LicenseBulkOperationRow = typeof licenseBulkOperations.$inferInsert;
export type LicenseOverrideRow = typeof licenseOverrides.$inferInsert;
export type LicenseDocumentRow = typeof licenseDocuments.$inferInsert;

export const makeLicense = defineFactory<LicenseRow, { plan: PlanRow; customer: CustomerRow } & Partial<LicenseRow>>({
  build: (ctx, { plan, customer, ...overrides }) => ({
    id: fixtureId(ctx.random, "lic_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    resellerId: ctx.tenant.resellerId,
    customerId: customer.id,
    planId: plan.id,
    status: "active",
    term: "perpetual",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    const db = drizzle(ctx.sql);
    const commercial = db
      .insert(licenseCommercial)
      .values({
        vendorId: row.vendorId,
        productId: row.productId,
        mode: row.mode,
        licenseId: row.id,
        channel: "sales",
        supportLevelKey: "community",
        currency: "usd",
      })
      .getSQL();
    await db.execute(sql`with license as (${db.insert(licenses).values(row).getSQL()}) ${commercial}`);
  },
});

export const makeLicenseKey = defineFactory<LicenseKeyRow, { license: LicenseRow } & Partial<LicenseKeyRow>>({
  build: (ctx, { license, ...overrides }) => ({
    id: fixtureId(ctx.random, "lkey_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    licenseId: license.id,
    keyHash: fixtureHash(ctx.random),
    keyPrefix: `mk_lic_${ctx.tenant.mode === "live" ? "live" : "test"}_`,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(licenseKeys).values(row);
  },
});

export const makeLicenseOverride = defineFactory<
  LicenseOverrideRow,
  { license: LicenseRow } & Partial<LicenseOverrideRow>
>({
  build: (ctx, { license, ...overrides }) => ({
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    licenseId: license.id,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(licenseOverrides).values(row);
  },
});

export const makeLicenseBulkOperation = defineFactory<
  LicenseBulkOperationRow,
  { license: LicenseRow } & Partial<LicenseBulkOperationRow>
>({
  build: (ctx, { license, ...overrides }) => ({
    id: fixtureId(ctx.random, "bulk_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    resellerId: ctx.tenant.resellerId,
    status: "previewed",
    actorType: "user",
    actorId: fixtureId(ctx.random, "usr_"),
    selection: { productId: ctx.tenant.productId },
    action: { type: "suspend" },
    selectionDigest: fixtureHash(ctx.random),
    licenseIds: [license.id],
    preview: {},
    expiresAt: new Date("2030-01-01T00:00:00Z"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(licenseBulkOperations).values(row);
  },
});

export const makeLicenseDocument = defineFactory<
  LicenseDocumentRow,
  { license: LicenseRow; kid: string } & Partial<LicenseDocumentRow>
>({
  build: (ctx, { license, kid, ...overrides }) => ({
    jti: fixtureId(ctx.random, "doc_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    licenseId: license.id,
    kid,
    termsHash: fixtureHash(ctx.random),
    iat: new Date("2025-12-01T00:00:00Z"),
    exp: new Date("2027-01-01T00:00:00Z"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(licenseDocuments).values(row);
  },
});
