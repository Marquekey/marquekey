import { drizzle } from "drizzle-orm/postgres-js";
import { licenseCommercial } from "../license-commercial/license-commercial.schema.ts";
import { defineFactory } from "./fixtures.ts";
import type { LicenseRow } from "./licenses.factory.ts";

export type LicenseCommercialRow = typeof licenseCommercial.$inferInsert;

export const makeLicenseCommercial = defineFactory<
  LicenseCommercialRow,
  { license: LicenseRow } & Partial<LicenseCommercialRow>
>({
  build: (ctx, { license, ...overrides }) => ({
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    licenseId: license.id,
    channel: "sales",
    supportLevelKey: "community",
    currency: "usd",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    const { vendorId: _vendorId, productId: _productId, mode: _mode, licenseId: _licenseId, ...terms } = row;
    await drizzle(ctx.sql)
      .insert(licenseCommercial)
      .values(row)
      .onConflictDoUpdate({
        target: [
          licenseCommercial.vendorId,
          licenseCommercial.productId,
          licenseCommercial.mode,
          licenseCommercial.licenseId,
        ],
        set: terms,
      });
  },
});
