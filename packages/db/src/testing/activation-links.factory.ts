import { drizzle } from "drizzle-orm/postgres-js";
import { activationLinks } from "../activation-links/activation-links.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import type { LicenseRow } from "./licenses.factory.ts";
import { fixtureHash } from "./values.ts";

export type ActivationLinkRow = typeof activationLinks.$inferInsert;

export const makeActivationLink = defineFactory<
  ActivationLinkRow,
  { license: LicenseRow } & Partial<ActivationLinkRow>
>({
  build: (ctx, { license, ...overrides }) => ({
    id: fixtureId(ctx.random, "alk_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    licenseId: license.id,
    codeHash: fixtureHash(ctx.random),
    createdByKind: "user",
    createdBy: fixtureId(ctx.random, "usr_"),
    createdAt: new Date("2025-12-01T00:00:00Z"),
    expiresAt: new Date("2025-12-01T00:15:00Z"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(activationLinks).values(row);
  },
});
