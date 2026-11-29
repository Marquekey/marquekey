import { drizzle } from "drizzle-orm/postgres-js";
import type { brands } from "../brands/brands.schema.ts";
import { brandAssignments } from "../enterprise/brands/brands.schema.ts";
import { defineFactory } from "./fixtures.ts";

export type BrandAssignmentRow = typeof brandAssignments.$inferInsert;

export const makeBrandAssignment = defineFactory<
  BrandAssignmentRow,
  { brand: Pick<typeof brands.$inferInsert, "id"> } & Partial<BrandAssignmentRow>
>({
  build: (ctx, { brand, ...overrides }) => ({
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    locale: null,
    brandId: brand.id,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(brandAssignments).values(row);
  },
});
