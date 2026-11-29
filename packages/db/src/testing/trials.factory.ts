import { drizzle } from "drizzle-orm/postgres-js";
import { trialAbuseSignals, trialClaims, trialRequests, trials } from "../trials/trials.schema.ts";
import type { CustomerRow } from "./customers.factory.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import type { LicenseRow } from "./licenses.factory.ts";
import type { StoreCustomerRow } from "./store-users.factory.ts";
import { fixtureHash } from "./values.ts";

export type TrialRow = typeof trials.$inferInsert;
export type TrialClaimRow = typeof trialClaims.$inferInsert;
export type TrialAbuseSignalRow = typeof trialAbuseSignals.$inferInsert;
export type TrialRequestRow = typeof trialRequests.$inferInsert;

export const makeTrial = defineFactory<
  TrialRow,
  { license: LicenseRow; customer: CustomerRow; storeCustomer: StoreCustomerRow } & Partial<TrialRow>
>({
  build: (ctx, { license, customer, storeCustomer, ...overrides }) => ({
    id: fixtureId(ctx.random, "trl_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    licenseId: license.id,
    customerId: customer.id,
    storeCustomerId: storeCustomer.id,
    source: "store",
    endsAt: new Date("2025-12-15T00:00:00Z"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(trials).values(row);
  },
});

export const makeTrialClaim = defineFactory<TrialClaimRow, { trial: TrialRow } & Partial<TrialClaimRow>>({
  build: (ctx, { trial, ...overrides }) => ({
    nonceHash: fixtureHash(ctx.random),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    trialId: trial.id,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(trialClaims).values(row);
  },
});

export const makeTrialAbuseSignal = defineFactory<TrialAbuseSignalRow>({
  build: (ctx, overrides) => ({
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    kind: "ip",
    valueHash: fixtureHash(ctx.random),
    day: "2025-12-01",
    count: 1,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(trialAbuseSignals).values(row);
  },
});

export const makeTrialRequest = defineFactory<TrialRequestRow>({
  build: (ctx, overrides) => ({
    idHash: fixtureHash(ctx.random),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    request: "eyJhbGciOiJNTC1EU0EtNjUtRWQyNTUxOSJ9.e30.c2lnbmF0dXJl",
    createdAt: new Date("2025-12-01T00:00:00Z"),
    expiresAt: new Date("2025-12-01T00:30:00Z"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(trialRequests).values(row);
  },
});
