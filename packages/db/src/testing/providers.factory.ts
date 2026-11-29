import { drizzle } from "drizzle-orm/postgres-js";
import {
  paymentProviders,
  providerEvents,
  providerMappings,
  providerSubscriptions,
} from "../providers/providers.schema.ts";
import { defineFactory, fixtureId } from "./fixtures.ts";
import type { LicenseRow } from "./licenses.factory.ts";
import type { PlanRow } from "./plans.factory.ts";
import { fixtureSealed } from "./values.ts";

export type PaymentProviderRow = typeof paymentProviders.$inferInsert;
export type ProviderMappingRow = typeof providerMappings.$inferInsert;
export type ProviderEventRow = typeof providerEvents.$inferInsert;
export type ProviderSubscriptionRow = typeof providerSubscriptions.$inferInsert;

export const makePaymentProvider = defineFactory<PaymentProviderRow>({
  build: (ctx, overrides) => ({
    id: fixtureId(ctx.random, "ppv_"),
    vendorId: ctx.tenant.vendorId,
    mode: ctx.tenant.mode,
    kind: "paddle",
    accountLabel: `Account ${ctx.random.bytes(3).toString("hex")}`,
    apiKeyEnc: fixtureSealed(ctx.random),
    webhookSecretEnc: fixtureSealed(ctx.random),
    environment: ctx.tenant.mode === "live" ? "production" : "sandbox",
    connectedAt: new Date("2025-12-01T00:00:00Z"),
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(paymentProviders).values(row);
  },
});

export const makeProviderMapping = defineFactory<
  ProviderMappingRow,
  { provider: PaymentProviderRow; plan: PlanRow } & Partial<ProviderMappingRow>
>({
  build: (ctx, { provider, plan, ...overrides }) => ({
    id: fixtureId(ctx.random, "ppm_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    providerId: provider.id,
    externalRef: `pri_${ctx.random.bytes(8).toString("hex")}`,
    planId: plan.id,
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(providerMappings).values(row);
  },
});

export const makeProviderEvent = defineFactory<
  ProviderEventRow,
  { provider: PaymentProviderRow } & Partial<ProviderEventRow>
>({
  build: (ctx, { provider, ...overrides }) => ({
    id: fixtureId(ctx.random, "ppe_"),
    vendorId: ctx.tenant.vendorId,
    mode: ctx.tenant.mode,
    providerId: provider.id,
    eventId: `evt_${ctx.random.bytes(8).toString("hex")}`,
    type: "transaction.completed",
    result: "applied",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(providerEvents).values(row);
  },
});

export const makeProviderSubscription = defineFactory<
  ProviderSubscriptionRow,
  { provider: PaymentProviderRow; license: LicenseRow } & Partial<ProviderSubscriptionRow>
>({
  build: (ctx, { provider, license, ...overrides }) => ({
    id: fixtureId(ctx.random, "pps_"),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    mode: ctx.tenant.mode,
    providerId: provider.id,
    licenseId: license.id,
    externalSubscriptionId: `sub_${ctx.random.bytes(8).toString("hex")}`,
    externalCustomerId: `ctm_${ctx.random.bytes(8).toString("hex")}`,
    status: "active",
    ...overrides,
  }),
  insert: async (ctx, row) => {
    await drizzle(ctx.sql).insert(providerSubscriptions).values(row);
  },
});
