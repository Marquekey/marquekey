import { drizzle } from "drizzle-orm/postgres-js";
import { floatingLeases } from "../enterprise/floating/floating.schema.ts";
import type { ActivationRow } from "./activations.factory.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import type { LicenseRow } from "./licenses.factory.ts";

export type FloatingLeaseRow = typeof floatingLeases.$inferInsert;

const FIXTURE_GRANTED_AT = new Date("2026-01-01T00:00:00Z");
const FIXTURE_EXPIRES_AT = new Date("2027-01-01T00:00:00Z");

export const makeFloatingLease = defineFactory<
  FloatingLeaseRow,
  { license: LicenseRow; activation: ActivationRow } & Partial<FloatingLeaseRow>
>({
  build: (ctx, { license, activation, ...overrides }) => ({
    id: fixtureId(ctx.random, "lea_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    licenseId: license.id,
    activationId: activation.id,
    kind: "lease",
    jti: fixtureId(ctx.random, "doc_"),
    grantedAt: FIXTURE_GRANTED_AT,
    expiresAt: FIXTURE_EXPIRES_AT,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(floatingLeases).values(row);
  },
});
